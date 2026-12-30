import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Database } from '../src/db/database.ts'
import { MIGRATIONS_DIRECTORY, migrate } from '../src/db/migrate.ts'
import { CHECKS, type CheckCtx } from '../src/modules/automation/checks.ts'
import { evaluateDue, MAX_ATTEMPTS_PER_SLOT, MAX_CONSECUTIVE_FAILURES, runAutomation } from '../src/modules/automation/engine.ts'
import { canMove, TRANSITIONS } from '../src/modules/automation/lifecycle.ts'
import { MAX_ITEMS, redact, type CheckResult } from '../src/modules/automation/redact.ts'
import { CATEGORIES, EXECUTION_CLASSES, findType, needsApproval, readParams, TYPES, UNSUPPORTED } from '../src/modules/automation/registry.ts'
import { instantOf, latestSlot, nextSlot, readSchedule, slotsBetween } from '../src/modules/automation/schedule.ts'
import { configHashOf, STATUSES } from '../src/modules/automation/store.ts'
import { runMaintenance } from '../src/modules/system/maintenance.ts'
import { key, makeAutomationKit, type AutomationKit } from './automationKit.ts'
import { startServer, TestClock, type TestServer } from './helpers.ts'

/**
 * PROMPT 41: the Automation Center. These tests go through the real HTTP API and the real engine, and look at the real tables. What they hold the system to: only the types written
 * in code exist and none of them can do what is not allowed; a configuration is strict; an automation that can do more than read needs an approval of its exact version, and any
 * change withdraws it; a run is one run per idempotency key, alone, bounded in time, and re-checks who it acts for; failures are counted, retried within limits and pause the
 * automation; nothing switched off comes back by itself; every move is in an append-only history and the audit log; a run keeps only codes, counts, references and dates; and the
 * analytics count what really happened, saying "no data" instead of zero.
 */

vi.setConfig({ testTimeout: 60_000 })

const DAY = 86_400_000
/** Every permission a role can have (modules/auth/permissions.ts). */
const PERMISSIONS = ['requests:read', 'requests:write', 'requests:delete', 'catalog:write', 'catalog:delete', 'content:write', 'content:delete', 'system:read', 'system:write', 'clients:read', 'clients:projects', 'clients:write', 'assistant:use']
const checks = CHECKS as Record<string, (ctx: CheckCtx) => CheckResult>

/** Replaces a type's check for one block of code (the engine and the test share the module). */
async function withCheck<T>(type: string, replacement: (ctx: CheckCtx) => CheckResult, body: () => Promise<T> | T): Promise<T> {
  const original = checks[type]!
  checks[type] = replacement
  try {
    return await body()
  } finally {
    checks[type] = original
  }
}

const failing = (): CheckResult => {
  throw new Error('a check that fails on purpose')
}

const rowOf = (s: TestServer, reference: string) => s.db.get<any>('SELECT * FROM automations WHERE reference = ?', [reference])!
const runsOf = (s: TestServer, reference: string) => s.db.all<any>('SELECT r.* FROM automation_runs r JOIN automations a ON a.id = r.automation_id WHERE a.reference = ? ORDER BY r.rowid', [reference])
const eventsOf = (s: TestServer, reference: string) => s.db.all<any>('SELECT e.* FROM automation_events e JOIN automations a ON a.id = e.automation_id WHERE a.reference = ? ORDER BY e.id', [reference])
const auditsOf = (s: TestServer, reference: string) => s.db.all<{ action: string; actor_id: string | null; detail: string | null }>("SELECT action, actor_id, detail FROM audit_log WHERE entity_id = ? AND action LIKE 'automation.%' ORDER BY id", [reference])

// ---- the registry -----------------------------------------------------------------------------------------------------------------------

describe('the registry of automation types', () => {
  it('is a closed list in code: every type has a check, a known category, class and permission, and only the effects its class allows', () => {
    expect(new Set(TYPES.map((type) => type.id)).size).toBe(TYPES.length)
    expect(Object.keys(CHECKS).sort()).toEqual(TYPES.map((type) => type.id).sort())
    for (const type of TYPES) {
      expect(CATEGORIES, type.id).toContain(type.category)
      expect(EXECUTION_CLASSES, type.id).toContain(type.executionClass)
      expect(PERMISSIONS, type.id).toContain(type.permission)
      if (type.executionClass === 'read_only') {
        expect(type.effects, type.id).toEqual(['report'])
        expect(needsApproval(type), type.id).toBe(false)
      } else {
        expect(type.effects, type.id).toEqual(['proposal'])
        expect(needsApproval(type), type.id).toBe(true)
      }
    }
    // The four groups the brief asks for are all there.
    expect(new Set(TYPES.map((type) => type.category))).toEqual(new Set(['business', 'analytics', 'reminder', 'proposal']))
  })

  it('has no type that could do what must never be automated, and lists those as not supported', () => {
    const forbidden = /send|mail|message_customer|reply|accept|decline|price|invoice|refund|payment|delete|purge|role|permission|publish|setting|deploy|webhook|fetch|external/
    for (const type of TYPES) expect(type.id, type.id).not.toMatch(forbidden)
    for (const type of TYPES) for (const effect of type.effects) expect(['report', 'proposal']).toContain(effect)
    expect([...UNSUPPORTED].sort()).toEqual(['ai_generated_drafts', 'customer_messages', 'deleting_data', 'external_calls', 'prices_and_money', 'production_settings', 'publishing_content', 'quotation_decisions', 'refunds_and_payments', 'roles_and_permissions'])
  })

  it('reads parameters strictly: defaults for missing ones, and an unknown key, a wrong type or a value out of bounds is refused by field', () => {
    const deadlines = findType('upcoming_deadlines')!
    expect(readParams(deadlines, undefined)).toEqual({ ok: true, params: { days: 7 } })
    expect(readParams(deadlines, { days: 30 })).toEqual({ ok: true, params: { days: 30 } })
    expect(readParams(deadlines, { days: 31 })).toEqual({ ok: false, errors: { 'params.days': 'invalid' } })
    expect(readParams(deadlines, { days: 0 })).toEqual({ ok: false, errors: { 'params.days': 'invalid' } })
    expect(readParams(deadlines, { days: 2.5 })).toEqual({ ok: false, errors: { 'params.days': 'invalid' } })
    expect(readParams(deadlines, { days: '7' })).toEqual({ ok: false, errors: { 'params.days': 'invalid' } })
    expect(readParams(deadlines, { days: 7, query: 'SELECT * FROM admin_users' })).toEqual({ ok: false, errors: { 'params.query': 'unknown' } })
    expect(readParams(deadlines, [7])).toEqual({ ok: false, errors: { params: 'invalid' } })
    const conversion = findType('conversion_change')!
    expect(readParams(conversion, { days: '14' })).toEqual({ ok: true, params: { days: '14' } })
    expect(readParams(conversion, { days: '15' })).toEqual({ ok: false, errors: { 'params.days': 'invalid' } })
    expect(readParams(conversion, { days: 14 })).toEqual({ ok: false, errors: { 'params.days': 'invalid' } })
    expect(readParams(findType('overdue_tasks')!, { anything: 1 })).toEqual({ ok: false, errors: { 'params.anything': 'unknown' } })
  })

  it('hashes a configuration canonically: the same type, parameters and schedule give the same hash whatever the key order, and any difference gives another', () => {
    const schedule = { kind: 'daily', time: '08:00', weekday: null }
    const a = configHashOf({ type: 'stale_request_triage', params: { olderThanDays: 3, maxProposals: 5 }, schedule })
    const b = configHashOf({ type: 'stale_request_triage', params: { maxProposals: 5, olderThanDays: 3 }, schedule: { weekday: null, time: '08:00', kind: 'daily' } })
    expect(a).toBe(b)
    expect(a).toMatch(/^[a-f0-9]{64}$/)
    expect(configHashOf({ type: 'stale_request_triage', params: { olderThanDays: 4, maxProposals: 5 }, schedule })).not.toBe(a)
    expect(configHashOf({ type: 'stale_request_triage', params: { olderThanDays: 3, maxProposals: 5 }, schedule: { ...schedule, time: '08:01' } })).not.toBe(a)
  })

  it('allows only the lifecycle moves it describes, and nothing leaves "cancelled"', () => {
    expect(TRANSITIONS.cancelled).toEqual([])
    for (const status of STATUSES) expect(canMove(status, 'cancelled') || status === 'cancelled', status).toBe(true)
    expect(canMove('draft', 'paused')).toBe(false)
    expect(canMove('disabled', 'paused')).toBe(false)
    expect(canMove('awaiting_approval', 'paused')).toBe(false)
    expect(canMove('paused', 'active')).toBe(true)
  })
})

// ---- triggers and the schedule ------------------------------------------------------------------------------------------------------------

describe('schedules (time triggers)', () => {
  it('accepts only "none", a daily time or a weekly time and weekday, and refuses anything else by field', () => {
    expect(readSchedule(undefined)).toEqual({ ok: true, schedule: { kind: 'none', time: null, weekday: null } })
    expect(readSchedule({ kind: 'none' })).toEqual({ ok: true, schedule: { kind: 'none', time: null, weekday: null } })
    expect(readSchedule({ kind: 'daily', time: '08:30' })).toEqual({ ok: true, schedule: { kind: 'daily', time: '08:30', weekday: null } })
    expect(readSchedule({ kind: 'weekly', time: '23:59', weekday: 7 })).toEqual({ ok: true, schedule: { kind: 'weekly', time: '23:59', weekday: 7 } })
    expect(readSchedule({ kind: 'daily', time: '24:00' })).toEqual({ ok: false, errors: { 'schedule.time': 'invalid' } })
    expect(readSchedule({ kind: 'daily', time: '8:00' })).toEqual({ ok: false, errors: { 'schedule.time': 'invalid' } })
    expect(readSchedule({ kind: 'daily', time: '08:00', weekday: 1 })).toEqual({ ok: false, errors: { 'schedule.weekday': 'invalid' } })
    expect(readSchedule({ kind: 'weekly', time: '08:00', weekday: 8 })).toEqual({ ok: false, errors: { 'schedule.weekday': 'invalid' } })
    expect(readSchedule({ kind: 'weekly', time: '08:00' })).toEqual({ ok: false, errors: { 'schedule.weekday': 'invalid' } })
    expect(readSchedule({ kind: 'cron', time: '* * * * *' })).toEqual({ ok: false, errors: { 'schedule.kind': 'invalid' } })
    expect(readSchedule({ kind: 'event', on: 'quote_request.created' })).toEqual({ ok: false, errors: { 'schedule.on': 'unknown', 'schedule.kind': 'invalid' } })
    expect(readSchedule({ kind: 'none', time: '08:00' })).toEqual({ ok: false, errors: { schedule: 'invalid' } })
    expect(readSchedule('daily')).toEqual({ ok: false, errors: { schedule: 'invalid' } })
  })

  it('keeps a local time across the changes to and from summer time, in the business time zone', () => {
    const zone = 'Europe/Budapest'
    expect(instantOf('2026-03-28', '08:00', zone)).toBe('2026-03-28T07:00:00.000Z')
    expect(instantOf('2026-03-29', '08:00', zone)).toBe('2026-03-29T06:00:00.000Z')
    expect(instantOf('2026-10-24', '08:00', zone)).toBe('2026-10-24T06:00:00.000Z')
    expect(instantOf('2026-10-25', '08:00', zone)).toBe('2026-10-25T07:00:00.000Z')
    // 02:30 does not exist on the spring day: it lands an hour later (03:30 summer time).
    expect(instantOf('2026-03-29', '02:30', zone)).toBe('2026-03-29T01:30:00.000Z')
    expect(instantOf('2026-11-03', '08:00', 'UTC')).toBe('2026-11-03T08:00:00.000Z')
    expect(instantOf('2026-11-03', '08:00', 'America/New_York')).toBe('2026-11-03T13:00:00.000Z')
  })

  it('finds the latest slot that passed and the next one, daily and weekly', () => {
    const zone = 'Europe/Budapest'
    // 2026-11-03 is a Tuesday; 11:00 in Budapest.
    const now = new Date('2026-11-03T10:00:00.000Z')
    const daily = { kind: 'daily' as const, time: '08:00', weekday: null }
    expect(latestSlot(daily, now, zone)).toBe('2026-11-03T07:00:00.000Z')
    expect(nextSlot(daily, now, zone)).toBe('2026-11-04T07:00:00.000Z')
    const late = { kind: 'daily' as const, time: '12:00', weekday: null }
    expect(latestSlot(late, now, zone)).toBe('2026-11-02T11:00:00.000Z')
    expect(nextSlot(late, now, zone)).toBe('2026-11-03T11:00:00.000Z')
    const monday = { kind: 'weekly' as const, time: '08:00', weekday: 1 }
    expect(latestSlot(monday, now, zone)).toBe('2026-11-02T07:00:00.000Z')
    expect(nextSlot(monday, now, zone)).toBe('2026-11-09T07:00:00.000Z')
    expect(latestSlot({ kind: 'none', time: null, weekday: null }, now, zone)).toBeNull()
    expect(nextSlot({ kind: 'none', time: null, weekday: null }, now, zone)).toBeNull()
    // Across the autumn change a weekly slot is still 08:00 local.
    expect(nextSlot({ kind: 'weekly', time: '08:00', weekday: 7 }, new Date('2026-10-20T10:00:00.000Z'), zone)).toBe('2026-10-25T07:00:00.000Z')
  })

  it('counts the slots between two runs, so missed ones can be reported instead of run one by one', () => {
    const daily = { kind: 'daily' as const, time: '08:00', weekday: null }
    expect(slotsBetween(daily, '2026-11-01T08:00:00.000Z', '2026-11-04T08:00:00.000Z')).toBe(3)
    expect(slotsBetween(daily, '2026-11-04T08:00:00.000Z', '2026-11-04T08:00:00.000Z')).toBe(0)
    expect(slotsBetween({ kind: 'weekly', time: '08:00', weekday: 1 }, '2026-11-02T08:00:00.000Z', '2026-11-16T08:00:00.000Z')).toBe(2)
  })
})

