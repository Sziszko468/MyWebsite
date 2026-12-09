import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { SessionInfo } from '../src/context.ts'
import { permissionsOf, type Permission } from '../src/modules/auth/permissions.ts'
import { HttpError } from '../src/http/errors.ts'
import { CHECKS, LAST_EVALUATION, type CheckCtx } from '../src/modules/automation/checks.ts'
import { evaluateDue, runAutomation } from '../src/modules/automation/engine.ts'
import { activateAutomation, approveAutomation, cancelAutomation, createAutomation, disableAutomation, editAutomation, pauseAutomation, resumeAutomation, withdrawApproval } from '../src/modules/automation/lifecycle.ts'
import { TYPES, UNSUPPORTED } from '../src/modules/automation/registry.ts'
import { automationCenterRoutes } from '../src/modules/automation/routes.ts'
import type { CheckResult } from '../src/modules/automation/redact.ts'
import { key, makeAutomationKit, type AutomationKit } from './automationKit.ts'
import type { TestServer } from './helpers.ts'

/**
 * TASK 45: the security of the Automation Center, as guarantees a caller can observe. Who may read and who may change (a visitor, an editor, an administrator, the same code called without
 * the route), what can and cannot be configured (a closed catalogue, strict bodies), what an approval binds, what a preview and a read-only run leave behind, what happens when rights
 * change while something runs, what the audit log and the run history keep and never keep, and that nothing a refused request does is left in the database.
 */

vi.setConfig({ testTimeout: 60_000 })

const DAY = 86_400_000
const checks = CHECKS as Record<string, (ctx: CheckCtx) => CheckResult>

/** What a hash of every table says about it: two equal snapshots mean that nothing in the database changed. Tables in `except` are left out. */
function snapshot(s: TestServer, except: readonly string[] = []): Record<string, string> {
  const out: Record<string, string> = {}
  for (const { name } of s.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")) {
    if (except.includes(name)) continue
    const sql = { table: name }
    out[name] = createHash('sha1').update(JSON.stringify(s.db.all(`SELECT * FROM ${sql.table}`))).digest('hex')
  }
  return out
}

/** The tables whose content differs between two snapshots. */
const changedTables = (before: Record<string, string>, after: Record<string, string>): string[] => Object.keys(after).filter((name) => before[name] !== after[name])

const sessionOf = (s: TestServer, email: string): SessionInfo => {
  const user = s.db.get<{ id: string; email: string; role: 'admin' | 'editor' }>('SELECT id, email, role FROM admin_users WHERE email = ?', [email])!
  return { userId: user.id, email: user.email, role: user.role, csrfToken: '', tokenHash: '' }
}

/** The status a call was refused with, or null when it was not refused. */
function refusal(call: () => unknown): { status: number; code: string; reason: unknown } | null {
  try {
    call()
    return null
  } catch (error) {
    if (error instanceof HttpError) return { status: error.status, code: error.code, reason: error.details?.reason }
    throw error
  }
}

const rowOf = (s: TestServer, reference: string) => s.db.get<any>('SELECT * FROM automations WHERE reference = ?', [reference])!
const auditCount = (s: TestServer) => s.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM audit_log')!.n
const headersOf = (sign: { cookie: string; csrf: string }) => ({ Cookie: sign.cookie, 'X-CSRF-Token': sign.csrf })

async function withCheck<T>(type: string, replacement: (ctx: CheckCtx) => CheckResult, body: () => Promise<T> | T): Promise<T> {
  const original = checks[type]!
  checks[type] = replacement
  try {
    return await body()
  } finally {
    checks[type] = original
  }
}

// ---- who may call what ---------------------------------------------------------------------------------------------------------------------------