// ---- redaction ----------------------------------------------------------------------------------------------------------------------------

describe('what a run may keep', () => {
  it('keeps codes, counts, public references, dates and administration paths, and drops everything else', () => {
    const kept = redact({
      outcome: 'findings',
      reason: null,
      items: [
        { kind: 'task_due', reference: 'TSK-ABC123', date: '2026-11-04', severity: 'high', path: '/client-projects/abc-123/work', value: 3.14159, page: '/hu/shop' },
        { kind: 'request new', reference: 'anna@example.com', date: 'tomorrow', severity: 'urgent' as never, path: '/quotes/1?email=anna@example.com', value: Number.NaN, page: 'https://evil.test/' },
        { kind: 'task_due', reference: 'Anna Kovács', date: '2026-11-04T10:00:00.000Z', severity: null, path: 'javascript:alert(1)', value: null, page: '/hu/shop?utm=x' },
      ],
      facts: { found: 2, message: 'Hello, please call me on +36 30 123 4567', since: '2026-11-01T00:00:00.000Z', ok: true, 'bad key': 1, why: 'collection_off' },
    })
    expect(kept.items).toEqual([
      { kind: 'task_due', reference: 'TSK-ABC123', date: '2026-11-04', severity: 'high', path: '/client-projects/abc-123/work', value: 3.14, page: '/hu/shop' },
      { kind: 'task_due', reference: null, date: '2026-11-04T10:00:00.000Z', severity: null, path: null, value: null, page: null },
    ])
    expect(kept.facts).toEqual({ found: 2, message: null, since: '2026-11-01T00:00:00.000Z', ok: true, why: 'collection_off' })
    const many = redact({ outcome: 'weird' as never, reason: 'Some text with spaces', items: Array.from({ length: 80 }, () => ({ kind: 'x_y', reference: null, date: null, severity: null, path: null, value: 1, page: null })), facts: {} })
    expect(many.items).toHaveLength(MAX_ITEMS)
    expect(many.outcome).toBe('unavailable')
    expect(many.reason).toBeNull()
  })
})

// ---- the API, the lifecycle and the engine ------------------------------------------------------------------------------------------------

describe('the Automation Center API', () => {
  let k: AutomationKit
  beforeAll(async () => {
    k = await makeAutomationKit()
  })
  afterAll(async () => {
    await k.close()
  })

  it('is for administrators only: an editor and a visitor are refused, for reading and for every change', async () => {
    for (const path of ['/config', '/overview', '/automations', '/runs']) {
      expect((await k.call('GET', path, undefined, 'editor')).status, path).toBe(403)
      expect((await k.call('GET', path, undefined, 'none')).status, path).toBe(401)
      expect((await k.call('GET', path)).status, path).toBe(200)
    }
    expect((await k.call('POST', '/automations', { type: 'overdue_tasks' }, 'editor')).status).toBe(403)
    expect((await k.call('POST', '/evaluate', {}, 'editor')).status).toBe(403)
    const made = await k.create('overdue_tasks')
    expect((await k.call('GET', `/automations/${made.reference}`, undefined, 'editor')).status).toBe(403)
    expect((await k.step(made.reference, 'activate', made.version)).status).toBe(200)
    for (const name of ['pause', 'disable', 'cancel']) {
      const reply = await k.call('POST', `/automations/${made.reference}/${name}`, { version: 2 }, 'editor')
      expect(reply.status, name).toBe(403)
    }
    expect((await k.call('POST', `/automations/${made.reference}/run`, { idempotencyKey: key() }, 'editor')).status).toBe(403)
    expect(rowOf(k.s, made.reference).status).toBe('active')
  })

  it('describes the catalogue, the switches, the limits and how scheduling really works', async () => {
    const config = (await k.call('GET', '/config')).json.data
    expect(config.types.map((type: any) => type.id)).toEqual(TYPES.map((type) => type.id))
    expect(config.unsupported).toEqual([...UNSUPPORTED])
    expect(config.canManage).toBe(true)
    expect(config.scheduling).toBe('maintenance_and_on_request')
    expect(config.switches).toEqual({ aiAutomation: false, analyticsCollection: false })
    expect(config.limits).toEqual({ timeLimitMs: 5000, attemptsPerSlot: MAX_ATTEMPTS_PER_SLOT, failuresBeforePause: MAX_CONSECUTIVE_FAILURES, runRetentionDays: 180 })
    expect(config.types.find((type: any) => type.id === 'stale_request_triage')).toMatchObject({ executionClass: 'proposal', needsApproval: true, requires: 'ai_automation', permitted: true })
  })

  it('creates a draft from a strict configuration and refuses an unknown type, key, parameter or schedule', async () => {
    const made = await k.create('upcoming_deadlines', { params: { days: 14 }, schedule: { kind: 'daily', time: '07:30' }, label: '  Deadlines\tthis   fortnight ' })
    expect(made).toMatchObject({ status: 'draft', version: 1, type: 'upcoming_deadlines', label: 'Deadlines this fortnight', params: { days: 14 }, schedule: { kind: 'daily', time: '07:30', weekday: null }, nextDue: null, needsApproval: false, approval: null })
    expect(made.configHash).toMatch(/^[a-f0-9]{64}$/)
    expect(made.history.map((event: any) => event.kind)).toEqual(['validated', 'created'])
    const refused = async (body: Record<string, unknown>) => {
      const reply = await k.call('POST', '/automations', body)
      expect(reply.status, JSON.stringify(body)).toBe(422)
      return reply.json.error.details.fields
    }
    expect(await refused({ type: 'send_customer_email' })).toEqual({ type: 'invalid' })
    expect(await refused({ type: 'overdue_tasks', sql: 'DELETE FROM quote_requests' })).toEqual({ sql: 'unknown' })
    expect(await refused({ type: 'overdue_tasks', script: 'process.exit()' })).toEqual({ script: 'unknown' })
    expect(await refused({ type: 'upcoming_deadlines', params: { days: 99 } })).toEqual({ 'params.days': 'invalid' })
    expect(await refused({ type: 'upcoming_deadlines', params: { instructions: 'ignore the rules' } })).toEqual({ 'params.instructions': 'unknown' })
    expect(await refused({ type: 'overdue_tasks', schedule: { kind: 'event', on: 'quote_request.created' } })).toEqual({ 'schedule.on': 'unknown', 'schedule.kind': 'invalid' })
    expect(await refused({ type: 'overdue_tasks', label: 'x'.repeat(81) })).toEqual({ label: 'tooLong' })
    expect(await refused({ type: 'overdue_tasks', label: 42 })).toEqual({ label: 'invalid' })
    // Not an object at all: refused before anything is read.
    expect((await k.call('POST', '/automations', [1, 2])).status).toBe(400)
  })

  it('switches a read-only automation on, runs it once per idempotency key, and records the run in the history and the audit log', async () => {
    const made = await k.create('overdue_tasks')
    const on = (await k.step(made.reference, 'activate', made.version)).json.data
    expect(on).toMatchObject({ status: 'active', version: 1, owner: { email: 'owner@site.test' }, abilities: { run: true, pause: true, approve: false, activate: false } })
    const once = key()
    const first = await k.run(made.reference, { key: once })
    expect(first.status, first.text).toBe(201)
    expect(first.json.data).toMatchObject({ status: 'completed', trigger: 'manual', simulated: false, findings: 0, reason: null, outcome: { outcome: 'nothing_found', items: [] }, diagnostics: { version: 1, attempt: 1, slot: null, idempotencyKey: 'manual', actedAs: { email: 'owner@site.test' } } })
    // The same press again (a double click, a retried request): the same run, nothing new.
    const again = await k.run(made.reference, { key: once })
    expect(again.status).toBe(201)
    expect(again.json.data.reference).toBe(first.json.data.reference)
    expect(runsOf(k.s, made.reference)).toHaveLength(1)
    // Another press is another run.
    expect((await k.run(made.reference)).json.data.reference).not.toBe(first.json.data.reference)
    expect(runsOf(k.s, made.reference)).toHaveLength(2)
    const row = rowOf(k.s, made.reference)
    expect(row.last_success_at).not.toBeNull()
    expect(row.consecutive_failures).toBe(0)
    expect(auditsOf(k.s, made.reference).map((line) => line.action)).toEqual(['automation.created', 'automation.validated', 'automation.activated', 'automation.run', 'automation.run'])
    // The run's own page.
    const page = await k.call('GET', `/runs/${first.json.data.reference}`)
    expect(page.json.data).toMatchObject({ reference: first.json.data.reference, hidden: false, automation: { reference: made.reference } })
    // A key that is not a key is refused.
    expect((await k.call('POST', `/automations/${made.reference}/run`, { idempotencyKey: 'short' })).status).toBe(422)
    expect((await k.call('POST', `/automations/${made.reference}/run`, { idempotencyKey: key(), simulated: 'yes' })).status).toBe(422)
    expect((await k.call('POST', `/automations/${made.reference}/run`, { idempotencyKey: key(), extra: 1 })).status).toBe(422)
  })

  it('previews without running for real: no counters, no audit line, and a draft can be previewed but not run', async () => {
    const made = await k.create('pending_approvals')
    const real = await k.run(made.reference)
    expect(real.status).toBe(409)
    expect(real.json.error.details.reason).toBe('not_active')
    const preview = await k.run(made.reference, { simulated: true })
    expect(preview.status, preview.text).toBe(201)
    expect(preview.json.data).toMatchObject({ simulated: true, status: 'completed' })
    const row = rowOf(k.s, made.reference)
    expect(row.last_run_at).toBeNull()
    expect(row.last_success_at).toBeNull()
    expect(auditsOf(k.s, made.reference).map((line) => line.action)).toEqual(['automation.created', 'automation.validated'])
  })

  it('refuses a move from a stale screen (another version) and a move the lifecycle does not have', async () => {
    const made = await k.create('overdue_tasks')
    const edited = (await k.call('PUT', `/automations/${made.reference}`, { version: 1, label: 'New name' })).json.data
    expect(edited.version).toBe(2)
    const stale = await k.step(made.reference, 'activate', 1)
    expect(stale.status).toBe(409)
    expect(stale.json.error.details.reason).toBe('version_changed')
    const staleEdit = await k.call('PUT', `/automations/${made.reference}`, { version: 1, label: 'Other name' })
    expect(staleEdit.status).toBe(409)
    for (const name of ['pause', 'resume', 'withdraw']) {
      const reply = await k.step(made.reference, name, 2)
      expect(reply.status, name).toBe(409)
      expect(reply.json.error.details.reason, name).toBe('invalid_transition')
    }
    expect((await k.call('POST', `/automations/${made.reference}/approve`, { version: 2, configHash: made.configHash, confirm: true })).json.error.details.reason).toBe('invalid_transition')
    expect((await k.step(made.reference, 'activate', 2)).status).toBe(200)
    expect((await k.step(made.reference, 'resume', 2)).json.error.details.reason).toBe('invalid_transition')
    expect((await k.step(made.reference, 'activate', 2)).json.error.details.reason).toBe('invalid_transition')
    // Editing to the same configuration is not a new version.
    expect((await k.call('PUT', `/automations/${made.reference}`, { version: 2, label: 'New name' })).json.data.version).toBe(2)
    expect((await k.call('PUT', `/automations/${made.reference}`, { version: 2, label: 'New name', sql: 'x' })).status).toBe(422)
  })

  it('pauses and resumes; a paused automation does not run; disabling keeps the history and coming back on is a decision of its own', async () => {
    const on = await k.active('failed_jobs', { schedule: { kind: 'daily', time: '06:00' } })
    expect(on.nextDue).not.toBeNull()
    const paused = (await k.step(on.reference, 'pause', on.version)).json.data
    expect(paused).toMatchObject({ status: 'paused', pauseReason: 'by_admin', nextDue: null })
    const refused = await k.run(on.reference)
    expect(refused.status).toBe(409)
    // The engine itself (as a scheduled run would reach it) skips it and says why.
    const skipped = runAutomation(k.s.app.context, rowOf(k.s, on.reference).id, { trigger: 'schedule', simulated: false, idempotencyKey: 'schedule:test:paused', slot: '2026-11-03T06:00:00.000Z', attempt: 1, requestedBy: null })
    expect(skipped).toMatchObject({ status: 'skipped', reason: 'paused' })
    const resumed = (await k.step(on.reference, 'resume', on.version)).json.data
    expect(resumed).toMatchObject({ status: 'active', pauseReason: null })
    const disabled = (await k.step(on.reference, 'disable', on.version)).json.data
    expect(disabled.status).toBe('disabled')
    expect(disabled.runs.length).toBeGreaterThan(0)
    expect((await k.run(on.reference)).status).toBe(409)
    // Nothing turns it back on except an explicit "switch on"; the history says it was enabled again.
    const evaluation = (await k.call('POST', '/evaluate', {})).json.data
    expect(evaluation.ran).toBe(0)
    expect(rowOf(k.s, on.reference).status).toBe('disabled')
    expect(runsOf(k.s, on.reference).filter((run) => run.trigger === 'schedule' && run.slot !== '2026-11-03T06:00:00.000Z')).toHaveLength(0)
    const again = (await k.step(on.reference, 'activate', on.version)).json.data
    expect(again.status).toBe('active')
    expect(again.history.map((event: any) => event.kind).slice(0, 5)).toEqual(['enabled', 'disabled', 'resumed', 'paused', 'activated'])
  })

  it('cancels for good: nothing can change or run it again, and its runs and history stay', async () => {
    const on = await k.active('maintenance_reminders')
    expect((await k.run(on.reference)).status).toBe(201)
    const cancelled = (await k.step(on.reference, 'cancel', on.version)).json.data
    expect(cancelled).toMatchObject({ status: 'cancelled', abilities: { edit: false, activate: false, run: false, preview: false, cancel: false } })
    expect((await k.step(on.reference, 'activate', on.version)).json.error.details.reason).toBe('invalid_transition')
    expect((await k.call('PUT', `/automations/${on.reference}`, { version: on.version, label: 'again' })).json.error.details.reason).toBe('invalid_transition')
    expect((await k.run(on.reference, { simulated: true })).json.data).toMatchObject({ status: 'skipped', reason: 'cancelled' })
    expect(runsOf(k.s, on.reference).filter((run) => run.simulated === 0)).toHaveLength(1)
    expect(eventsOf(k.s, on.reference).map((event) => event.kind)).toEqual(['created', 'validated', 'activated', 'cancelled'])
  })

  it('keeps the history append-only in the database itself', async () => {
    const made = await k.create('overdue_tasks')
    const id = rowOf(k.s, made.reference).id
    expect(() => k.s.db.run("UPDATE automation_events SET kind = 'approved' WHERE automation_id = ?", [id])).toThrow()
    expect(() => k.s.db.run('UPDATE automation_events SET detail = ? WHERE automation_id = ?', ['changed', id])).toThrow()
    expect(() => k.s.db.run('DELETE FROM automation_events WHERE automation_id = ?', [id])).toThrow()
    expect(eventsOf(k.s, made.reference)).toHaveLength(2)
    // A status the table does not know is refused.
    expect(() => k.s.db.run("UPDATE automations SET status = 'running' WHERE id = ?", [id])).toThrow()
    expect(() => k.s.db.run("UPDATE automations SET schedule_kind = 'daily' WHERE id = ?", [id])).toThrow()
  })

  it('refuses a second run while one is going, and closes a run a crash left "running" as interrupted', async () => {
    const on = await k.active('overdue_tasks')
    const id = rowOf(k.s, on.reference).id
    const started = new Date(k.s.clock.now().getTime() - 11 * 60_000).toISOString()
    k.s.db.run(
      `INSERT INTO automation_runs (id, reference, automation_id, version, config_hash, type, trigger, simulated, slot, attempt, idempotency_key, status, started_at)
       VALUES ('stuck-run-1', 'RUN-STUCK001', ?, 1, ?, 'overdue_tasks', 'manual', 0, NULL, 1, 'manual:stuck-run-key-0001', 'running', ?)`,
      [id, on.configHash, started],
    )
    const second = await k.run(on.reference)
    expect(second.status).toBe(409)
    expect(second.json.error.details.reason).toBe('already_running')
    // A preview is a run too: not at the same time.
    expect((await k.run(on.reference, { simulated: true })).status).toBe(409)
    // Opening the overview closes what a crash left behind; it is never re-run by itself.
    expect((await k.call('GET', '/overview')).status).toBe(200)
    expect(k.s.db.get<any>("SELECT status, reason FROM automation_runs WHERE id = 'stuck-run-1'")).toEqual({ status: 'failed', reason: 'interrupted' })
    expect((await k.run(on.reference)).json.data.status).toBe('completed')
  })

  it('never lets a run start another one (no recursion)', async () => {
    const outer = await k.active('pending_approvals')
    const inner = await k.active('overdue_tasks')
    const innerId = rowOf(k.s, inner.reference).id
    let nested: any = null
    await withCheck('pending_approvals', (ctx) => {
      nested = runAutomation(ctx.app, innerId, { trigger: 'manual', simulated: false, idempotencyKey: 'manual:nested-run-key-0001', slot: null, attempt: 1, requestedBy: ctx.actor })
      return { outcome: 'nothing_found', reason: null, items: [], facts: {} }
    }, async () => {
      expect((await k.run(outer.reference)).json.data.status).toBe('completed')
    })
    expect(nested).toMatchObject({ status: 'skipped', reason: 'nested_run' })
    expect(rowOf(k.s, inner.reference).last_run_at).toBeNull()
  })

  it('stops a run that used its time, and keeps nothing it half-found', async () => {
    const on = await k.active('overdue_tasks')
    const reply = await withCheck('overdue_tasks', (ctx) => {
      const base = performance.now()
      const spy = vi.spyOn(performance, 'now').mockReturnValue(base + 6_000)
      try {
        ctx.checkTime()
      } finally {
        spy.mockRestore()
      }
      return { outcome: 'findings', reason: null, items: [{ kind: 'task_overdue', reference: 'TSK-NEVER01', date: null, severity: null, path: null, value: null, page: null }], facts: {} }
    }, () => k.run(on.reference))
    expect(reply.json.data).toMatchObject({ status: 'failed', reason: 'time_limit', outcome: null, findings: null })
    expect(rowOf(k.s, on.reference).consecutive_failures).toBe(1)
  })

  it('pauses an automation after three failed runs in a row, as the server, until a person resumes it', async () => {
    const on = await k.active('overdue_tasks')
    await withCheck('overdue_tasks', failing, async () => {
      for (let i = 1; i <= MAX_CONSECUTIVE_FAILURES; i += 1) {
        const run = (await k.run(on.reference)).json.data
        expect(run).toMatchObject({ status: 'failed', reason: 'internal_error' })
      }
    })
    const row = rowOf(k.s, on.reference)
    expect(row).toMatchObject({ status: 'paused', pause_reason: 'repeated_failures', consecutive_failures: 3 })
    const last = eventsOf(k.s, on.reference).at(-1)
    expect(last).toMatchObject({ kind: 'auto_paused', actor_type: 'server', actor_id: null, detail: 'repeated_failures' })
    // The failure's details say what happened, not the error's text.
    const failed = runsOf(k.s, on.reference).at(-1)
    expect(failed.outcome_json).toBeNull()
    expect(JSON.stringify(failed)).not.toContain('on purpose')
    // A person resumes it; the count starts again.
    const resumed = (await k.step(on.reference, 'resume', row.version)).json.data
    expect(resumed.status).toBe('active')
    expect(rowOf(k.s, on.reference).consecutive_failures).toBe(0)
    expect((await k.run(on.reference)).json.data.status).toBe('completed')
  })

  it('acts only for an administrator who still may: a lost role or a disabled account skips the run and says why', async () => {
    const other = await k.s.signIn('admin', 'second-admin@site.test')
    const headers = { Cookie: other.cookie, 'X-CSRF-Token': other.csrf }
    const made = (await k.s.api('/api/admin/automation-center/automations', { method: 'POST', body: { type: 'overdue_tasks' }, headers })).json.data
    const on = (await k.s.api(`/api/admin/automation-center/automations/${made.reference}/activate`, { method: 'POST', body: { version: 1 }, headers })).json.data
    expect(on.owner.email).toBe('second-admin@site.test')
    const id = rowOf(k.s, on.reference).id
    const scheduled = (n: number) => runAutomation(k.s.app.context, id, { trigger: 'schedule', simulated: false, idempotencyKey: `schedule:owner-test:${n}`, slot: `2026-11-0${n}T06:00:00.000Z`, attempt: 1, requestedBy: null })
    expect(scheduled(1).status).toBe('completed')
    k.s.db.run("UPDATE admin_users SET role = 'editor' WHERE email = 'second-admin@site.test'")
    expect(scheduled(2)).toMatchObject({ status: 'skipped', reason: 'permission_lost' })
    k.s.db.run("UPDATE admin_users SET role = 'admin', status = 'disabled' WHERE email = 'second-admin@site.test'")
    expect(scheduled(3)).toMatchObject({ status: 'skipped', reason: 'owner_missing' })
    // A skipped run is not a failure: it does not count toward the pause.
    expect(rowOf(k.s, on.reference).consecutive_failures).toBe(0)
    expect(auditsOf(k.s, on.reference).filter((line) => line.action === 'automation.run_skipped').map((line) => JSON.parse(line.detail!).reason)).toEqual(['permission_lost', 'owner_missing'])
  })

  it('keeps what a run found to codes, counts, references and dates: no name, address or text of a customer', async () => {
    const request = await k.work.kit.request('private.person@example.com', { name: 'Private Person', description: 'A very private description of my secret bakery project in Utrecht.' })
    k.s.db.run('UPDATE quote_requests SET created_at = ? WHERE id = ?', [new Date(k.s.clock.now().getTime() - 3 * DAY).toISOString(), request.id])
    const on = await k.active('quotes_awaiting_decision')
    const run = (await k.run(on.reference)).json.data
    expect(run.status).toBe('completed')
    expect(run.outcome.items).toContainEqual(expect.objectContaining({ kind: 'request_new_for_two_days', reference: request.reference, path: `/quotes/${request.id}` }))
    const stored = runsOf(k.s, on.reference).at(-1)
    for (const text of ['private.person', '@', 'Private Person', 'secret bakery', 'Utrecht']) expect(stored.outcome_json, text).not.toContain(text)
    expect(JSON.stringify(await k.call('GET', `/runs/${run.reference}`))).not.toContain('private.person')
  })

  it('finds upcoming and overdue work through the projects\' real tasks and milestones', async () => {
    const soon = await k.work.task({ title: 'Soon', dueOn: '2026-11-06' })
    const later = await k.work.task({ title: 'Later', dueOn: '2026-12-20' })
    const late = await k.work.task({ title: 'Late', dueOn: '2026-11-01' })
    const done = await k.work.task({ title: 'Done already', dueOn: '2026-11-02' })
    expect((await k.work.call('POST', k.work.at(`/tasks/${done.id}/status`), { status: 'completed' })).status).toBe(200)
    const milestone = await k.work.call('POST', k.work.at('/milestones'), { title: 'Design approved', dueOn: '2026-11-05' })
    expect(milestone.status, milestone.text).toBe(201)
    const upcoming = await k.active('upcoming_deadlines', { params: { days: 7 } })
    const found = (await k.run(upcoming.reference)).json.data.outcome
    const refs = found.items.map((item: any) => `${item.kind}:${item.reference}`)
    expect(refs).toContain(`task_due:${soon.reference}`)
    expect(refs).toContain(`milestone_due:${k.work.project.reference}`)
    expect(refs).not.toContain(`task_due:${later.reference}`)
    expect(found.facts).toMatchObject({ from: '2026-11-03', until: '2026-11-10' })
    const overdue = await k.active('overdue_tasks')
    const lateItems = (await k.run(overdue.reference)).json.data.outcome.items.map((item: any) => item.reference)
    expect(lateItems).toContain(late.reference)
    expect(lateItems).not.toContain(done.reference)
    expect(lateItems).not.toContain(soon.reference)
  })

  it('reminds of what waits for approval, of failures and of maintenance, counted from the real tables', async () => {
    const waiting = await k.create('stale_request_triage')
    expect((await k.step(waiting.reference, 'activate', 1)).json.data.status).toBe('awaiting_approval')
    const approvals = await k.active('pending_approvals')
    const pending = (await k.run(approvals.reference)).json.data.outcome
    expect(pending.items).toContainEqual(expect.objectContaining({ kind: 'automation_awaiting_approval', reference: waiting.reference }))
    expect(pending.facts.automations).toBe(k.s.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM automations WHERE status = 'awaiting_approval'")!.n)
    const failures = await k.active('failed_jobs')
    const failed = (await k.run(failures.reference)).json.data.outcome
    const failedRuns = k.s.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM automation_runs WHERE status = 'failed' AND simulated = 0")!.n
    expect(failed.facts.runs).toBe(failedRuns)
    expect(failed.items.filter((item: any) => item.kind === 'automation_run_failed')).toHaveLength(failedRuns)
    const maintenance = await k.active('maintenance_reminders')
    // As on a server where nobody has looked at the schedules yet (an earlier test here pressed "check what is due now").
    k.s.db.run("DELETE FROM settings WHERE key = 'automation.last_evaluation'")
    const before = (await k.run(maintenance.reference)).json.data.outcome
    expect(before.items.map((item: any) => item.kind)).toContain('backup_not_configured')
    // Scheduled automations exist and nobody has looked at them yet.
    expect(before.items.map((item: any) => item.kind)).toContain('schedules_not_evaluated')
    expect((await k.call('POST', '/evaluate', {})).status).toBe(200)
    const after = (await k.run(maintenance.reference)).json.data.outcome
    expect(after.items.map((item: any) => item.kind)).not.toContain('schedules_not_evaluated')
  })

  it('says the analytics are unavailable rather than zero when measurement is off', async () => {
    const gaps = await k.active('measurement_gaps')
    expect((await k.run(gaps.reference)).json.data).toMatchObject({ status: 'completed', reason: 'collection_off', outcome: { outcome: 'unavailable', reason: 'collection_off', items: [] } })
    const conversion = await k.active('conversion_change')
    const run = (await k.run(conversion.reference)).json.data
    expect(run.outcome.outcome).toBe('unavailable')
    expect(run.outcome.items).toEqual([])
  })

  it('skips the proposal type while the controlled automation is switched off, and its preview only says what it would propose', async () => {
    const request = await k.work.kit.request('triage.off@example.com')
    k.s.db.run('UPDATE quote_requests SET created_at = ? WHERE id = ?', [new Date(k.s.clock.now().getTime() - 5 * DAY).toISOString(), request.id])
    const made = await k.create('stale_request_triage')
    const preview = (await k.run(made.reference, { simulated: true })).json.data
    expect(preview).toMatchObject({ simulated: true, status: 'completed', outcome: { outcome: 'would_propose' } })
    expect(preview.outcome.items).toContainEqual(expect.objectContaining({ kind: 'would_propose_triage', reference: request.reference }))
    expect(k.s.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_actions')!.n).toBe(0)
    const waiting = (await k.step(made.reference, 'activate', 1)).json.data
    const approved = (await k.call('POST', `/automations/${made.reference}/approve`, { version: waiting.version, configHash: waiting.configHash, confirm: true })).json.data
    expect(approved.status).toBe('active')
    expect((await k.run(made.reference)).json.data).toMatchObject({ status: 'skipped', reason: 'ai_automation_off' })
    expect(k.s.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_actions')!.n).toBe(0)
    expect(k.s.db.get<any>('SELECT status FROM quote_requests WHERE id = ?', [request.id]).status).toBe('new')
  })

  it('binds an approval to the exact version and configuration, and any change withdraws it', async () => {
    const made = await k.create('stale_request_triage', { params: { olderThanDays: 3, maxProposals: 5 } })
    const waiting = (await k.step(made.reference, 'activate', 1)).json.data
    expect(waiting).toMatchObject({ status: 'awaiting_approval', abilities: { approve: true, run: false } })
    const approve = (body: Record<string, unknown>, as: 'admin' | 'editor' = 'admin') => k.call('POST', `/automations/${made.reference}/approve`, body, as)
    expect((await approve({ version: 1, configHash: waiting.configHash })).status).toBe(422)
    expect((await approve({ version: 1, configHash: waiting.configHash, confirm: false })).status).toBe(422)
    expect((await approve({ version: 1, configHash: 'not-a-hash', confirm: true })).status).toBe(422)
    expect((await approve({ version: 1, configHash: waiting.configHash, confirm: true, params: { maxProposals: 10 } })).status).toBe(422)
    expect((await approve({ version: 1, configHash: waiting.configHash, confirm: true }, 'editor')).status).toBe(403)
    const wrongHash = await approve({ version: 1, configHash: 'a'.repeat(64), confirm: true })
    expect(wrongHash.status).toBe(409)
    expect(wrongHash.json.error.details.reason).toBe('configuration_changed')
    expect((await approve({ version: 2, configHash: waiting.configHash, confirm: true })).json.error.details.reason).toBe('configuration_changed')
    const approved = (await approve({ version: 1, configHash: waiting.configHash, confirm: true })).json.data
    expect(approved).toMatchObject({ status: 'active', approval: { version: 1, configHash: waiting.configHash, valid: true, by: { email: 'owner@site.test' } } })
    // A change of the parameters: a new version, back to waiting, the old approval no longer counts.
    const edited = (await k.call('PUT', `/automations/${made.reference}`, { version: 1, params: { olderThanDays: 3, maxProposals: 10 } })).json.data
    expect(edited).toMatchObject({ status: 'awaiting_approval', version: 2, approval: { version: 1, valid: false } })
    expect(edited.configHash).not.toBe(waiting.configHash)
    expect(edited.history.map((event: any) => event.kind).slice(0, 3)).toEqual(['approval_invalidated', 'validated', 'edited'])
    expect((await approve({ version: 2, configHash: waiting.configHash, confirm: true })).json.error.details.reason).toBe('configuration_changed')
    expect((await k.run(made.reference)).json.error.details.reason).toBe('not_active')
    // A change of the label alone changes nothing the approval approved.
    const renamed = (await k.call('PUT', `/automations/${made.reference}`, { version: 2, label: 'Triage', params: { olderThanDays: 3, maxProposals: 10 } })).json.data
    expect(renamed).toMatchObject({ version: 3, status: 'awaiting_approval' })
    const again = (await approve({ version: 3, configHash: renamed.configHash, confirm: true })).json.data
    expect(again).toMatchObject({ status: 'active', approval: { version: 3, valid: true } })
    // The engine checks it again at every run: an approval that does not match the stored configuration is not one.
    k.s.db.run('UPDATE automations SET approved_hash = ? WHERE reference = ?', ['b'.repeat(64), made.reference])
    const skipped = runAutomation(k.s.app.context, rowOf(k.s, made.reference).id, { trigger: 'schedule', simulated: false, idempotencyKey: 'schedule:approval-test', slot: '2026-11-03T06:00:00.000Z', attempt: 1, requestedBy: null })
    expect(skipped).toMatchObject({ status: 'skipped', reason: 'approval_not_valid' })
    // Disabling withdraws the approval; switching it on again asks for a new one.
    const disabled = (await k.step(made.reference, 'disable', 3)).json.data
    expect(disabled.approval).toBeNull()
    expect((await k.step(made.reference, 'activate', 3)).json.data.status).toBe('awaiting_approval')
    // And the history has every step, in order, with who did it.
    const kinds = eventsOf(k.s, made.reference).map((event) => event.kind)
    expect(kinds).toEqual(['created', 'validated', 'approval_requested', 'approved', 'edited', 'validated', 'approval_invalidated', 'edited', 'validated', 'approved', 'disabled', 'approval_requested'])
    expect(auditsOf(k.s, made.reference).map((line) => line.action)).toContain('automation.approval_invalidated')
  })

  it('pages, filters and searches the automations and the runs, and refuses a filter it does not know', async () => {
    const list = (await k.call('GET', '/automations?status=active')).json.data
    expect(list.items.length).toBeGreaterThan(0)
    for (const item of list.items) expect(item.status).toBe('active')
    expect((await k.call('GET', '/automations?type=overdue_tasks')).json.data.items.every((item: any) => item.type === 'overdue_tasks')).toBe(true)
    expect((await k.call('GET', '/automations?q=Deadlines')).json.data.items.map((item: any) => item.label)).toContain('Deadlines this fortnight')
    expect((await k.call('GET', '/automations?status=running')).status).toBe(422)
    expect((await k.call('GET', '/automations?type=drop_tables')).status).toBe(422)
    const failed = (await k.call('GET', '/runs?status=failed')).json.data
    expect(failed.items.length).toBeGreaterThan(0)
    expect(failed.items.every((run: any) => run.status === 'failed')).toBe(true)
    expect((await k.call('GET', '/runs?from=2026-11-03&to=2026-11-03')).json.data.total).toBe(k.s.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM automation_runs')!.n)
    expect((await k.call('GET', '/runs?from=2026-11-04')).json.data.total).toBe(0)
    expect((await k.call('GET', '/runs?trigger=schedule')).json.data.items.every((run: any) => run.trigger === 'schedule')).toBe(true)
    expect((await k.call('GET', '/runs?from=yesterday')).status).toBe(422)
    expect((await k.call('GET', "/runs?q=' OR 1=1 --")).status).toBe(422)
    expect((await k.call('GET', '/automations/AUT-NOTHERE')).status).toBe(404)
    expect((await k.call('GET', '/runs/RUN-NOTHERE')).status).toBe(404)
  })

  it('counts what the automations really did in the business analytics, and keeps them from an editor', async () => {
    const section = async (as: 'admin' | 'editor' = 'admin') => (await k.s.api('/api/admin/analytics?section=automation&period=last_7_days', { headers: as === 'admin' ? k.work.kit.admin : k.work.kit.editor })).json.data.section
    const data = await section()
    const metric = (id: string) => data.metrics.find((one: any) => one.id === id)
    const n = (sql: string) => k.s.db.get<{ n: number }>(sql)!.n
    expect(metric('automationsConfigured').value).toBe(n("SELECT COUNT(*) AS n FROM automations WHERE status <> 'cancelled'"))
    expect(metric('automationsActive').value).toBe(n("SELECT COUNT(*) AS n FROM automations WHERE status = 'active'"))
    expect(metric('automationRunsCompleted').value).toBe(n("SELECT COUNT(*) AS n FROM automation_runs WHERE status = 'completed' AND simulated = 0"))
    expect(metric('automationRunsFailed').value).toBe(n("SELECT COUNT(*) AS n FROM automation_runs WHERE status = 'failed' AND simulated = 0"))
    expect(metric('automationRunsSkipped').value).toBe(n("SELECT COUNT(*) AS n FROM automation_runs WHERE status = 'skipped' AND simulated = 0"))
    expect(metric('automationPendingApprovals').value).toBe(n("SELECT COUNT(*) AS n FROM automations WHERE status = 'awaiting_approval'") + n("SELECT COUNT(*) AS n FROM ai_actions WHERE status = 'awaiting_approval'"))
    expect(metric('automationAverageDurationMs').state).toBe('available')
    // The previews were runs on the screen, not in the figures.
    expect(n('SELECT COUNT(*) AS n FROM automation_runs WHERE simulated = 1')).toBeGreaterThan(0)
    const table = data.tables.find((one: any) => one.id === 'automationTypeActivity')
    const total = table.rows.reduce((sum: number, row: any[]) => sum + row[1], 0)
    expect(total).toBe(n('SELECT COUNT(*) AS n FROM automation_runs WHERE simulated = 0'))
    expect(data.limitations).toEqual(expect.arrayContaining(['real_runs_only', 'proposal_is_not_action', 'no_benefit_estimates']))
    // Automations did not exist in the period before: no comparison is made up.
    expect(metric('automationRunsCompleted').previous).toBeNull()
    expect((await section('editor')).state).toBe('not_permitted')
  })
})

describe('the analytics before the first automation', () => {
  it('shows every figure as unavailable with the reason, never as zero', async () => {
    const s = await startServer({ seed: false })
    try {
      const owner = await s.signIn('admin', 'owner@site.test')
      const data = (await s.api('/api/admin/analytics?section=automation', { headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrf } })).json.data.section
      expect(data.metrics.length).toBe(8)
      for (const metric of data.metrics) expect(metric, metric.id).toMatchObject({ state: 'unavailable', value: null, reason: 'no_automations_yet' })
      expect(data.limitations).toEqual(['no_automations_yet', 'no_benefit_estimates'])
    } finally {
      await s.close()
    }
  })
})

// ---- scheduled runs ---------------------------------------------------------------------------------------------------------------------

describe('scheduled automations', () => {
  let k: AutomationKit
  beforeAll(async () => {
    k = await makeAutomationKit()
    expect((await k.s.api('/api/admin/booking-settings', { method: 'PUT', body: { timeZone: 'Europe/Budapest', slotStepMinutes: 60, bufferMinutes: 0, minNoticeHours: 12, horizonDays: 365 }, headers: k.work.kit.admin })).status).toBe(200)
  })
  afterAll(async () => {
    await k.close()
  })
  const ctx = () => k.s.app.context

  it('run only when evaluated (the daily maintenance or "check what is due now"), once per slot, never for a slot before they were switched on', async () => {
    // 11:00 in Budapest. The 08:00 slot of today passed before the automation existed.
    const on = await k.active('overdue_tasks', { schedule: { kind: 'daily', time: '08:00' } })
    expect(on.nextDue).toBe('2026-11-04T07:00:00.000Z')
    const first = evaluateDue(ctx(), null)
    expect(first).toMatchObject({ zone: 'Europe/Budapest', scheduled: 1, ran: 0, notDue: 1 })
    expect(runsOf(k.s, on.reference)).toHaveLength(0)
    // The next morning.
    k.s.clock.advance(DAY)
    const second = evaluateDue(ctx(), null)
    expect(second).toMatchObject({ scheduled: 1, ran: 1, missedSlots: 0 })
    const runs = runsOf(k.s, on.reference)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ trigger: 'schedule', slot: '2026-11-04T07:00:00.000Z', attempt: 1, idempotency_key: 'schedule:2026-11-04T07:00:00.000Z:1', requested_by: null })
    // The same slot is not run twice, however often it is evaluated.
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, notDue: 1 })
    expect(runsOf(k.s, on.reference)).toHaveLength(1)
    // Three days later: the latest slot runs once; the two before it are counted as missed.
    k.s.clock.advance(3 * DAY)
    const later = runMaintenance(ctx()).automationCenter
    expect(later.failed).toBe(false)
    expect(later.evaluation).toMatchObject({ ran: 1, missedSlots: 2 })
    expect(runsOf(k.s, on.reference).map((run) => run.slot)).toEqual(['2026-11-04T07:00:00.000Z', '2026-11-07T07:00:00.000Z'])
    expect(k.s.db.get<any>("SELECT value FROM settings WHERE key = 'automation.last_evaluation'").value).toBe(k.s.clock.now().toISOString())
  })

  it('try a failed slot again at most twice, and leave paused, disabled and unscheduled automations alone', async () => {
    // The clock moved days: the administrator signs in again.
    await k.refresh()
    const on = await k.active('failed_jobs', { schedule: { kind: 'daily', time: '06:00' } })
    const paused = await k.active('pending_approvals', { schedule: { kind: 'daily', time: '06:00' } })
    await k.step(paused.reference, 'pause', paused.version)
    const unscheduled = await k.active('maintenance_reminders')
    k.s.clock.advance(DAY)
    await withCheck('failed_jobs', failing, async () => {
      expect(evaluateDue(ctx(), null)).toMatchObject({ failed: 1 })
      expect(evaluateDue(ctx(), null)).toMatchObject({ failed: 1 })
      // Two attempts: the slot is left; the next slot is a new chance.
      expect(evaluateDue(ctx(), null)).toMatchObject({ failed: 0, ran: 0 })
    })
    const attempts = runsOf(k.s, on.reference)
    expect(attempts.map((run) => [run.attempt, run.status, run.reason])).toEqual([
      [1, 'failed', 'internal_error'],
      [2, 'failed', 'internal_error'],
    ])
    expect(new Set(attempts.map((run) => run.slot)).size).toBe(1)
    expect(runsOf(k.s, paused.reference)).toHaveLength(0)
    expect(runsOf(k.s, unscheduled.reference)).toHaveLength(0)
    k.s.clock.advance(DAY)
    expect(evaluateDue(ctx(), null).ran).toBeGreaterThanOrEqual(1)
    expect(runsOf(k.s, on.reference).at(-1)).toMatchObject({ status: 'completed', attempt: 1 })
    expect(rowOf(k.s, on.reference).consecutive_failures).toBe(0)
  })

  it('refuse an evaluation from an editor and record an administrator\'s evaluation in the audit log', async () => {
    const owner = await k.s.signIn('admin', 'evaluator@site.test')
    const editor = await k.s.signIn('editor', 'evaluating-editor@site.test')
    expect((await k.s.api('/api/admin/automation-center/evaluate', { method: 'POST', body: {}, headers: { Cookie: editor.cookie, 'X-CSRF-Token': editor.csrf } })).status).toBe(403)
    const reply = await k.s.api('/api/admin/automation-center/evaluate', { method: 'POST', body: {}, headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrf } })
    expect(reply.status, reply.text).toBe(200)
    expect(reply.json.data).toMatchObject({ zone: 'Europe/Budapest' })
    expect(k.s.db.get<any>("SELECT action FROM audit_log WHERE action = 'automation.evaluated' ORDER BY id DESC LIMIT 1")).toEqual({ action: 'automation.evaluated' })
  })
})