describe('who may use the Automation Center API (TASK 45)', () => {
  let k: AutomationKit
  let made: any
  let runReference: string
  beforeAll(async () => {
    k = await makeAutomationKit()
    made = await k.active('overdue_tasks')
    runReference = (await k.run(made.reference)).json.data.reference
  })
  afterAll(async () => {
    await k.close()
  })

  /** Every route of the API with a real reference in it, and a body that would be accepted if the caller were allowed. */
  const routes = () =>
    automationCenterRoutes().map((route) => {
      const path = route.pattern.replace('/api/admin/automation-center', '').replace('/runs/:reference', `/runs/${runReference}`).replace(':reference', made.reference)
      const body = route.method === 'GET' ? undefined : path.endsWith('/run') ? { idempotencyKey: key() } : path.endsWith('/approve') ? { version: 1, configHash: 'a'.repeat(64), confirm: true } : path.endsWith('/automations') ? { type: 'overdue_tasks' } : path === '/evaluate' ? {} : { version: 99 }
      return { route, path, body }
    })

  it('puts every route behind the administrator\'s session, and none of them can be reached without one: a visitor is refused (401) and nothing is changed', async () => {
    const all = routes()
    expect(all.length).toBeGreaterThanOrEqual(17)
    const before = snapshot(k.s)
    for (const { route, path, body } of all) {
      expect(route.auth, route.pattern).toBe(true)
      expect(route.area, route.pattern).toBe('admin')
      const reply = await k.call(route.method, path, body, 'none')
      expect(reply.status, `${route.method} ${route.pattern}`).toBe(401)
    }
    expect(changedTables(before, snapshot(k.s))).toEqual([])
  })

  it('refuses an editor on every route, reading as well as changing (403), and nothing is changed or written to the audit log', async () => {
    const before = snapshot(k.s)
    for (const { route, path, body } of routes()) {
      const reply = await k.call(route.method, path, body, 'editor')
      expect(reply.status, `${route.method} ${route.pattern}`).toBe(403)
      expect(reply.json.error.code).toBe('forbidden')
    }
    expect(changedTables(before, snapshot(k.s))).toEqual([])
  })

  it('answers an editor the same for an automation that exists and one that does not: the right is checked before anything is looked up', async () => {
    for (const [method, path, body] of [
      ['POST', '/automations/AUT-ZZZZZZZZ/run', { idempotencyKey: key() }],
      ['POST', `/automations/${made.reference}/run`, { idempotencyKey: key() }],
      ['POST', '/automations/AUT-ZZZZZZZZ/approve', { version: 1, configHash: 'a'.repeat(64), confirm: true }],
      ['POST', `/automations/${made.reference}/approve`, { version: 1, configHash: 'a'.repeat(64), confirm: true }],
      ['PUT', '/automations/AUT-ZZZZZZZZ', { version: 1, label: 'x' }],
      ['PUT', `/automations/${made.reference}`, { version: 1, label: 'x' }],
      ['POST', '/automations/AUT-ZZZZZZZZ/pause', { version: 1 }],
      ['POST', `/automations/${made.reference}/pause`, { version: 1 }],
    ] as const) {
      expect((await k.call(method, path, body, 'editor')).status, `${method} ${path}`).toBe(403)
    }
  })

  it('says the same thing about an automation that does not exist whatever the reference looks like, and shows nothing about how the server works in any refusal', async () => {
    const missing = await k.call('GET', '/automations/AUT-ZZZZZZZZ')
    const malformed = await k.call('GET', '/automations/not-a-reference')
    expect([missing.status, malformed.status]).toEqual([404, 404])
    expect(missing.json.error.message).toBe(malformed.json.error.message)
    expect((await k.call('GET', '/runs/RUN-ZZZZZZZZ')).status).toBe(404)
    // A refusal is a code, a short sentence and a request id: no stack, no query, no file, no database words.
    const refusals = [
      missing,
      await k.call('POST', '/automations', { type: 'nothing' }),
      await k.call('POST', '/automations', { type: 'overdue_tasks', sql: 'DROP TABLE automations' }),
      await k.call('POST', `/automations/${made.reference}/pause`, { version: 99 }),
      await k.call('POST', `/automations/${made.reference}/run`, { idempotencyKey: 'short' }),
      await k.call('GET', '/runs?status=bogus'),
      await k.call('GET', '/automations', undefined, 'none'),
      await k.call('GET', '/automations', undefined, 'editor'),
    ]
    for (const reply of refusals) {
      expect(Object.keys(reply.json), reply.text).toEqual(['error'])
      expect(Object.keys(reply.json.error).sort().filter((name) => !['code', 'message', 'requestId', 'details'].includes(name))).toEqual([])
      expect(reply.text, reply.text).not.toMatch(/node:|\.ts\b|\.js\b|sqlite|constraint|stack|select |insert |update |at \S+ \(/i)
    }
  })

  it('has no way to delete an automation, a run or any history through the API: only the routes it lists exist', async () => {
    const before = snapshot(k.s)
    for (const method of ['DELETE', 'PATCH'] as const) for (const path of [`/automations/${made.reference}`, `/runs/${runReference}`, '/runs', '/automations']) expect([404, 405], `${method} ${path}`).toContain((await k.call(method, path)).status)
    for (const path of ['/events', '/audit', `/automations/${made.reference}/history`, `/automations/${made.reference}/events`]) expect((await k.call('GET', path)).status, path).toBe(404)
    expect(changedTables(before, snapshot(k.s))).toEqual([])
  })

  it('refuses a change that comes from another site or without the session\'s CSRF token, and changes nothing', async () => {
    const before = snapshot(k.s)
    const admin = (k.work.kit as any).admin as Record<string, string>
    const body = { version: made.version }
    const path = `/api/admin/automation-center/automations/${made.reference}/pause`
    const attempt = (headers: Record<string, string>) => k.s.api(path, { method: 'POST', body, headers })
    expect((await attempt({ Cookie: admin.Cookie! })).json.error.code).toBe('csrf_failed')
    expect((await attempt({ Cookie: admin.Cookie!, 'X-CSRF-Token': 'wrong'.repeat(8) })).json.error.code).toBe('csrf_failed')
    expect((await attempt({ ...admin, Origin: 'https://evil.example' })).json.error.code).toBe('origin_not_allowed')
    expect((await attempt({ ...admin, 'Sec-Fetch-Site': 'cross-site' })).json.error.code).toBe('origin_not_allowed')
    expect(changedTables(before, snapshot(k.s))).toEqual([])
    expect(rowOf(k.s, made.reference).status).toBe('active')
  })

  it('accepts only a JSON object of reasonable size, and refuses anything else before a handler sees it', async () => {
    const admin = (k.work.kit as any).admin as Record<string, string>
    const path = '/api/admin/automation-center/automations'
    const before = snapshot(k.s)
    expect((await k.s.api(path, { method: 'POST', raw: 'type=overdue_tasks', headers: { ...admin, 'Content-Type': 'application/x-www-form-urlencoded' } })).status).toBe(415)
    expect((await k.s.api(path, { method: 'POST', raw: '{"type":', headers: admin })).status).toBe(400)
    expect((await k.s.api(path, { method: 'POST', raw: '["overdue_tasks"]', headers: admin })).status).toBe(400)
    expect((await k.s.api(path, { method: 'POST', raw: '', headers: admin })).status).toBe(400)
    expect((await k.s.api(path, { method: 'POST', raw: JSON.stringify({ type: 'overdue_tasks', label: 'x'.repeat(70_000) }), headers: admin })).status).toBe(413)
    expect(changedTables(before, snapshot(k.s))).toEqual([])
  })

  it('changes nothing for a person whose role was taken away or whose account was switched off, from the next request on, with the same cookie', async () => {
    const second = await k.s.signIn('admin', 'sec-demoted@site.test')
    const head = headersOf(second)
    const own = await k.s.api('/api/admin/automation-center/automations', { method: 'POST', body: { type: 'overdue_tasks' }, headers: head })
    expect(own.status).toBe(201)
    const reference = own.json.data.reference
    const call = (method: string, path: string, body?: unknown) => k.s.api(`/api/admin/automation-center${path}`, { method, body, headers: head })
    k.s.db.run("UPDATE admin_users SET role = 'editor' WHERE email = 'sec-demoted@site.test'")
    expect((await call('GET', '/automations')).status).toBe(403)
    expect((await call('POST', `/automations/${reference}/activate`, { version: 1 })).status).toBe(403)
    expect((await call('POST', `/automations/${reference}/run`, { idempotencyKey: key(), simulated: true })).status).toBe(403)
    expect(rowOf(k.s, reference).status).toBe('draft')
    k.s.db.run("UPDATE admin_users SET role = 'admin', status = 'disabled' WHERE email = 'sec-demoted@site.test'")
    expect((await call('GET', '/automations')).status).toBe(401)
    expect((await call('POST', `/automations/${reference}/cancel`, { version: 1 })).status).toBe(401)
    expect(rowOf(k.s, reference).status).toBe('draft')
  })

  it('keeps the Automation Center\'s audit lines out of the dashboard of a role that cannot open it, and shows them to one that can', async () => {
    const dashboard = async (as: 'admin' | 'editor') => ((await k.s.api('/api/admin/dashboard', { headers: (k.work.kit as any)[as] })).json.data.activity as Array<{ action: string; entityId: string | null }>) ?? []
    expect(auditCount(k.s)).toBeGreaterThan(0)
    const asEditor = await dashboard('editor')
    expect(asEditor.filter((line) => line.action.startsWith('automation.'))).toEqual([])
    expect(JSON.stringify(asEditor)).not.toContain(made.reference)
    // An administrator still sees them (and the feed still has other things in it for the editor).
    expect((await dashboard('admin')).some((line) => line.action.startsWith('automation.'))).toBe(true)
    expect(asEditor.length).toBeGreaterThan(0)
  })
})

// ---- the same code, called without the route -------------------------------------------------------------------------------------------------

describe('the services refuse a caller who may not manage automations, even without the route (TASK 45)', () => {
  let k: AutomationKit
  beforeAll(async () => {
    k = await makeAutomationKit()
  })
  afterAll(async () => {
    await k.close()
  })

  it('refuses every lifecycle move and the evaluation for an editor, and leaves the database as it was', async () => {
    const waiting = await k.create('stale_request_triage')
    const requested = (await k.step(waiting.reference, 'activate', 1)).json.data
    const active = await k.active('overdue_tasks')
    await k.s.signIn('editor', 'sec-direct@site.test')
    const editor = sessionOf(k.s, 'sec-direct@site.test')
    const app = k.s.app.context
    const before = snapshot(k.s)
    const attempts: Array<[string, () => unknown]> = [
      ['create', () => createAutomation(app, editor, { type: 'overdue_tasks', label: null, params: undefined, schedule: undefined })],
      ['edit', () => editAutomation(app, editor, active.reference, active.version, { type: 'overdue_tasks', label: 'x', params: undefined, schedule: undefined })],
      ['activate', () => activateAutomation(app, editor, waiting.reference, 1)],
      ['approve', () => approveAutomation(app, editor, waiting.reference, { version: requested.version, configHash: requested.configHash })],
      ['withdraw', () => withdrawApproval(app, editor, waiting.reference, requested.version)],
      ['pause', () => pauseAutomation(app, editor, active.reference, active.version)],
      ['resume', () => resumeAutomation(app, editor, active.reference, active.version)],
      ['disable', () => disableAutomation(app, editor, active.reference, active.version)],
      ['cancel', () => cancelAutomation(app, editor, active.reference, active.version)],
      ['evaluate', () => evaluateDue(app, editor)],
    ]
    for (const [name, call] of attempts) expect(refusal(call), name).toMatchObject({ status: 403, code: 'forbidden' })
    expect(changedTables(before, snapshot(k.s))).toEqual([])
    expect(k.s.db.get(`SELECT value FROM settings WHERE key = '${LAST_EVALUATION}'`)).toBeUndefined()
  })

  it('does not run a check for a caller who may not, and records the run as skipped for that reason', async () => {
    const active = await k.active('overdue_tasks')
    await k.s.signIn('editor', 'sec-direct-run@site.test')
    const editor = sessionOf(k.s, 'sec-direct-run@site.test')
    let calls = 0
    const run = await withCheck(
      'overdue_tasks',
      () => {
        calls += 1
        return { outcome: 'nothing_found', reason: null, items: [], facts: {} }
      },
      () => runAutomation(k.s.app.context, rowOf(k.s, active.reference).id, { trigger: 'manual', simulated: false, idempotencyKey: `manual:${key()}`, slot: null, attempt: 1, requestedBy: editor }),
    )
    expect(run).toMatchObject({ status: 'skipped', reason: 'permission_lost' })
    expect(calls).toBe(0)
  })
})

// ---- a closed catalogue and strict bodies --------------------------------------------------------------------------------------------------------

describe('what can be configured: a closed catalogue and strict bodies (TASK 45)', () => {
  let k: AutomationKit
  beforeAll(async () => {
    k = await makeAutomationKit()
  })
  afterAll(async () => {
    await k.close()
  })
  const count = () => k.s.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM automations')!.n
  const fields = (reply: { json: any }) => reply.json?.error?.details?.fields

  it('creates nothing for a type the registry does not list, however it is written: a name that is not a string, a name that only reads like one, an inherited name, a forbidden category', async () => {
    const before = count()
    const crafted: unknown[] = [
      ['overdue_tasks'],
      [['overdue_tasks']],
      { toString: 'overdue_tasks' },
      null,
      42,
      true,
      'OVERDUE_TASKS',
      ' overdue_tasks',
      'overdue_tasks ',
      'overdue_tasks\u0000',
      'overdue_tasks;DROP TABLE automations',
      '__proto__',
      'constructor',
      'toString',
      'hasOwnProperty',
      'x'.repeat(10_000),
      'send_email',
      'run_sql',
      'shell_command',
      'fetch_url',
      ...UNSUPPORTED,
    ]
    for (const type of crafted) {
      const reply = await k.call('POST', '/automations', { type })
      expect(reply.status, JSON.stringify(type).slice(0, 60)).toBe(422)
      expect(fields(reply), JSON.stringify(type).slice(0, 60)).toEqual({ type: 'invalid' })
    }
    expect(count()).toBe(before)
    // The only way in is a type of the registry, and what is stored is the registry's own text of it.
    expect((await k.create('overdue_tasks')).type).toBe('overdue_tasks')
    expect(TYPES.every((type) => type.effects.every((effect) => effect === 'report' || effect === 'proposal'))).toBe(true)
  })

  it('refuses every key that is not part of the contract, at the top and inside the parameters and the schedule, including the names every object inherits', async () => {
    const before = count()
    const base = { type: 'upcoming_deadlines' }
    const raw = (json: string) => k.s.api('/api/admin/automation-center/automations', { method: 'POST', raw: json, headers: (k.work.kit as any).admin })
    for (const extra of ['status', 'executionClass', 'effects', 'permission', 'approved_hash', 'approvedHash', 'owner_id', 'config_hash', 'version', 'url', 'sql', 'command', 'script', 'code']) {
      const reply = await k.call('POST', '/automations', { ...base, [extra]: 'x' })
      expect(reply.status, extra).toBe(422)
      expect(fields(reply), extra).toEqual({ [extra]: 'unknown' })
    }
    // The names every object has, sent as keys (JSON can make `__proto__` an own key): refused, not ignored.
    for (const name of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
      const top = await raw(`{"type":"upcoming_deadlines","${name}":1}`)
      expect(top.status, `top ${name}`).toBe(422)
      expect(Object.keys(fields(top)), `top ${name}`).toEqual([name])
      const inParams = await raw(`{"type":"upcoming_deadlines","params":{"${name}":1}}`)
      expect(inParams.status, `params ${name}`).toBe(422)
      expect(fields(inParams), `params ${name}`).toEqual({ [`params.${name}`]: 'unknown' })
      const inSchedule = await raw(`{"type":"upcoming_deadlines","schedule":{"kind":"daily","time":"08:00","${name}":1}}`)
      expect(inSchedule.status, `schedule ${name}`).toBe(422)
    }
    for (const params of [{ days: 14, sql: 'x' }, { days: 14, url: 'https://example.com' }, [], 'days', 7]) expect((await k.call('POST', '/automations', { ...base, params })).status, JSON.stringify(params)).toBe(422)
    expect(count()).toBe(before)
  })

  it('keeps the type and the identity of an automation out of reach of an edit, and refuses values outside the bounds', async () => {
    const made = await k.create('upcoming_deadlines', { params: { days: 14 } })
    const edit = (body: Record<string, unknown>) => k.call('PUT', `/automations/${made.reference}`, { version: 1, ...body })
    for (const extra of ['type', 'status', 'config_hash', 'approved_hash', 'owner_id', 'reference', 'id']) expect((await edit({ [extra]: 'x' })).status, extra).toBe(422)
    for (const days of [0, 31, -1, 1.5, '7', null, true, Number.MAX_SAFE_INTEGER]) expect((await edit({ params: { days } })).status, String(days)).toBe(422)
    for (const schedule of [{ kind: 'daily', time: '24:00' }, { kind: 'daily', time: '8:00' }, { kind: 'daily', time: '08:00', weekday: 1 }, { kind: 'weekly', time: '08:00' }, { kind: 'weekly', time: '08:00', weekday: 8 }, { kind: 'none', time: '08:00' }, { kind: 'hourly' }, { kind: 'daily', time: '08:00', cron: '* * * * *' }, 'daily']) {
      expect((await edit({ schedule })).status, JSON.stringify(schedule)).toBe(422)
    }
    expect((await edit({ label: 'x'.repeat(81) })).status).toBe(422)
    expect(rowOf(k.s, made.reference)).toMatchObject({ version: 1, type: 'upcoming_deadlines', params_json: '{"days":14}' })
    // Versions are integers from 1; anything else is refused before the lifecycle looks at it.
    for (const version of [0, -1, 1.5, '1', null, true]) expect((await k.call('POST', `/automations/${made.reference}/pause`, { version })).status, String(version)).toBe(422)
  })

  it('refuses an idempotency key that is not 16 to 80 letters, digits, - or _, so no request can name a key the schedule uses', async () => {
    const made = await k.active('overdue_tasks')
    for (const bad of ['short', 'x'.repeat(81), 'has space in it 12345', 'schedule:2026-11-03T06:00:00.000Z:1', 'manual:abcdefghijklmnop', 'ünïcödé-ünïcödé-ünïcödé', '../../etc/passwd/123', "a'; DROP TABLE--1234567"]) {
      expect((await k.call('POST', `/automations/${made.reference}/run`, { idempotencyKey: bad })).status, bad).toBe(422)
    }
    expect((await k.call('POST', `/automations/${made.reference}/run`, { idempotencyKey: key(), simulated: 'true' })).status).toBe(422)
    expect((await k.call('POST', `/automations/${made.reference}/run`, { idempotencyKey: key(), extra: 1 })).status).toBe(422)
    expect(k.s.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM automation_runs WHERE idempotency_key LIKE 'schedule:%'")!.n).toBe(0)
  })

  it('bounds paging and filters, escapes what is searched for, and refuses a day that is not on the calendar', async () => {
    await k.create('overdue_tasks', { label: 'Plain label' })
    for (const page of ['0', '-5', 'abc', '99999999', '1e3', '']) {
      const reply = await k.call('GET', `/automations?page=${page}`)
      expect(reply.status, page).toBe(200)
      expect(reply.json.data.page, page).toBeGreaterThanOrEqual(1)
      expect(reply.json.data.page, page).toBeLessThanOrEqual(1000)
    }
    for (const wildcard of ['%25', '_', '%25%25', '\\']) expect((await k.call('GET', `/automations?q=${wildcard}`)).json.data.items, wildcard).toEqual([])
    expect((await k.call('GET', `/automations?q=${'x'.repeat(1500)}`)).status).toBe(200)
    // An address longer than the server takes is refused before any handler.
    expect((await k.call('GET', `/automations?q=${'x'.repeat(5000)}`)).status).toBe(414)
    for (const query of ['status=bogus', 'type=constructor', 'type=__proto__', 'type=sql']) expect((await k.call('GET', `/automations?${query}`)).status, query).toBe(422)
    for (const query of ['status=bogus', 'trigger=cron', 'automation=AUT-bad', 'q=%3Cscript%3E', 'from=2026-02-31', 'from=2026-13-45', 'to=2026-99-99', 'to=0000-00-00', 'from=2026-1-1', 'to=2026-11-03T10:00:00Z', 'from=%27%3B--']) {
      const reply = await k.call('GET', `/runs?${query}`)
      expect(reply.status, query).toBe(422)
    }
    expect((await k.call('GET', '/runs?from=2026-11-01&to=2026-11-03&status=completed&trigger=manual')).status).toBe(200)
    expect((await k.call('GET', '/runs?from=2024-02-29&to=2024-02-29')).status).toBe(200)
  })
})

// ---- approval and configuration integrity --------------------------------------------------------------------------------------------------------

describe('the approval of an automation (TASK 45)', () => {
  let k: AutomationKit
  beforeAll(async () => {
    k = await makeAutomationKit({ AI_AUTOMATION_ENABLED: 'true', AI_AUTOMATION_MAX_PENDING: '100' })
  })
  afterAll(async () => {
    await k.close()
  })

  const approved = async (params = { olderThanDays: 3, maxProposals: 5 }) => {
    const made = await k.create('stale_request_triage', { params })
    const waiting = (await k.step(made.reference, 'activate', 1)).json.data
    const active = (await k.call('POST', `/automations/${made.reference}/approve`, { version: waiting.version, configHash: waiting.configHash, confirm: true })).json.data
    expect(active).toMatchObject({ status: 'active', approval: { valid: true } })
    return active
  }

  it('stays valid when only the label changes, because the label is not what was approved: the automation keeps running and does not have to be approved again', async () => {
    const active = await approved()
    const renamed = (await k.call('PUT', `/automations/${active.reference}`, { version: active.version, label: 'Triage of old requests' })).json.data
    expect(renamed).toMatchObject({ status: 'active', version: 2, label: 'Triage of old requests', configHash: active.configHash, approval: { configHash: active.configHash, valid: true } })
    expect(renamed.abilities).toMatchObject({ run: true })
    const run = await k.run(active.reference)
    expect(run.json.data).toMatchObject({ status: 'completed' })
    expect(run.json.data.reason).toBeNull()
    // And the same for a paused one: resuming does not ask for an approval that is still good.
    const paused = (await k.step(active.reference, 'pause', 2)).json.data
    const renamedAgain = (await k.call('PUT', `/automations/${active.reference}`, { version: paused.version, label: 'Triage, paused' })).json.data
    expect(renamedAgain).toMatchObject({ status: 'paused', approval: { valid: true } })
    expect((await k.step(active.reference, 'resume', renamedAgain.version)).json.data.status).toBe('active')
  })

  it('does not count any more as soon as the type, a parameter or the schedule changes, and an automation changed back to what was approved is not approved again by that', async () => {
    const active = await approved()
    const changed = (await k.call('PUT', `/automations/${active.reference}`, { version: active.version, params: { olderThanDays: 3, maxProposals: 6 } })).json.data
    expect(changed).toMatchObject({ status: 'awaiting_approval', approval: { valid: false } })
    // Back to exactly what was approved: a new version, so the old approval still does not count, and it has to be approved again by a person.
    const back = (await k.call('PUT', `/automations/${active.reference}`, { version: changed.version, params: { olderThanDays: 3, maxProposals: 5 } })).json.data
    expect(back).toMatchObject({ status: 'awaiting_approval', configHash: active.configHash, approval: { valid: false } })
    expect((await k.run(active.reference)).json.error.details.reason).toBe('not_active')
    const stale = await k.call('POST', `/automations/${active.reference}/approve`, { version: active.version, configHash: active.configHash, confirm: true })
    expect(stale.json.error.details.reason).toBe('configuration_changed')
    // A schedule change is a change of what was approved too.
    const second = await approved({ olderThanDays: 4, maxProposals: 5 })
    const scheduled = (await k.call('PUT', `/automations/${second.reference}`, { version: second.version, params: { olderThanDays: 4, maxProposals: 5 }, schedule: { kind: 'daily', time: '09:00' } })).json.data
    expect(scheduled).toMatchObject({ status: 'awaiting_approval', approval: { valid: false } })
  })

  it('cannot be brought back by switching the automation off and on, or by pausing and resuming after a change', async () => {
    const active = await approved()
    const disabled = (await k.step(active.reference, 'disable', active.version)).json.data
    expect(disabled).toMatchObject({ status: 'disabled', approval: null })
    const again = (await k.step(active.reference, 'activate', disabled.version)).json.data
    expect(again.status).toBe('awaiting_approval')
    // Switching it on again is a request for a new approval: until a person gives it (an explicit call with the version and the hash they reviewed), nothing runs.
    expect((await k.run(active.reference)).json.error.details.reason).toBe('not_active')
    expect(rowOf(k.s, active.reference)).toMatchObject({ status: 'awaiting_approval', approved_hash: null, approved_version: null, approved_by: null })
    expect((await k.call('POST', `/automations/${active.reference}/approve`, { version: active.version, configHash: 'd'.repeat(64), confirm: true })).json.error.details.reason).toBe('configuration_changed')
    // Paused, then changed by hand in the database as if by another process: resuming does not run it, and an approval that does not match is not one.
    const other = await approved({ olderThanDays: 5, maxProposals: 5 })
    const paused = (await k.step(other.reference, 'pause', other.version)).json.data
    k.s.db.run("UPDATE automations SET approved_hash = ? WHERE reference = ?", ['c'.repeat(64), other.reference])
    expect((await k.step(other.reference, 'resume', paused.version)).json.data.status).toBe('awaiting_approval')
  })

  it('is decided only on what the person reviewed: an edit that lands between their review and their approval wins, and nothing is approved', async () => {
    const made = await k.create('stale_request_triage', { params: { olderThanDays: 6, maxProposals: 5 } })
    const waiting = (await k.step(made.reference, 'activate', 1)).json.data
    const db = k.s.db
    const originalTransaction = db.transaction.bind(db)
    const originalRun = db.run.bind(db)
    let edited = false
    // Another process commits an edit after the approval has checked what the person reviewed and before it writes its own update.
    const spy = vi.spyOn(db, 'transaction').mockImplementation(((body: () => unknown) => {
      if (!edited) {
        edited = true
        originalRun("UPDATE automations SET params_json = '{\"olderThanDays\":2,\"maxProposals\":10}', config_hash = 'f' || substr(config_hash, 2), version = version + 1 WHERE reference = ?", [made.reference])
      }
      return originalTransaction(body)
    }) as typeof db.transaction)
    let reply: Awaited<ReturnType<typeof k.call>>
    try {
      reply = await k.call('POST', `/automations/${made.reference}/approve`, { version: waiting.version, configHash: waiting.configHash, confirm: true })
    } finally {
      spy.mockRestore()
    }
    expect(edited).toBe(true)
    expect(reply.status).toBe(409)
    expect(reply.json.error.details.reason).toBe('state_changed')
    expect(rowOf(k.s, made.reference)).toMatchObject({ status: 'awaiting_approval', version: 2, approved_hash: null, approved_version: null, approved_by: null })
    // The person whose screen is out of date cannot overwrite the newer configuration either.
    const stale = await k.call('PUT', `/automations/${made.reference}`, { version: 1, params: { olderThanDays: 9, maxProposals: 1 } })
    expect(stale.status).toBe(409)
    expect(rowOf(k.s, made.reference).params_json).toBe('{"olderThanDays":2,"maxProposals":10}')
  })

  it('writes every step that decides about it to the audit log, with who did it and which version, and nothing for a step that was refused', async () => {
    const made = await k.create('stale_request_triage', { params: { olderThanDays: 7, maxProposals: 5 } })
    const owner = k.s.db.get<{ id: string }>("SELECT id FROM admin_users WHERE email = 'owner@site.test'")!.id
    const waiting = (await k.step(made.reference, 'activate', 1)).json.data
    expect((await k.call('POST', `/automations/${made.reference}/approve`, { version: 1, configHash: 'a'.repeat(64), confirm: true })).status).toBe(409)
    const active = (await k.call('POST', `/automations/${made.reference}/approve`, { version: 1, configHash: waiting.configHash, confirm: true })).json.data
    const edited = (await k.call('PUT', `/automations/${made.reference}`, { version: active.version, params: { olderThanDays: 8, maxProposals: 5 } })).json.data
    await k.step(made.reference, 'disable', edited.version)
    const lines = k.s.db.all<{ action: string; actor_id: string | null; detail: string | null }>('SELECT action, actor_id, detail FROM audit_log WHERE entity_id = ? ORDER BY id', [made.reference])
    expect(lines.map((line) => line.action)).toEqual(['automation.created', 'automation.validated', 'automation.approval_requested', 'automation.approved', 'automation.edited', 'automation.validated', 'automation.approval_invalidated', 'automation.disabled'])
    for (const line of lines) expect(line.actor_id, line.action).toBe(owner)
    expect(JSON.parse(lines[3]!.detail!)).toMatchObject({ from: 'awaiting_approval', to: 'active', version: 1 })
    expect(JSON.parse(lines[6]!.detail!)).toMatchObject({ detail: 'configuration_changed' })
  })
})

// ---- what a run may and may not do --------------------------------------------------------------------------------------------------------------

describe('what a run leaves behind (TASK 45)', () => {
  let k: AutomationKit
  beforeAll(async () => {
    k = await makeAutomationKit({ AI_AUTOMATION_ENABLED: 'true', AI_AUTOMATION_MAX_PENDING: '100' })
    // Something for every check to look at: customers' requests that are old, a project with work.
    for (const [index, email] of ['one@example.com', 'two@example.com', 'three@example.com'].entries()) {
      const request = await k.work.kit.request(email)
      k.s.db.run('UPDATE quote_requests SET created_at = ? WHERE id = ?', [new Date(k.s.clock.now().getTime() - (4 + index) * DAY).toISOString(), request.id])
    }
  })
  afterAll(async () => {
    await k.close()
  })

  it('leaves nothing but the run itself behind when it is a preview, for every type there is: no counter, no audit line, no proposal, no other row of any table', async () => {
    for (const type of TYPES) {
      const made = await k.create(type.id)
      const before = snapshot(k.s)
      const reply = await k.run(made.reference, { simulated: true })
      expect(reply.status, type.id).toBe(201)
      expect(reply.json.data, type.id).toMatchObject({ simulated: true, status: 'completed' })
      expect(changedTables(before, snapshot(k.s)), type.id).toEqual(['automation_runs'])
    }
    expect(k.s.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_actions')!.n).toBe(0)
  })

  it('changes nothing outside the Automation Center\'s own tables when a read-only automation runs for real, for every read-only type', async () => {
    for (const type of TYPES.filter((candidate) => candidate.executionClass === 'read_only')) {
      const made = await k.active(type.id)
      const before = snapshot(k.s)
      const reply = await k.run(made.reference)
      expect(reply.status, type.id).toBe(201)
      expect(reply.json.data.status, type.id).toBe('completed')
      expect(changedTables(before, snapshot(k.s)).sort(), type.id).toEqual(['audit_log', 'automation_runs', 'automations'])
    }
  })

  it('only prepares proposals when the proposal type runs for real: they wait for a person, and no request, no message and no price is touched', async () => {
    const made = await k.create('stale_request_triage', { params: { olderThanDays: 3, maxProposals: 5 } })
    const waiting = (await k.step(made.reference, 'activate', 1)).json.data
    await k.call('POST', `/automations/${made.reference}/approve`, { version: waiting.version, configHash: waiting.configHash, confirm: true })
    const before = snapshot(k.s)
    const run = (await k.run(made.reference)).json.data
    expect(run).toMatchObject({ status: 'completed', proposals: 3 })
    const touched = changedTables(before, snapshot(k.s)).sort()
    expect(touched).toEqual(['ai_action_events', 'ai_actions', 'audit_log', 'automation_runs', 'automations'])
    expect(k.s.db.all<{ status: string }>('SELECT DISTINCT status FROM ai_actions')).toEqual([{ status: 'awaiting_approval' }])
    expect(k.s.db.all<{ status: string }>('SELECT DISTINCT status FROM quote_requests')).toEqual([{ status: 'new' }])
  })
})

describe('a person who loses the right while a run is going (TASK 45)', () => {
  let k: AutomationKit
  beforeAll(async () => {
    k = await makeAutomationKit({ AI_AUTOMATION_ENABLED: 'true', AI_AUTOMATION_MAX_PENDING: '100' })
    for (const [index, email] of ['a@example.com', 'b@example.com', 'c@example.com'].entries()) {
      const request = await k.work.kit.request(email)
      k.s.db.run('UPDATE quote_requests SET created_at = ? WHERE id = ?', [new Date(k.s.clock.now().getTime() - (4 + index) * DAY).toISOString(), request.id])
    }
  })
  afterAll(async () => {
    await k.close()
  })

  /** An administrator of their own, with an approved proposal automation: their role is taken away by "another process" at the moment `when` says. */
  async function demoteDuring(email: string, when: 'after_candidates' | 'after_first_proposal') {
    const sign = await k.s.signIn('admin', email)
    const head = headersOf(sign)
    const call = (method: string, path: string, body?: unknown) => k.s.api(`/api/admin/automation-center${path}`, { method, body, headers: head })
    const made = (await call('POST', '/automations', { type: 'stale_request_triage', params: { olderThanDays: 3, maxProposals: 5 } })).json.data
    const waiting = (await call('POST', `/automations/${made.reference}/activate`, { version: 1 })).json.data
    expect((await call('POST', `/automations/${made.reference}/approve`, { version: 1, configHash: waiting.configHash, confirm: true })).status).toBe(200)
    const db = k.s.db
    let demoted = false
    const demote = () => {
      if (demoted) return
      demoted = true
      db.run("UPDATE admin_users SET role = 'editor' WHERE email = ?", [email])
    }
    const originalAll = db.all.bind(db)
    const originalRun = db.run.bind(db)
    const spyAll = vi.spyOn(db, 'all').mockImplementation(((sql: string, params?: unknown[]) => {
      const rows = originalAll(sql, params as never)
      if (when === 'after_candidates' && sql.includes('FROM quote_requests r')) demote()
      return rows
    }) as typeof db.all)
    const spyRun = vi.spyOn(db, 'run').mockImplementation(((sql: string, params?: unknown[]) => {
      const result = originalRun(sql, params as never)
      if (when === 'after_first_proposal' && sql.includes('INSERT INTO ai_actions')) demote()
      return result
    }) as typeof db.run)
    let reply: Awaited<ReturnType<typeof call>>
    try {
      reply = await call('POST', `/automations/${made.reference}/run`, { idempotencyKey: key() })
    } finally {
      spyAll.mockRestore()
      spyRun.mockRestore()
    }
    expect(demoted).toBe(true)
    return { run: reply.json.data, proposals: db.get<{ n: number }>("SELECT COUNT(*) AS n FROM ai_actions WHERE admin_id = (SELECT id FROM admin_users WHERE email = ?)", [email])!.n }
  }

  it('proposes nothing more in their name once their role is gone, and says why instead of reporting nothing found', async () => {
    const { run, proposals } = await demoteDuring('sec-lost-first@site.test', 'after_candidates')
    expect(proposals).toBe(0)
    expect(run).toMatchObject({ status: 'completed', reason: 'permission_lost', proposals: 0, outcome: { outcome: 'unavailable', reason: 'permission_lost' } })
  })

  it('keeps what was proposed while they still had it, stops at the first check that fails, and says that it stopped', async () => {
    const { run, proposals } = await demoteDuring('sec-lost-later@site.test', 'after_first_proposal')
    expect(proposals).toBe(1)
    expect(run).toMatchObject({ status: 'completed', proposals: 1, outcome: { outcome: 'proposals_created', facts: { candidates: 3, created: 1, permissionLost: true } } })
  })
})

// ---- what the audit log and the history keep, and never keep -------------------------------------------------------------------------------------

describe('what the audit log, the history and the answers keep (TASK 45)', () => {
  let k: AutomationKit
  beforeAll(async () => {
    k = await makeAutomationKit()
  })
  afterAll(async () => {
    await k.close()
  })

  it('never copies a label, an e-mail address, a key or a secret into the audit log, the history, a run or the log, and does not let a label shape an audit line', async () => {
    const label = 'Review for customer@example.com "}, "action":"admin.login", {"x":"'
    const idempotency = `${key()}`
    const made = await k.create('overdue_tasks', { label, schedule: { kind: 'daily', time: '08:00' } })
    expect(made.label).toBe(label.replace(/\s+/g, ' '))
    const active = (await k.step(made.reference, 'activate', 1)).json.data
    const run = await k.run(active.reference, { key: idempotency })
    await k.run(active.reference, { simulated: true })
    await k.call('PUT', `/automations/${made.reference}`, { version: active.version, label: `${label} again`, params: {}, schedule: { kind: 'weekly', time: '09:00', weekday: 2 } })
    await k.call('POST', '/evaluate', {})
    expect(run.text).not.toContain(idempotency)
    const stored = JSON.stringify([
      k.s.db.all('SELECT action, actor_id, entity_type, entity_id, detail FROM audit_log'),
      k.s.db.all('SELECT * FROM automation_events'),
      k.s.db.all('SELECT outcome_json, reason FROM automation_runs'),
      k.s.logs,
    ])
    expect(stored).not.toContain('customer@example.com')
    expect(stored).not.toContain('Review for')
    expect(stored).not.toContain(idempotency)
    // The label did not make an audit line of its own: every action is one the Automation Center writes.
    const actions = k.s.db.all<{ action: string }>("SELECT DISTINCT action FROM audit_log WHERE entity_id = ? OR action LIKE 'automation.%'", [made.reference]).map((row) => row.action)
    expect(actions.filter((action) => !action.startsWith('automation.'))).toEqual([])
  })

  it('shows no secret, token, password or cookie in any answer, and no internal field of a run', async () => {
    const made = await k.active('maintenance_reminders')
    const run = (await k.run(made.reference)).json.data
    const answers = [
      await k.call('GET', '/config'),
      await k.call('GET', '/overview'),
      await k.call('GET', '/automations'),
      await k.call('GET', `/automations/${made.reference}`),
      await k.call('GET', '/runs'),
      await k.call('GET', `/runs/${run.reference}`),
    ]
    for (const answer of answers) {
      expect(answer.status).toBe(200)
      expect(answer.text).not.toMatch(/csrf|token|password|secret|api[_-]?key|cookie|bearer/i)
    }
    expect(run.diagnostics.idempotencyKey).toBe('manual')
  })

  it('has no code that changes or removes a line of the audit log or of an automation\'s history, and the history refuses it in the database too', () => {
    const files: string[] = []
    const walk = (directory: string) => {
      for (const name of readdirSync(directory)) {
        const path = join(directory, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (path.endsWith('.ts')) files.push(path)
      }
    }
    walk(join(import.meta.dirname, '..', 'src'))
    expect(files.length).toBeGreaterThan(100)
    for (const file of files) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/(UPDATE\s+(audit_log|automation_events)\b|DELETE\s+FROM\s+(audit_log|automation_events)\b)/i)
    }
    expect(() => k.s.db.run("UPDATE automation_events SET kind = 'forged'")).toThrow()
    expect(() => k.s.db.run('DELETE FROM automation_events')).toThrow()
  })
})

// ---- what a run keeps of what a check returned ---------------------------------------------------------------------------------------------------

describe('what a run keeps of what a check returned, and a role that has the system rights but not the data (TASK 45)', () => {
  let k: AutomationKit
  beforeAll(async () => {
    k = await makeAutomationKit()
  })
  afterAll(async () => {
    await k.close()
  })

  it('stores only codes, counts, references and dates, whatever a check returns: no name, no address, no free text, and nothing of an exception', async () => {
    const made = await k.active('overdue_tasks')
    const leaking = (): CheckResult =>
      ({
        outcome: 'findings',
        reason: 'Ada Lovelace <ada@example.com>',
        items: [{ kind: 'task_overdue', reference: 'TSK-ABC123', date: '2026-11-01', severity: 'high', path: '/client-projects/abc/work', value: 3, page: '/services', name: 'Ada Lovelace', email: 'ada@example.com', message: 'Please call me at +36 30 123 4567' }],
        facts: { count: 1, contact: 'ada@example.com', note: 'free text about Ada', secretKey: 'sk-live-0123456789' },
      }) as unknown as CheckResult
    const run = (await withCheck('overdue_tasks', leaking, () => k.run(made.reference))).json.data
    expect(run).toMatchObject({ status: 'completed', outcome: { outcome: 'findings', items: [{ kind: 'task_overdue', reference: 'TSK-ABC123' }], facts: { count: 1 } } })
    const stored = JSON.stringify([k.s.db.all('SELECT outcome_json, reason FROM automation_runs'), run, (await k.call('GET', `/runs/${run.reference}`)).text, k.s.db.all('SELECT detail FROM audit_log'), k.s.logs])
    for (const secret of ['Ada', 'ada@example.com', '+36', 'free text', 'sk-live', 'Please call']) expect(stored, secret).not.toContain(secret)
    // A check that fails with a message full of secrets leaves a reason code and nothing of the message, in the run, the audit log and the log.
    const failed = (
      await withCheck(
        'overdue_tasks',
        () => {
          throw new Error('SMTP login failed for hunter2 at C:/srv/app/secret.ts')
        },
        () => k.run(made.reference),
      )
    ).json.data
    expect(failed).toMatchObject({ status: 'failed', reason: 'internal_error', outcome: null })
    const afterFailure = JSON.stringify([failed, k.s.db.all('SELECT outcome_json, reason FROM automation_runs'), k.s.db.all('SELECT detail FROM audit_log'), k.s.logs])
    for (const secret of ['hunter2', 'SMTP login', 'secret.ts']) expect(afterFailure, secret).not.toContain(secret)
  })

  /** Takes one permission away from the administrator's grants for the length of `body` (the list `permissionsOf` returns is the one the check reads) and puts it back. */
  async function without<T>(permission: Permission, body: () => Promise<T>): Promise<T> {
    const grants = permissionsOf('admin') as Permission[]
    const index = grants.indexOf(permission)
    expect(index).toBeGreaterThanOrEqual(0)
    grants.splice(index, 1)
    try {
      return await body()
    } finally {
      grants.splice(index, 0, permission)
    }
  }

  it('keeps reading, changing and what a run found apart: a role with the system rights but without the type\'s data permission cannot manage that type, and does not see what it found', async () => {
    const made = await k.active('overdue_tasks')
    const run = (await k.run(made.reference)).json.data
    expect((await k.call('GET', `/runs/${run.reference}`)).json.data).toMatchObject({ hidden: false, outcome: { outcome: expect.any(String) } })
    await without('clients:read', async () => {
      // Reading is still allowed (system:read), but what the run found is not shown, and the catalogue says that this type is not for this role.
      expect((await k.call('GET', `/runs/${run.reference}`)).json.data).toMatchObject({ hidden: true, outcome: null })
      const types = (await k.call('GET', '/config')).json.data.types as Array<{ id: string; permitted: boolean }>
      expect(types.find((type) => type.id === 'overdue_tasks')!.permitted).toBe(false)
      expect(types.find((type) => type.id === 'quotes_awaiting_decision')!.permitted).toBe(true)
      const before = snapshot(k.s)
      expect((await k.call('POST', '/automations', { type: 'overdue_tasks' })).status).toBe(403)
      expect((await k.call('PUT', `/automations/${made.reference}`, { version: made.version, label: 'x' })).status).toBe(403)
      expect((await k.run(made.reference)).status).toBe(403)
      expect((await k.run(made.reference, { simulated: true })).status).toBe(403)
      expect(changedTables(before, snapshot(k.s))).toEqual([])
      // Doing less is still possible with the system right alone, and a type that needs another permission is unaffected.
      expect((await k.step(made.reference, 'pause', made.version)).status).toBe(200)
      expect((await k.create('quotes_awaiting_decision')).status).toBe('draft')
    })
    expect((await k.step(made.reference, 'resume', made.version)).json.data.status).toBe('active')
    expect((await k.run(made.reference)).status).toBe(201)
  })

  it('hides what a run found when its type is no longer in the registry, instead of showing it to whoever may read the system', async () => {
    const made = await k.active('overdue_tasks')
    const run = (await k.run(made.reference)).json.data
    expect((await k.call('GET', `/runs/${run.reference}`)).json.data.hidden).toBe(false)
    k.s.db.run("UPDATE automation_runs SET type = 'retired_type' WHERE reference = ?", [run.reference])
    expect((await k.call('GET', `/runs/${run.reference}`)).json.data).toMatchObject({ hidden: true, outcome: null })
  })
})