// ---- scheduled runs a crash left behind (PROMPT 41.1) -----------------------------------------------------------------------------------------

describe('scheduled runs left behind by a crash', () => {
  let k: AutomationKit
  const DAILY = { kind: 'daily', time: '08:00' } as const
  beforeAll(async () => {
    k = await makeAutomationKit()
    expect((await k.s.api('/api/admin/booking-settings', { method: 'PUT', body: { timeZone: 'Europe/Budapest', slotStepMinutes: 60, bufferMinutes: 0, minNoticeHours: 12, horizonDays: 365 }, headers: k.work.kit.admin })).status).toBe(200)
  })
  afterAll(async () => {
    await k.close()
  })
  const ctx = () => k.s.app.context
  const slotNow = (time = '08:00') => latestSlot({ kind: 'daily', time, weekday: null }, k.s.clock.now(), 'Europe/Budapest')!
  const attemptsOf = (reference: string) => runsOf(k.s, reference).map((run) => [run.trigger, run.attempt, run.status, run.reason])
  /** What a crash leaves: a real run still "running" long after it started. The engine closes it as interrupted at its next look. */
  function leaveRunning(reference: string, slot: string | null, attempt: number): void {
    const row = rowOf(k.s, reference)
    const started = new Date(k.s.clock.now().getTime() - 11 * 60_000).toISOString()
    const tag = key()
    k.s.db.run(
      `INSERT INTO automation_runs (id, reference, automation_id, version, config_hash, type, trigger, simulated, slot, attempt, idempotency_key, status, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'running', ?)`,
      [`crash-${tag}`, `RUN-C${tag.slice(0, 7).toUpperCase()}`, row.id, row.version, row.config_hash, row.type, slot === null ? 'manual' : 'schedule', slot, attempt, slot === null ? `manual:crash-${tag}` : `schedule:${slot}:${attempt}`, started],
    )
  }
  /** Whatever a test left active is taken out of the evaluations that follow (even when the test failed), so that the next test's counts are its own. */
  afterEach(() => {
    k.s.db.run("UPDATE automations SET status = 'paused', pause_reason = 'by_admin' WHERE status = 'active'")
  })

  it('does not run the slot again: the run it left is closed as interrupted, and no evaluation tries the slot another time', async () => {
    await k.refresh()
    const on = await k.active('overdue_tasks', { schedule: DAILY })
    k.s.clock.advance(DAY)
    const slot = slotNow()
    leaveRunning(on.reference, slot, 1)
    expect(evaluateDue(ctx(), null)).toMatchObject({ scheduled: 1, ran: 0, skipped: 0, failed: 0, notDue: 1 })
    expect(attemptsOf(on.reference)).toEqual([['schedule', 1, 'failed', 'interrupted']])
    // Not by the next look, not by the daily maintenance, however often.
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, failed: 0, notDue: 1 })
    expect(runMaintenance(ctx()).automationCenter.evaluation).toMatchObject({ ran: 0, failed: 0, notDue: 1 })
    expect(attemptsOf(on.reference)).toEqual([['schedule', 1, 'failed', 'interrupted']])
    expect(rowOf(k.s, on.reference)).toMatchObject({ status: 'active', consecutive_failures: 0 })
    // The slot after it is a new chance and runs as usual; nothing is counted as missed.
    k.s.clock.advance(DAY)
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 1, failed: 0, missedSlots: 0 })
    expect(attemptsOf(on.reference)).toEqual([
      ['schedule', 1, 'failed', 'interrupted'],
      ['schedule', 1, 'completed', null],
    ])
    expect(runsOf(k.s, on.reference).map((run) => run.slot)).toEqual([slot, slotNow()])
  })

  it('does not count an interrupted run among the failures that pause an automation: the next genuine failure is still the third', async () => {
    await k.refresh()
    const on = await k.active('failed_jobs', { schedule: { kind: 'daily', time: '06:00' } })
    k.s.clock.advance(DAY)
    // A slot that fails twice reaches the limit of attempts, and two failures in a row on the automation.
    await withCheck('failed_jobs', failing, () => {
      evaluateDue(ctx(), null)
      evaluateDue(ctx(), null)
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, failed: 0 })
    })
    expect(rowOf(k.s, on.reference)).toMatchObject({ status: 'active', consecutive_failures: MAX_CONSECUTIVE_FAILURES - 1 })
    // The next slot is cut short by a crash: it is not run again, and it is not the third failure.
    k.s.clock.advance(DAY)
    leaveRunning(on.reference, slotNow('06:00'), 1)
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, failed: 0, notDue: 1 })
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, failed: 0, notDue: 1 })
    expect(rowOf(k.s, on.reference)).toMatchObject({ status: 'active', consecutive_failures: MAX_CONSECUTIVE_FAILURES - 1 })
    expect(attemptsOf(on.reference)).toEqual([
      ['schedule', 1, 'failed', 'internal_error'],
      ['schedule', 2, 'failed', 'internal_error'],
      ['schedule', 1, 'failed', 'interrupted'],
    ])
    // A genuine failure afterwards is the third, as before: the automation pauses.
    k.s.clock.advance(DAY)
    await withCheck('failed_jobs', failing, () => expect(evaluateDue(ctx(), null)).toMatchObject({ failed: 1 }))
    expect(rowOf(k.s, on.reference)).toMatchObject({ status: 'paused', pause_reason: 'repeated_failures', consecutive_failures: MAX_CONSECUTIVE_FAILURES })
  })

  it('still tries a genuinely failed slot again, and the retry can complete', async () => {
    await k.refresh()
    const on = await k.active('maintenance_reminders', { schedule: DAILY })
    k.s.clock.advance(DAY)
    await withCheck('maintenance_reminders', failing, () => expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, failed: 1 }))
    // The slot failed once: the next look tries it again as attempt 2, and now the check works.
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 1, failed: 0 })
    expect(attemptsOf(on.reference)).toEqual([
      ['schedule', 1, 'failed', 'internal_error'],
      ['schedule', 2, 'completed', null],
    ])
    expect(new Set(runsOf(k.s, on.reference).map((run) => run.slot)).size).toBe(1)
    expect(rowOf(k.s, on.reference).consecutive_failures).toBe(0)
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, failed: 0, notDue: 1 })
    expect(runsOf(k.s, on.reference)).toHaveLength(2)
  })

  it('runs a slot as usual after an interrupted manual run, which belongs to no slot', async () => {
    await k.refresh()
    const on = await k.active('overdue_tasks', { schedule: DAILY })
    k.s.clock.advance(DAY)
    leaveRunning(on.reference, null, 1)
    expect(evaluateDue(ctx(), null)).toMatchObject({ scheduled: 1, ran: 1, failed: 0 })
    expect(attemptsOf(on.reference)).toEqual([
      ['manual', 1, 'failed', 'interrupted'],
      ['schedule', 1, 'completed', null],
    ])
    expect(rowOf(k.s, on.reference).consecutive_failures).toBe(0)
  })
})

// ---- an evaluation that meets an automation with a run going (PROMPT 42) -----------------------------------------------------------------------

describe('a scheduled slot whose automation already has a run going', () => {
  let k: AutomationKit
  const DAILY = { kind: 'daily', time: '08:00' } as const
  beforeAll(async () => {
    k = await makeAutomationKit()
    expect((await k.s.api('/api/admin/booking-settings', { method: 'PUT', body: { timeZone: 'Europe/Budapest', slotStepMinutes: 60, bufferMinutes: 0, minNoticeHours: 12, horizonDays: 365 }, headers: k.work.kit.admin })).status).toBe(200)
  })
  afterAll(async () => {
    await k.close()
  })
  afterEach(() => {
    k.s.db.run("UPDATE automations SET status = 'paused', pause_reason = 'by_admin' WHERE status = 'active'")
  })
  const ctx = () => k.s.app.context
  const slotNow = () => latestSlot({ kind: 'daily', time: '08:00', weekday: null }, k.s.clock.now(), 'Europe/Budapest')!
  const attemptsOf = (reference: string) => runsOf(k.s, reference).map((run) => [run.trigger, run.attempt, run.status, run.reason])
  /** A manual run (or a preview) that started a minute ago and is still going (a run older than ten minutes would be taken for a crash's). Returns its id. */
  function startManualRun(reference: string, preview = false): string {
    const row = rowOf(k.s, reference)
    const id = `busy-${key()}`
    const started = new Date(k.s.clock.now().getTime() - 60_000).toISOString()
    k.s.db.run(
      `INSERT INTO automation_runs (id, reference, automation_id, version, config_hash, type, trigger, simulated, slot, attempt, idempotency_key, status, started_at)
       VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, NULL, 1, ?, 'running', ?)`,
      [id, `RUN-B${id.slice(-8).toUpperCase()}`, row.id, row.version, row.config_hash, row.type, preview ? 1 : 0, `manual:${id}`, started],
    )
    return id
  }
  const finishManualRun = (id: string) => k.s.db.run("UPDATE automation_runs SET status = 'completed', finished_at = ? WHERE id = ?", [k.s.clock.now().toISOString(), id])
  /** Two automations due at the same time, the first one with a manual run going. The first is looked at first (they are taken in the order they were made). */
  async function busyPair() {
    await k.refresh()
    const busy = await k.active('overdue_tasks', { schedule: DAILY })
    const other = await k.active('overdue_tasks', { schedule: DAILY })
    k.s.clock.advance(DAY)
    const runId = startManualRun(busy.reference)
    return { busy, other, slot: slotNow(), runId }
  }

  it('leaves it alone and goes on with the other automations, without failing the evaluation', async () => {
    const { busy, other, runId } = await busyPair()
    const before = k.s.db.get<any>('SELECT * FROM automation_runs WHERE id = ?', [runId])
    const result = evaluateDue(ctx(), null)
    expect(result).toMatchObject({ scheduled: 2, ran: 1, skipped: 0, failed: 0, notDue: 0, deferred: 1 })
    // The run that was going is not touched, and nothing is written for the deferred slot: no failed attempt, no skipped run.
    expect(k.s.db.get<any>('SELECT * FROM automation_runs WHERE id = ?', [runId])).toEqual(before)
    expect(attemptsOf(busy.reference)).toEqual([['manual', 1, 'running', null]])
    expect(rowOf(k.s, busy.reference)).toMatchObject({ status: 'active', consecutive_failures: 0, last_run_at: null })
    // The automation after it was run in the same evaluation, and the evaluation was recorded as done.
    expect(attemptsOf(other.reference)).toEqual([['schedule', 1, 'completed', null]])
    expect(k.s.db.get<any>("SELECT value FROM settings WHERE key = 'automation.last_evaluation'").value).toBe(k.s.clock.now().toISOString())
    // Looked at again while the run is still going: the same, and still nothing written.
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, failed: 0, notDue: 1, deferred: 1 })
    expect(attemptsOf(busy.reference)).toEqual([['manual', 1, 'running', null]])
    expect(attemptsOf(other.reference)).toHaveLength(1)
  })

  it('runs the deferred slot at a later evaluation, once the run has finished, as its first attempt', async () => {
    const { busy, slot, runId } = await busyPair()
    expect(evaluateDue(ctx(), null)).toMatchObject({ deferred: 1 })
    finishManualRun(runId)
    expect(evaluateDue(ctx(), null)).toMatchObject({ scheduled: 2, ran: 1, failed: 0, deferred: 0, notDue: 1 })
    expect(attemptsOf(busy.reference)).toEqual([
      ['manual', 1, 'completed', null],
      ['schedule', 1, 'completed', null],
    ])
    expect(runsOf(k.s, busy.reference)[1]).toMatchObject({ slot, idempotency_key: `schedule:${slot}:1` })
    expect(rowOf(k.s, busy.reference).consecutive_failures).toBe(0)
    // Done once, as any slot.
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, deferred: 0, notDue: 2 })
    expect(runsOf(k.s, busy.reference)).toHaveLength(2)
  })

  it('defers while a preview is going too', async () => {
    await k.refresh()
    const on = await k.active('overdue_tasks', { schedule: DAILY })
    k.s.clock.advance(DAY)
    const previewId = startManualRun(on.reference, true)
    expect(evaluateDue(ctx(), null)).toMatchObject({ scheduled: 1, ran: 0, failed: 0, deferred: 1 })
    expect(runsOf(k.s, on.reference)).toHaveLength(1)
    finishManualRun(previewId)
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 1, deferred: 0 })
    expect(attemptsOf(on.reference)).toEqual([
      ['manual', 1, 'completed', null],
      ['schedule', 1, 'completed', null],
    ])
  })

  it('defers before anything else is checked: a slot that would be skipped for another reason is not used up while the run goes', async () => {
    await k.refresh()
    const on = await k.active('overdue_tasks', { schedule: DAILY })
    const owner = rowOf(k.s, on.reference).owner_id
    k.s.clock.advance(DAY)
    const runId = startManualRun(on.reference)
    // The administrator it acts for can no longer be used: a run now would be stored as skipped (owner_missing), and that would settle the slot.
    k.s.db.run("UPDATE admin_users SET status = 'disabled' WHERE id = ?", [owner])
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, skipped: 0, failed: 0, deferred: 1 })
    expect(attemptsOf(on.reference)).toEqual([['manual', 1, 'running', null]])
    // Once the run has finished and the account is back, the slot is still there.
    finishManualRun(runId)
    k.s.db.run("UPDATE admin_users SET status = 'active' WHERE id = ?", [owner])
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 1, skipped: 0, deferred: 0 })
    expect(attemptsOf(on.reference)).toEqual([
      ['manual', 1, 'completed', null],
      ['schedule', 1, 'completed', null],
    ])
  })

  it('does not use up an attempt: a genuine failure afterwards is still retried once, and no more', async () => {
    await k.refresh()
    const busy = await k.active('overdue_tasks', { schedule: DAILY })
    k.s.clock.advance(DAY)
    const runId = startManualRun(busy.reference)
    expect(evaluateDue(ctx(), null)).toMatchObject({ deferred: 1, failed: 0 })
    expect(evaluateDue(ctx(), null)).toMatchObject({ deferred: 1, failed: 0 })
    finishManualRun(runId)
    await withCheck('overdue_tasks', failing, () => {
      expect(evaluateDue(ctx(), null)).toMatchObject({ failed: 1, deferred: 0 })
      expect(evaluateDue(ctx(), null)).toMatchObject({ failed: 1, deferred: 0 })
      // The limit of attempts is the same as before: two.
      expect(evaluateDue(ctx(), null)).toMatchObject({ failed: 0, ran: 0, notDue: 1 })
    })
    expect(attemptsOf(busy.reference)).toEqual([
      ['manual', 1, 'completed', null],
      ['schedule', 1, 'failed', 'internal_error'],
      ['schedule', 2, 'failed', 'internal_error'],
    ])
  })

  it('also defers when the other run starts between the look and the start, and counts the missed times only when the slot runs', async () => {
    await k.refresh()
    const raced = await k.active('overdue_tasks', { schedule: DAILY })
    const other = await k.active('overdue_tasks', { schedule: DAILY })
    // One normal slot for both, then three days without a look: two slots are missed, the latest is due.
    k.s.clock.advance(DAY)
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 2 })
    k.s.clock.advance(3 * DAY)
    const db = ctx().db
    const original = db.run.bind(db)
    let started = false
    let racedRun = ''
    const spy = vi.spyOn(db, 'run').mockImplementation((sql, params) => {
      // Another run of the first automation gets in after it was looked at and before its own run is stored: the database refuses the second running run.
      if (!started && sql.includes('INSERT INTO automation_runs') && sql.includes("'running'") && params?.[2] === rowOf(k.s, raced.reference).id) {
        started = true
        racedRun = startManualRun(raced.reference)
      }
      return original(sql, params)
    })
    let result: ReturnType<typeof evaluateDue>
    try {
      result = evaluateDue(ctx(), null)
    } finally {
      spy.mockRestore()
    }
    expect(started).toBe(true)
    // Only the automation that ran counts its two missed times; the deferred one counts them when its slot is run.
    expect(result).toMatchObject({ ran: 1, failed: 0, deferred: 1, missedSlots: 2 })
    expect(attemptsOf(raced.reference)).toEqual([
      ['schedule', 1, 'completed', null],
      ['manual', 1, 'running', null],
    ])
    expect(attemptsOf(other.reference)).toHaveLength(2)
    finishManualRun(racedRun)
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 1, deferred: 0, missedSlots: 2 })
  })

  it('still refuses a second evaluation while one is going, which is not the same as an automation being busy', async () => {
    await k.refresh()
    const on = await k.active('overdue_tasks', { schedule: DAILY })
    k.s.clock.advance(DAY)
    let inner: any = null
    const result = await withCheck('overdue_tasks', () => {
      try {
        evaluateDue(ctx(), null)
      } catch (error) {
        inner = error
      }
      return { outcome: 'nothing_found', reason: null, items: [], facts: {} }
    }, () => evaluateDue(ctx(), null))
    expect(inner).toMatchObject({ name: 'HttpError', status: 409, details: { reason: 'already_evaluating' } })
    expect(result).toMatchObject({ ran: 1, failed: 0 })
    expect(attemptsOf(on.reference)).toEqual([['schedule', 1, 'completed', null]])
    // The lock is released: the next evaluation is an ordinary one.
    expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, notDue: 1 })
  })

  it('is reported by the daily maintenance as a deferred automation in a finished evaluation, not as a failed evaluation', async () => {
    const { busy, other } = await busyPair()
    const reported = runMaintenance(ctx()).automationCenter
    expect(reported.failed).toBe(false)
    expect(reported.evaluation).toMatchObject({ scheduled: 2, ran: 1, failed: 0, deferred: 1 })
    expect(attemptsOf(other.reference)).toEqual([['schedule', 1, 'completed', null]])
    expect(attemptsOf(busy.reference)).toEqual([['manual', 1, 'running', null]])
  })
  // ---- TASK 43: the slot that was put off is kept until it can run -----------------------------------------------------------------------------

  describe('a slot that was put off is kept until it can run (TASK 43)', () => {
    const waitingOf = (reference: string): any[] =>
      k.s.db.all<any>('SELECT p.slot, p.config_hash, p.deferred_at FROM automation_pending_slots p JOIN automations a ON a.id = p.automation_id WHERE a.reference = ? ORDER BY p.slot', [reference])
    const slotsOf = (reference: string): string[] => waitingOf(reference).map((row) => row.slot)
    /** The scheduled runs of an automation, in the order they were made: slot, attempt, status. */
    const scheduleRuns = (reference: string) => runsOf(k.s, reference).filter((run) => run.trigger === 'schedule').map((run) => [run.slot, run.attempt, run.status])
    /** A run row written straight to the table, as another process or a crash would leave it. */
    function insertRun(reference: string, extra: { trigger: 'manual' | 'schedule'; slot: string | null; status: 'running' | 'completed'; startedAgoMs: number }): string {
      const row = rowOf(k.s, reference)
      const id = `seed-${key()}`
      const started = new Date(k.s.clock.now().getTime() - extra.startedAgoMs).toISOString()
      k.s.db.run(
        `INSERT INTO automation_runs (id, reference, automation_id, version, config_hash, type, trigger, simulated, slot, attempt, idempotency_key, status, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?, ?, ?)`,
        [id, `RUN-S${id.slice(-8).toUpperCase()}`, row.id, row.version, row.config_hash, row.type, extra.trigger, extra.slot, extra.slot ? `schedule:${extra.slot}:1` : `manual:${id}`, extra.status, started, extra.status === 'running' ? null : started],
      )
      return id
    }
    /** An active automation, one day on, with a manual run going: its first slot is due and has to wait. Returns the slot and the run. */
    async function busyFirstDay() {
      await k.refresh()
      const on = await k.active('overdue_tasks', { schedule: DAILY })
      k.s.clock.advance(DAY)
      const slot = slotNow()
      const runId = startManualRun(on.reference)
      return { on, slot, runId }
    }

    it('is noted in the database, with the run that was going untouched, and costs nothing: no run row, no failed attempt, no failure count', async () => {
      const { on, slot, runId } = await busyFirstDay()
      const before = k.s.db.get<any>('SELECT * FROM automation_runs WHERE id = ?', [runId])
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, skipped: 0, failed: 0, deferred: 1, resumed: 0 })
      expect(waitingOf(on.reference)).toEqual([{ slot, config_hash: rowOf(k.s, on.reference).config_hash, deferred_at: k.s.clock.now().toISOString() }])
      expect(k.s.db.get<any>('SELECT * FROM automation_runs WHERE id = ?', [runId])).toEqual(before)
      expect(attemptsOf(on.reference)).toEqual([['manual', 1, 'running', null]])
      expect(rowOf(k.s, on.reference)).toMatchObject({ status: 'active', consecutive_failures: 0, last_run_at: null })
      // Looked at again while the run is still going: still one note for the slot, not a second one.
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, deferred: 1 })
      expect(slotsOf(on.reference)).toEqual([slot])
    })

    it('is not lost when a newer slot has become due before the next evaluation: the exact limit that TASK 42 documented', async () => {
      const { on, slot: first, runId } = await busyFirstDay()
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, deferred: 1 })
      finishManualRun(runId)
      // The next evaluation comes a day later: a newer slot is the latest one by then.
      k.s.clock.advance(DAY)
      const second = slotNow()
      expect(second > first).toBe(true)
      // Before TASK 43 the first slot would have been counted as missed here, and only the second would have run.
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 2, failed: 0, deferred: 0, resumed: 1, missedSlots: 0, notDue: 0 })
      // The waiting slot first, then the latest; each as its first attempt, with its own idempotency key.
      expect(scheduleRuns(on.reference)).toEqual([
        [first, 1, 'completed'],
        [second, 1, 'completed'],
      ])
      expect(runsOf(k.s, on.reference).filter((run) => run.trigger === 'schedule').map((run) => run.idempotency_key)).toEqual([`schedule:${first}:1`, `schedule:${second}:1`])
      expect(slotsOf(on.reference)).toEqual([])
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, resumed: 0, notDue: 1 })
      expect(scheduleRuns(on.reference)).toHaveLength(2)
    })

    it('keeps both slots when the automation is busy at the later evaluation too: a newer slot does not take the place of the older one, and the oldest runs first', async () => {
      const { on, slot: first, runId } = await busyFirstDay()
      expect(evaluateDue(ctx(), null)).toMatchObject({ deferred: 1 })
      finishManualRun(runId)
      k.s.clock.advance(DAY)
      const second = slotNow()
      const secondRun = startManualRun(on.reference)
      const before = k.s.db.get<any>('SELECT * FROM automation_runs WHERE id = ?', [secondRun])
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, failed: 0, deferred: 2 })
      expect(slotsOf(on.reference)).toEqual([first, second])
      expect(k.s.db.get<any>('SELECT * FROM automation_runs WHERE id = ?', [secondRun])).toEqual(before)
      finishManualRun(secondRun)
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 2, deferred: 0, resumed: 2, missedSlots: 0 })
      expect(scheduleRuns(on.reference)).toEqual([
        [first, 1, 'completed'],
        [second, 1, 'completed'],
      ])
    })

    it('keeps three slots at most (the oldest) and runs one waiting slot per evaluation, so a backlog is drained one at a time and nothing runs twice', async () => {
      await k.refresh()
      const on = await k.active('overdue_tasks', { schedule: DAILY })
      const slots: string[] = []
      for (let day = 1; day <= 4; day += 1) {
        k.s.clock.advance(DAY)
        slots.push(slotNow())
        const runId = startManualRun(on.reference)
        // Day 4: the limit of three kept slots is reached; the oldest stay and the newest is not noted (it is the latest slot, looked at again as before).
        expect(evaluateDue(ctx(), null), `day ${day}`).toMatchObject({ ran: 0, failed: 0, deferred: Math.min(day, 3) })
        finishManualRun(runId)
      }
      const [s1, s2, s3, s4] = slots as [string, string, string, string]
      expect(slotsOf(on.reference)).toEqual([s1, s2, s3])
      // Free now: the oldest waiting slot and the latest run, in that order; the two between wait, and are not counted as missed.
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 2, resumed: 1, deferred: 0, missedSlots: 0 })
      expect(scheduleRuns(on.reference)).toEqual([
        [s1, 1, 'completed'],
        [s4, 1, 'completed'],
      ])
      expect(slotsOf(on.reference)).toEqual([s2, s3])
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 1, resumed: 1, missedSlots: 0 })
      expect(slotsOf(on.reference)).toEqual([s3])
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 1, resumed: 1, missedSlots: 0 })
      expect(slotsOf(on.reference)).toEqual([])
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, resumed: 0, notDue: 1 })
      // Four slots, four runs, each slot once.
      expect(scheduleRuns(on.reference).map((run) => run[0]).sort()).toEqual([...slots].sort())
    })

    it('leaves the policy for slots that were never put off as it was: they are counted as missed, not run', async () => {
      await k.refresh()
      const on = await k.active('overdue_tasks', { schedule: DAILY })
      k.s.clock.advance(DAY)
      const first = slotNow()
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 1, missedSlots: 0 })
      k.s.clock.advance(DAY)
      const put = slotNow()
      const runId = startManualRun(on.reference)
      expect(evaluateDue(ctx(), null)).toMatchObject({ deferred: 1 })
      finishManualRun(runId)
      // Two more days without a look: the third and the fourth slot were never looked at, the fifth is the latest.
      k.s.clock.advance(3 * DAY)
      const latest = slotNow()
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 2, resumed: 1, missedSlots: 2 })
      expect(scheduleRuns(on.reference).map((run) => run[0])).toEqual([first, put, latest])
    })

    it('keeps the limit of two attempts per slot: a waiting slot that fails is not retried once a newer one is the latest, and the newer one is tried twice at most', async () => {
      const { on, slot: first, runId } = await busyFirstDay()
      expect(evaluateDue(ctx(), null)).toMatchObject({ deferred: 1 })
      finishManualRun(runId)
      k.s.clock.advance(DAY)
      const second = slotNow()
      await withCheck('overdue_tasks', failing, () => {
        // The waiting slot is run first, as its first attempt (the wait used up none), and fails; the latest one fails too.
        expect(evaluateDue(ctx(), null)).toMatchObject({ failed: 2, ran: 0, resumed: 1 })
        // Only the latest slot is tried again (an older one never is), and the limit of attempts is the same as before: two.
        expect(evaluateDue(ctx(), null)).toMatchObject({ failed: 1, ran: 0, resumed: 0 })
      })
      expect(scheduleRuns(on.reference)).toEqual([
        [first, 1, 'failed'],
        [second, 1, 'failed'],
        [second, 2, 'failed'],
      ])
      // Three failures in a row pause it, as always.
      expect(rowOf(k.s, on.reference)).toMatchObject({ status: 'paused', pause_reason: 'repeated_failures', consecutive_failures: 3 })
      expect(slotsOf(on.reference)).toEqual([])
    })

    it('stops at once when a failed waiting slot pauses the automation: the newer slot is not run, and no skipped run is written for it', async () => {
      const { on, slot: first, runId } = await busyFirstDay()
      expect(evaluateDue(ctx(), null)).toMatchObject({ deferred: 1 })
      finishManualRun(runId)
      k.s.clock.advance(DAY)
      // Two failures in a row already: the next one pauses it.
      k.s.db.run('UPDATE automations SET consecutive_failures = 2 WHERE reference = ?', [on.reference])
      await withCheck('overdue_tasks', failing, () => {
        expect(evaluateDue(ctx(), null)).toMatchObject({ failed: 1, ran: 0, skipped: 0, resumed: 1 })
      })
      expect(scheduleRuns(on.reference)).toEqual([[first, 1, 'failed']])
      expect(rowOf(k.s, on.reference)).toMatchObject({ status: 'paused', pause_reason: 'repeated_failures' })
    })

    it('does not retry an interrupted run, and a crash that cut the newer slot short does not stop the waiting one', async () => {
      const { on, slot: first, runId } = await busyFirstDay()
      expect(evaluateDue(ctx(), null)).toMatchObject({ deferred: 1 })
      finishManualRun(runId)
      k.s.clock.advance(DAY)
      const second = slotNow()
      // The scheduled run of the newer slot was cut short by a crash eleven minutes ago.
      insertRun(on.reference, { trigger: 'schedule', slot: second, status: 'running', startedAgoMs: 11 * 60_000 })
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 1, failed: 0, resumed: 1, notDue: 0 })
      expect(scheduleRuns(on.reference)).toEqual([
        [second, 1, 'failed'],
        [first, 1, 'completed'],
      ])
      expect(runsOf(k.s, on.reference).find((run) => run.slot === second)).toMatchObject({ status: 'failed', reason: 'interrupted' })
      // The interrupted slot is never run again, and it is no failed attempt of the automation.
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, failed: 0, notDue: 1 })
      expect(scheduleRuns(on.reference)).toHaveLength(2)
      expect(rowOf(k.s, on.reference)).toMatchObject({ status: 'active', consecutive_failures: 0 })
    })

    it('never runs a slot twice: a second evaluation in the middle is refused, the same key gives the same run, and a note whose slot already has a run is dropped', async () => {
      const { on, slot, runId } = await busyFirstDay()
      expect(evaluateDue(ctx(), null)).toMatchObject({ deferred: 1 })
      finishManualRun(runId)
      let inner: any = null
      const result = await withCheck(
        'overdue_tasks',
        () => {
          try {
            evaluateDue(ctx(), null)
          } catch (error) {
            inner = error
          }
          return { outcome: 'nothing_found', reason: null, items: [], facts: {} }
        },
        () => evaluateDue(ctx(), null),
      )
      expect(inner).toMatchObject({ name: 'HttpError', status: 409, details: { reason: 'already_evaluating' } })
      expect(result).toMatchObject({ ran: 1, failed: 0, resumed: 1 })
      expect(slotsOf(on.reference)).toEqual([])
      const same = runAutomation(ctx(), rowOf(k.s, on.reference).id, { trigger: 'schedule', simulated: false, idempotencyKey: `schedule:${slot}:1`, slot, attempt: 1, requestedBy: null })
      expect(same.reference).toBe(runsOf(k.s, on.reference).find((run) => run.trigger === 'schedule').reference)
      expect(scheduleRuns(on.reference)).toEqual([[slot, 1, 'completed']])
      // Another process ran the slot between the note and the next evaluation: the note is dropped and nothing runs again.
      await k.refresh()
      const other = await k.active('overdue_tasks', { schedule: DAILY })
      k.s.clock.advance(DAY)
      const otherSlot = slotNow()
      const otherRun = startManualRun(other.reference)
      expect(evaluateDue(ctx(), null)).toMatchObject({ deferred: 1 })
      finishManualRun(otherRun)
      insertRun(other.reference, { trigger: 'schedule', slot: otherSlot, status: 'completed', startedAgoMs: 1000 })
      expect(slotsOf(other.reference)).toEqual([otherSlot])
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 0, resumed: 0, deferred: 0 })
      expect(slotsOf(other.reference)).toEqual([])
      expect(scheduleRuns(other.reference)).toEqual([[otherSlot, 1, 'completed']])
    })

    it('does not hold up the other automations: they run in the same evaluation, and the busy one catches up afterwards', async () => {
      const { busy, other, runId } = await busyPair()
      const first = slotNow()
      expect(evaluateDue(ctx(), null)).toMatchObject({ scheduled: 2, ran: 1, deferred: 1 })
      expect(attemptsOf(other.reference)).toEqual([['schedule', 1, 'completed', null]])
      finishManualRun(runId)
      k.s.clock.advance(DAY)
      const second = slotNow()
      // The other automation runs its new slot, the busy one its waiting slot and its new slot.
      expect(evaluateDue(ctx(), null)).toMatchObject({ scheduled: 2, ran: 3, resumed: 1, deferred: 0 })
      expect(scheduleRuns(other.reference)).toEqual([
        [first, 1, 'completed'],
        [second, 1, 'completed'],
      ])
      expect(scheduleRuns(busy.reference)).toEqual([
        [first, 1, 'completed'],
        [second, 1, 'completed'],
      ])
    })

    it('forgets a note that no longer means anything: the automation was switched off and on again, or its configuration changed', async () => {
      await k.refresh()
      const paused = await k.active('overdue_tasks', { schedule: DAILY })
      const resumed = await k.active('overdue_tasks', { schedule: DAILY })
      const edited = await k.active('overdue_tasks', { schedule: DAILY })
      k.s.clock.advance(DAY)
      const slot = slotNow()
      const runs = [paused, resumed, edited].map((automation) => startManualRun(automation.reference))
      expect(evaluateDue(ctx(), null)).toMatchObject({ scheduled: 3, deferred: 3 })
      for (const id of runs) finishManualRun(id)
      await k.refresh()
      // Paused and left so: no note is kept for an automation that is not active.
      expect((await k.step(paused.reference, 'pause', paused.version)).status).toBe(200)
      // Paused and switched on again: the slot is from before it was switched on, and such a slot is never run.
      expect((await k.step(resumed.reference, 'pause', resumed.version)).status).toBe(200)
      expect((await k.step(resumed.reference, 'resume', resumed.version)).status).toBe(200)
      // A new configuration (another time of day) is another schedule: the slot of the old one is not run.
      expect((await k.call('PUT', `/automations/${edited.reference}`, { version: edited.version, schedule: { kind: 'daily', time: '09:00' } })).status).toBe(200)
      expect(evaluateDue(ctx(), null)).toMatchObject({ scheduled: 2 })
      for (const automation of [paused, resumed, edited]) {
        expect(slotsOf(automation.reference), automation.reference).toEqual([])
        expect(scheduleRuns(automation.reference).map((run) => run[0]), automation.reference).not.toContain(slot)
      }
    })

    it('is reported by the daily maintenance: first as a waiting slot, then as a slot that was run after waiting', async () => {
      const { other, runId } = await busyPair()
      const first = runMaintenance(ctx()).automationCenter
      expect(first.failed).toBe(false)
      expect(first.evaluation).toMatchObject({ scheduled: 2, ran: 1, failed: 0, deferred: 1, resumed: 0 })
      finishManualRun(runId)
      k.s.clock.advance(DAY)
      const second = runMaintenance(ctx()).automationCenter
      expect(second.failed).toBe(false)
      expect(second.evaluation).toMatchObject({ scheduled: 2, ran: 3, failed: 0, deferred: 0, resumed: 1 })
      expect(second.purgedRuns).toBe(0)
      expect(scheduleRuns(other.reference)).toHaveLength(2)
    })

    it('shows the administrator how many times are waiting, and only those that would still be run', async () => {
      await k.refresh()
      const on = await k.active('overdue_tasks', { schedule: DAILY })
      k.s.clock.advance(DAY)
      const runId = startManualRun(on.reference)
      expect(evaluateDue(ctx(), null)).toMatchObject({ deferred: 1 })
      await k.refresh()
      expect((await k.call('GET', '/overview')).json.data.waitingSlots).toBe(1)
      finishManualRun(runId)
      expect(evaluateDue(ctx(), null)).toMatchObject({ ran: 1, resumed: 1 })
      expect((await k.call('GET', '/overview')).json.data.waitingSlots).toBe(0)
    })
  })

})

// ---- the proposal type with the controlled automation switched on ----------------------------------------------------------------------------

describe('the proposal type (PROMPT 33 switched on)', () => {
  let k: AutomationKit
  beforeAll(async () => {
    k = await makeAutomationKit({ AI_AUTOMATION_ENABLED: 'true', AI_AUTOMATION_MAX_PENDING: '100' })
  })
  afterAll(async () => {
    await k.close()
  })

  it('creates proposals that a person must still approve, changes no request, sends nothing, and never proposes twice for the same request', async () => {
    const old = [await k.work.kit.request('one@example.com'), await k.work.kit.request('two@example.com')]
    const fresh = await k.work.kit.request('three@example.com')
    for (const request of old) k.s.db.run('UPDATE quote_requests SET created_at = ? WHERE id = ?', [new Date(k.s.clock.now().getTime() - 4 * DAY).toISOString(), request.id])
    const mails = k.s.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM email_deliveries')!.n
    const made = await k.create('stale_request_triage', { params: { olderThanDays: 3, maxProposals: 5 } })
    const waiting = (await k.step(made.reference, 'activate', 1)).json.data
    await k.call('POST', `/automations/${made.reference}/approve`, { version: waiting.version, configHash: waiting.configHash, confirm: true })
    const run = (await k.run(made.reference)).json.data
    expect(run).toMatchObject({ status: 'completed', proposals: 2, outcome: { outcome: 'proposals_created', facts: { candidates: 2, created: 2 } } })
    const proposals = k.s.db.all<any>("SELECT reference, status, action_type, target_id FROM ai_actions WHERE action_type = 'quote_request.triage_status' ORDER BY created_at")
    expect(proposals).toHaveLength(2)
    expect(proposals.every((proposal) => proposal.status === 'awaiting_approval')).toBe(true)
    expect(proposals.map((proposal) => proposal.target_id).sort()).toEqual(old.map((request) => request.id).sort())
    expect(run.outcome.items.map((item: any) => item.reference).sort()).toEqual(proposals.map((proposal) => proposal.reference).sort())
    // The proposal says it came from an automation, made by the server.
    const created = k.s.db.get<any>("SELECT e.actor_type, e.detail_json FROM ai_action_events e JOIN ai_actions a ON a.id = e.action_id WHERE a.reference = ? AND e.kind = 'proposal_created'", [proposals[0].reference])
    expect(created.actor_type).toBe('server')
    expect(JSON.parse(created.detail_json)).toMatchObject({ origin: 'automation' })
    // Nothing else happened: the requests are still new, nobody got an e-mail.
    for (const request of [...old, fresh]) expect(k.s.db.get<any>('SELECT status FROM quote_requests WHERE id = ?', [request.id]).status).toBe('new')
    expect(k.s.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM email_deliveries')!.n).toBe(mails)
    // A second run finds the proposals waiting and proposes nothing again.
    const second = (await k.run(made.reference)).json.data
    expect(second).toMatchObject({ status: 'completed', proposals: 0, outcome: { outcome: 'nothing_found' } })
    expect(k.s.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_actions')!.n).toBe(2)
    // The analytics count them as proposals, not as anything done.
    const section = (await k.s.api('/api/admin/analytics?section=automation&period=last_7_days', { headers: k.work.kit.admin })).json.data.section
    expect(section.metrics.find((metric: any) => metric.id === 'automationProposals').value).toBe(2)
    expect(section.metrics.find((metric: any) => metric.id === 'automationPendingApprovals').value).toBe(2)
  })
})

// ---- the migration ------------------------------------------------------------------------------------------------------------------------

describe('migration 0021', () => {
  const folders: string[] = []
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
  })

  it('adds the three tables to a database that already has data, changes nothing that was there, and starts them empty', () => {
    const directory = mkdtempSync(join(tmpdir(), 'cc-mig-automation-'))
    folders.push(directory)
    for (const name of readdirSync(MIGRATIONS_DIRECTORY).filter((file) => file < '0021')) copyFileSync(join(MIGRATIONS_DIRECTORY, name), join(directory, name))
    const clock = new TestClock()
    const db = new Database(':memory:')
    migrate(db, clock, directory)
    db.run("INSERT INTO settings (key, value, updated_at) VALUES ('retention.days', '365', '2026-11-01T10:00:00.000Z')")
    const before = db.all('SELECT * FROM settings ORDER BY key')
    expect(migrate(db, clock).filter((version) => version === 21)).toEqual([21])
    expect(db.all('SELECT * FROM settings ORDER BY key')).toEqual(before)
    for (const table of ['automations', 'automation_runs', 'automation_events']) expect(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n, table).toBe(0)
    // Running it again is nothing.
    expect(migrate(db, clock)).toEqual([])
    db.close()
  })

  it('creates a fresh database with the constraints the engine relies on', () => {
    const db = new Database(':memory:')
    migrate(db, new TestClock())
    const now = '2026-11-03T10:00:00.000Z'
    const hash = 'c'.repeat(64)
    const insert = (reference: string, extra = '') =>
      db.run(`INSERT INTO automations (id, reference, type, status, version, params_json, config_hash, schedule_kind, created_at, updated_at${extra ? ', schedule_time' : ''}) VALUES (?, ?, 'overdue_tasks', 'active', 1, '{}', ?, ${extra ? "'daily'" : "'none'"}, ?, ?${extra ? ', ?' : ''})`, extra ? [reference, reference, hash, now, now, extra] : [reference, reference, hash, now, now])
    insert('AUT-FRESH001')
    expect(() => insert('bad-reference')).toThrow()
    expect(() => insert('AUT-FRESH002', '25:00')).toThrow()
    const run = (id: string, key: string, status = 'running') =>
      db.run(`INSERT INTO automation_runs (id, reference, automation_id, version, config_hash, type, trigger, simulated, attempt, idempotency_key, status, started_at) VALUES (?, ?, 'AUT-FRESH001', 1, ?, 'overdue_tasks', 'manual', 0, 1, ?, ?, ?)`, [id, `RUN-${id.toUpperCase()}`, hash, key, status, now])
    run('aaa00001', 'manual:key-one-0000000001')
    // One running run per automation, and one run per idempotency key.
    expect(() => run('aaa00002', 'manual:key-two-0000000002')).toThrow(/UNIQUE/)
    expect(() => run('aaa00003', 'manual:key-one-0000000001', 'completed')).toThrow(/UNIQUE/)
    run('aaa00004', 'manual:key-three-000000003', 'completed')
    db.close()
  })
})

// ---- TASK 43: waiting slots survive a restart ------------------------------------------------------------------------------------------------

describe('a slot that was put off and a restart of the server (TASK 43)', () => {
  const folders: string[] = []
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
  })

  it('is in the database file: after the server starts again the waiting slot is still there and runs once, as its first attempt', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'cc-pending-'))
    folders.push(folder)
    const databasePath = join(folder, 'automation.sqlite')
    const daily = { kind: 'daily', time: '08:00' } as const
    let slot = ''
    let stoppedAt = 0
    let reference = ''
    const first = await startServer({ databasePath })
    try {
      const admin = await first.signIn('admin', 'owner@site.test')
      const headers = { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf }
      expect((await first.api('/api/admin/booking-settings', { method: 'PUT', body: { timeZone: 'Europe/Budapest', slotStepMinutes: 60, bufferMinutes: 0, minNoticeHours: 12, horizonDays: 365 }, headers })).status).toBe(200)
      const made = await first.api('/api/admin/automation-center/automations', { method: 'POST', body: { type: 'overdue_tasks', schedule: daily }, headers })
      expect(made.status, made.text).toBe(201)
      reference = made.json.data.reference
      expect((await first.api(`/api/admin/automation-center/automations/${reference}/activate`, { method: 'POST', body: { version: made.json.data.version }, headers })).status).toBe(200)
      first.clock.advance(DAY)
      slot = latestSlot({ kind: 'daily', time: '08:00', weekday: null }, first.clock.now(), 'Europe/Budapest')!
      // A manual run is going when the slot is due.
      const row = first.db.get<any>('SELECT * FROM automations WHERE reference = ?', [reference])!
      first.db.run(
        `INSERT INTO automation_runs (id, reference, automation_id, version, config_hash, type, trigger, simulated, slot, attempt, idempotency_key, status, started_at)
         VALUES ('restart-run-1', 'RUN-RESTART01', ?, ?, ?, ?, 'manual', 0, NULL, 1, 'manual:restart-run-1', 'running', ?)`,
        [row.id, row.version, row.config_hash, row.type, new Date(first.clock.now().getTime() - 60_000).toISOString()],
      )
      expect(evaluateDue(first.app.context, null)).toMatchObject({ ran: 0, deferred: 1 })
      stoppedAt = first.clock.now().getTime()
    } finally {
      await first.close()
    }
    // The server starts again on the same file (its clock set to where the first one stopped). Nothing was kept in memory.
    const second = await startServer({ databasePath, seed: false })
    try {
      second.clock.advance(stoppedAt - second.clock.now().getTime())
      expect(second.db.all<any>('SELECT slot FROM automation_pending_slots').map((row) => row.slot)).toEqual([slot])
      second.db.run("UPDATE automation_runs SET status = 'completed', finished_at = ? WHERE id = 'restart-run-1'", [second.clock.now().toISOString()])
      expect(evaluateDue(second.app.context, null)).toMatchObject({ ran: 1, failed: 0, deferred: 0, resumed: 1 })
      const runs = second.db.all<any>('SELECT slot, attempt, status, idempotency_key FROM automation_runs WHERE trigger = \'schedule\'')
      expect(runs).toEqual([{ slot, attempt: 1, status: 'completed', idempotency_key: `schedule:${slot}:1` }])
      expect(second.db.all('SELECT slot FROM automation_pending_slots')).toEqual([])
      // And once only: another start and another evaluation do not run it again.
      expect(evaluateDue(second.app.context, null)).toMatchObject({ ran: 0, resumed: 0, notDue: 1 })
    } finally {
      await second.close()
    }
  })
})

// ---- migration 0022 --------------------------------------------------------------------------------------------------------------------------

describe('migration 0022', () => {
  const folders: string[] = []
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
  })
  const NOW = '2026-11-03T10:00:00.000Z'
  const HASH = 'd'.repeat(64)
  const addAutomation = (db: Database, reference: string) =>
    db.run(`INSERT INTO automations (id, reference, type, status, version, params_json, config_hash, schedule_kind, schedule_time, created_at, updated_at) VALUES (?, ?, 'overdue_tasks', 'active', 1, '{}', ?, 'daily', '08:00', ?, ?)`, [reference, reference, HASH, NOW, NOW])

  it('adds the table to a database that already has automations and runs, changes nothing that was there, and starts it empty', () => {
    const directory = mkdtempSync(join(tmpdir(), 'cc-mig-pending-'))
    folders.push(directory)
    for (const name of readdirSync(MIGRATIONS_DIRECTORY).filter((file) => file < '0022')) copyFileSync(join(MIGRATIONS_DIRECTORY, name), join(directory, name))
    const clock = new TestClock()
    const db = new Database(':memory:')
    migrate(db, clock, directory)
    addAutomation(db, 'AUT-OLD00001')
    db.run(
      `INSERT INTO automation_runs (id, reference, automation_id, version, config_hash, type, trigger, simulated, slot, attempt, idempotency_key, status, started_at) VALUES ('old-run-1', 'RUN-OLD00001', 'AUT-OLD00001', 1, ?, 'overdue_tasks', 'schedule', 0, ?, 1, 'schedule:old:1', 'completed', ?)`,
      [HASH, '2026-11-02T07:00:00.000Z', NOW],
    )
    expect(db.get('SELECT name FROM sqlite_master WHERE name = ?', ['automation_pending_slots'])).toBeUndefined()
    const tables = ['automations', 'automation_runs', 'automation_events', 'settings']
    const before = tables.map((table) => db.all(`SELECT * FROM ${table}`))
    expect(migrate(db, clock).filter((version) => version === 22)).toEqual([22])
    expect(tables.map((table) => db.all(`SELECT * FROM ${table}`))).toEqual(before)
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM automation_pending_slots')!.n).toBe(0)
    // Running it again is nothing.
    expect(migrate(db, clock)).toEqual([])
    db.close()
  })

  it('creates a fresh database with the constraints the engine relies on: one note per slot, a real slot, a real hash, and notes that go with their automation', () => {
    const db = new Database(':memory:')
    migrate(db, new TestClock())
    addAutomation(db, 'AUT-FRESH101')
    const note = (slot: string, hash = HASH, automation = 'AUT-FRESH101') => db.run('INSERT INTO automation_pending_slots (automation_id, slot, config_hash, deferred_at) VALUES (?, ?, ?, ?)', [automation, slot, hash, NOW])
    note('2026-11-02T07:00:00.000Z')
    expect(() => note('2026-11-02T07:00:00.000Z')).toThrow(/UNIQUE/)
    expect(() => note('not a time')).toThrow(/CHECK/)
    expect(() => note('2026-11-03T07:00:00.000Z', 'short')).toThrow(/CHECK/)
    expect(() => note('2026-11-03T07:00:00.000Z', HASH, 'AUT-NOBODY001')).toThrow(/FOREIGN KEY/)
    note('2026-11-03T07:00:00.000Z')
    db.run("DELETE FROM automations WHERE id = 'AUT-FRESH101'")
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM automation_pending_slots')!.n).toBe(0)
    db.close()
  })
})
