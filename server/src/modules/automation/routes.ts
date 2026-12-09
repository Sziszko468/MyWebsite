import type { RequestCtx } from '../../context.ts'
import { HttpError, notFound, validationFailed, type FieldErrors } from '../../http/errors.ts'
import { json } from '../../http/reply.ts'
import type { RouteDef } from '../../http/router.ts'
import { iso } from '../../lib/time.ts'
import { can, requirePermission } from '../auth/permissions.ts'
import { collectionInfo } from '../analytics/collect.ts'
import { businessZone } from '../analytics/service.ts'
import { LAST_EVALUATION } from './checks.ts'
import { evaluateDue, MAX_ATTEMPTS_PER_SLOT, MAX_CONSECUTIVE_FAILURES, recoverInterrupted, RUN_RETENTION_DAYS, runAutomation, TIME_LIMIT_MS } from './engine.ts'
import { activateAutomation, approveAutomation, cancelAutomation, createAutomation, disableAutomation, editAutomation, pauseAutomation, requireManager, resumeAutomation, withdrawApproval } from './lifecycle.ts'
import { findType, needsApproval, TYPES, UNSUPPORTED } from './registry.ts'
import { getAutomation, getRun, historyOf, RUN_STATUSES, STATUSES, type AutomationRow, type RunRow } from './store.ts'
import { automationDetail, automationSummary, emailsOf, runDetail, runSummary } from './views.ts'

/**
 * The Automation Center's API (PROMPT 41), `/api/admin/automation-center/*`. Like the rest of the administration: the administrator's cookie session, and for every change the CSRF
 * token and a same-origin request (checked before a handler runs). Reading needs `system:read`; every change needs `system:write`, and the type's own data permission when it
 * is about one automation, both read again from the role stored now. Bodies are strict: an unknown key is refused.
 */

const AUTOMATION = /^AUT-[A-Z0-9]{8}$/
const RUN = /^RUN-[A-Z0-9]{8}$/
const KEY = /^[A-Za-z0-9_-]{16,80}$/
const HASH = /^[a-f0-9]{64}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const PAGE_SIZE = 25

/** A real calendar day, written YYYY-MM-DD (not just the shape: 2026-02-31 and 2026-99-99 are not days). */
const isDay = (value: string): boolean => {
  if (!DAY.test(value)) return false
  const at = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value
}

function strict(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw validationFailed({ body: 'invalid' })
  // `Object.fromEntries` defines every key as an own property: assigning `errors['__proto__'] = …` would be ignored and let that key through as if it were allowed.
  const errors: FieldErrors = Object.fromEntries(Object.keys(body).filter((key) => !allowed.includes(key)).map((key) => [key, 'unknown']))
  if (Object.keys(errors).length > 0) throw validationFailed(errors)
  return body as Record<string, unknown>
}

const versionOf = (body: Record<string, unknown>): number => {
  if (typeof body.version !== 'number' || !Number.isInteger(body.version) || body.version < 1) throw validationFailed({ version: 'invalid' })
  return body.version
}

const automationOf = (ctx: RequestCtx): AutomationRow => {
  if (!AUTOMATION.test(ctx.params.reference)) throw notFound('The automation')
  const row = getAutomation(ctx.app.db, ctx.params.reference)
  if (!row) throw notFound('The automation')
  return row
}

const lastRunOf = (ctx: RequestCtx, id: string): RunRow | null => ctx.app.db.get<RunRow>('SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1', [id]) ?? null
const pageOf = (value: string | null): number => Math.max(1, Math.min(1000, Number.parseInt(value ?? '1', 10) || 1))

export function automationCenterRoutes(): RouteDef[] {
  const admin = (method: RouteDef['method'], pattern: string, handler: RouteDef['handler'], limit?: RouteDef['limit']): RouteDef => ({ method, pattern, area: 'admin', auth: true, handler, ...(limit ? { limit } : {}) })
  const base = '/api/admin/automation-center'

  const detail = (ctx: RequestCtx, row: AutomationRow) => {
    const who = ctx.session!
    const runs = ctx.app.db.all<RunRow>('SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 10', [row.id])
    return automationDetail(row, emailsOf(ctx.app.db), ctx.app.clock.now(), businessZone(ctx.app), runs[0] ?? null, historyOf(ctx.app.db, row.id), runs, who.role)
  }

  /** A lifecycle move: `{ version }` (and nothing else), then the automation as it is now. */
  const step = (name: string, move: (ctx: RequestCtx, row: AutomationRow, version: number) => AutomationRow): RouteDef =>
    admin(
      'POST',
      `${base}/automations/:reference/${name}`,
      async (ctx) => {
        requirePermission(ctx.session, 'system:write')
        const row = automationOf(ctx)
        const body = strict(await ctx.json(), ['version'])
        return json(detail(ctx, move(ctx, row, versionOf(body))))
      },
      'automation',
    )

  return [
    admin('GET', `${base}/config`, (ctx) => {
      const who = requirePermission(ctx.session, 'system:read')
      return json({
        types: TYPES.map((type) => ({ id: type.id, category: type.category, executionClass: type.executionClass, permission: type.permission, effects: type.effects, needsApproval: needsApproval(type), requires: type.requires, params: type.params, schedulable: type.schedulable, permitted: can(who.role, 'system:write') && can(who.role, type.permission) })),
        unsupported: UNSUPPORTED,
        canManage: can(who.role, 'system:write'),
        zone: businessZone(ctx.app),
        lastEvaluation: ctx.app.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [LAST_EVALUATION])?.value ?? null,
        switches: { aiAutomation: ctx.app.config.ai.automation.enabled, analyticsCollection: collectionInfo(ctx.app).enabled },
        limits: { timeLimitMs: TIME_LIMIT_MS, attemptsPerSlot: MAX_ATTEMPTS_PER_SLOT, failuresBeforePause: MAX_CONSECUTIVE_FAILURES, runRetentionDays: RUN_RETENTION_DAYS },
        // What makes a scheduled automation run: there is no scheduler process (docs/automation-center/TRIGGER_AND_EXECUTION_MODEL.md).
        scheduling: 'maintenance_and_on_request',
      })
    }),

    admin('GET', `${base}/overview`, (ctx) => {
      requirePermission(ctx.session, 'system:read')
      recoverInterrupted(ctx.app)
      const db = ctx.app.db
      const now = ctx.app.clock.now()
      const zone = businessZone(ctx.app)
      const emails = emailsOf(db)
      const counts = Object.fromEntries(STATUSES.map((status) => [status, 0])) as Record<string, number>
      for (const row of db.all<{ status: string; n: number }>('SELECT status, COUNT(*) AS n FROM automations GROUP BY status')) counts[row.status] = row.n
      const failing = db.all<AutomationRow>("SELECT * FROM automations WHERE status <> 'cancelled' AND (consecutive_failures > 0 OR pause_reason = 'repeated_failures') ORDER BY updated_at DESC LIMIT 10")
      const scheduled = db.all<AutomationRow>("SELECT * FROM automations WHERE status = 'active' AND schedule_kind <> 'none' ORDER BY created_at LIMIT 50")
      const recentFailed = db.all<RunRow>("SELECT * FROM automation_runs WHERE status = 'failed' AND simulated = 0 ORDER BY started_at DESC LIMIT 5")
      const byId = new Map(db.all<AutomationRow>('SELECT * FROM automations').map((row) => [row.id, row]))
      return json({
        counts,
        failing: failing.length,
        pendingApprovals: { automations: counts.awaiting_approval ?? 0, proposals: db.get<{ n: number }>("SELECT COUNT(*) AS n FROM ai_actions WHERE status = 'awaiting_approval'")?.n ?? 0 },
        upcoming: scheduled
          .map((row) => automationSummary(row, emails, now, zone, lastRunOf(ctx, row.id)))
          .filter((item) => item.nextDue !== null)
          .sort((a, b) => (a.nextDue ?? '').localeCompare(b.nextDue ?? ''))
          .slice(0, 10),
        attention: failing.map((row) => automationSummary(row, emails, now, zone, lastRunOf(ctx, row.id))),
        recentFailedRuns: recentFailed.map((run) => runSummary(run, emails, byId.get(run.automation_id) ?? null)),
        // Due times that wait for the next check because a run of their automation was going (TASK 43): only the notes that would still be run.
        waitingSlots: db.get<{ n: number }>("SELECT COUNT(*) AS n FROM automation_pending_slots p JOIN automations a ON a.id = p.automation_id WHERE a.status = 'active' AND p.config_hash = a.config_hash AND (a.active_since IS NULL OR p.slot >= a.active_since)")?.n ?? 0,
        lastEvaluation: db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [LAST_EVALUATION])?.value ?? null,
        zone,
      })
    }),

    admin('GET', `${base}/automations`, (ctx) => {
      requirePermission(ctx.session, 'system:read')
      const status = ctx.query.get('status')
      const type = ctx.query.get('type')
      const q = (ctx.query.get('q') ?? '').trim().slice(0, 60)
      if (status !== null && !(STATUSES as readonly string[]).includes(status)) throw validationFailed({ status: 'invalid' })
      if (type !== null && !findType(type)) throw validationFailed({ type: 'invalid' })
      const page = pageOf(ctx.query.get('page'))
      const where = '(? IS NULL OR status = ?) AND (? IS NULL OR type = ?) AND (? = \'\' OR reference LIKE ? ESCAPE \'\\\' OR label LIKE ? ESCAPE \'\\\')'
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
      const params = [status, status, type, type, q, like, like]
      const sql = { where }
      const total = ctx.app.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM automations WHERE ${sql.where}`, params)?.n ?? 0
      const rows = ctx.app.db.all<AutomationRow>(`SELECT * FROM automations WHERE ${sql.where} ORDER BY updated_at DESC, rowid DESC LIMIT ? OFFSET ?`, [...params, PAGE_SIZE, (page - 1) * PAGE_SIZE])
      const emails = emailsOf(ctx.app.db)
      const now = ctx.app.clock.now()
      const zone = businessZone(ctx.app)
      return json({ items: rows.map((row) => automationSummary(row, emails, now, zone, lastRunOf(ctx, row.id))), total, page, pageSize: PAGE_SIZE })
    }),

    admin(
      'POST',
      `${base}/automations`,
      async (ctx) => {
        requirePermission(ctx.session, 'system:write')
        const body = strict(await ctx.json(), ['type', 'label', 'params', 'schedule'])
        const row = createAutomation(ctx.app, ctx.session!, { type: body.type, label: body.label, params: body.params, schedule: body.schedule })
        return json(detail(ctx, row), { status: 201 })
      },
      'automation',
    ),

    admin('GET', `${base}/automations/:reference`, (ctx) => {
      requirePermission(ctx.session, 'system:read')
      return json(detail(ctx, automationOf(ctx)))
    }),

    admin(
      'PUT',
      `${base}/automations/:reference`,
      async (ctx) => {
        requirePermission(ctx.session, 'system:write')
        const row = automationOf(ctx)
        const body = strict(await ctx.json(), ['version', 'label', 'params', 'schedule'])
        return json(detail(ctx, editAutomation(ctx.app, ctx.session!, row.reference, versionOf(body), { type: row.type, label: body.label, params: body.params, schedule: body.schedule })))
      },
      'automation',
    ),

    step('activate', (ctx, row, version) => activateAutomation(ctx.app, ctx.session!, row.reference, version)),
    step('withdraw', (ctx, row, version) => withdrawApproval(ctx.app, ctx.session!, row.reference, version)),
    step('pause', (ctx, row, version) => pauseAutomation(ctx.app, ctx.session!, row.reference, version)),
    step('resume', (ctx, row, version) => resumeAutomation(ctx.app, ctx.session!, row.reference, version)),
    step('disable', (ctx, row, version) => disableAutomation(ctx.app, ctx.session!, row.reference, version)),
    step('cancel', (ctx, row, version) => cancelAutomation(ctx.app, ctx.session!, row.reference, version)),

    // The approval: the version and the configuration hash the person reviewed, and an explicit confirmation. Anything else is refused.
    admin(
      'POST',
      `${base}/automations/:reference/approve`,
      async (ctx) => {
        requirePermission(ctx.session, 'system:write')
        const row = automationOf(ctx)
        const body = strict(await ctx.json(), ['version', 'configHash', 'confirm'])
        if (body.confirm !== true) throw validationFailed({ confirm: 'required' })
        if (typeof body.configHash !== 'string' || !HASH.test(body.configHash)) throw validationFailed({ configHash: 'invalid' })
        return json(detail(ctx, approveAutomation(ctx.app, ctx.session!, row.reference, { version: versionOf(body), configHash: body.configHash })))
      },
      'automation',
    ),

    // Run now (or preview): the person's idempotency key makes a repeated press one run.
    admin(
      'POST',
      `${base}/automations/:reference/run`,
      async (ctx) => {
        // The right to manage is checked before the automation is looked up: a person without it gets the same answer for a reference that exists and one that does not.
        requirePermission(ctx.session, 'system:write')
        const row = automationOf(ctx)
        const type = findType(row.type)
        const who = requireManager(ctx.session, type)
        const body = strict(await ctx.json(), ['idempotencyKey', 'simulated'])
        if (typeof body.idempotencyKey !== 'string' || !KEY.test(body.idempotencyKey)) throw validationFailed({ idempotencyKey: 'invalid' })
        if (body.simulated !== undefined && typeof body.simulated !== 'boolean') throw validationFailed({ simulated: 'invalid' })
        const simulated = body.simulated === true
        if (!simulated && row.status !== 'active') throw new HttpError(409, 'conflict', 'Only an active automation can run. A preview is always possible.', { details: { reason: 'not_active' } })
        const run = runAutomation(ctx.app, row.id, { trigger: 'manual', simulated, idempotencyKey: `manual:${body.idempotencyKey}`, slot: null, attempt: 1, requestedBy: who })
        return json(runDetail(run, emailsOf(ctx.app.db), row), { status: 201 })
      },
      'automation',
    ),

    // Look at every scheduled automation now (what the daily maintenance does too).
    admin(
      'POST',
      `${base}/evaluate`,
      async (ctx) => {
        const who = requirePermission(ctx.session, 'system:write')
        strict(await ctx.json(), [])
        return json(evaluateDue(ctx.app, who))
      },
      'automation',
    ),

    admin('GET', `${base}/runs`, (ctx) => {
      requirePermission(ctx.session, 'system:read')
      recoverInterrupted(ctx.app)
      const status = ctx.query.get('status')
      const type = ctx.query.get('type')
      const trigger = ctx.query.get('trigger')
      const from = ctx.query.get('from')
      const to = ctx.query.get('to')
      const automation = ctx.query.get('automation')
      const q = (ctx.query.get('q') ?? '').trim().toUpperCase().slice(0, 20)
      const errors: FieldErrors = {}
      if (status !== null && !(RUN_STATUSES as readonly string[]).includes(status)) errors.status = 'invalid'
      if (type !== null && !findType(type)) errors.type = 'invalid'
      if (trigger !== null && trigger !== 'manual' && trigger !== 'schedule') errors.trigger = 'invalid'
      if (from !== null && !isDay(from)) errors.from = 'invalid'
      if (to !== null && !isDay(to)) errors.to = 'invalid'
      if (automation !== null && !AUTOMATION.test(automation)) errors.automation = 'invalid'
      if (q !== '' && !/^[A-Z0-9-]+$/.test(q)) errors.q = 'invalid'
      if (Object.keys(errors).length > 0) throw validationFailed(errors)
      const page = pageOf(ctx.query.get('page'))
      const where = `(? IS NULL OR r.status = ?) AND (? IS NULL OR r.type = ?) AND (? IS NULL OR r.trigger = ?) AND (? IS NULL OR r.started_at >= ?) AND (? IS NULL OR r.started_at < ?)
        AND (? IS NULL OR a.reference = ?) AND (? = '' OR r.reference LIKE ? OR a.reference LIKE ?)`
      const toExclusive = to === null ? null : new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
      const params = [status, status, type, type, trigger, trigger, from, from, toExclusive, toExclusive, automation, automation, q, `${q}%`, `${q}%`]
      const sql = { where }
      const total = ctx.app.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM automation_runs r JOIN automations a ON a.id = r.automation_id WHERE ${sql.where}`, params)?.n ?? 0
      const rows = ctx.app.db.all<RunRow & { a_reference: string; a_label: string | null }>(
        `SELECT r.*, a.reference AS a_reference, a.label AS a_label FROM automation_runs r JOIN automations a ON a.id = r.automation_id WHERE ${sql.where} ORDER BY r.started_at DESC, r.rowid DESC LIMIT ? OFFSET ?`,
        [...params, PAGE_SIZE, (page - 1) * PAGE_SIZE],
      )
      const emails = emailsOf(ctx.app.db)
      return json({ items: rows.map((row) => runSummary(row, emails, { reference: row.a_reference, label: row.a_label })), total, page, pageSize: PAGE_SIZE, now: iso(ctx.app.clock.now()) })
    }),

    admin('GET', `${base}/runs/:reference`, (ctx) => {
      const who = requirePermission(ctx.session, 'system:read')
      if (!RUN.test(ctx.params.reference)) throw notFound('The run')
      const run = getRun(ctx.app.db, ctx.params.reference)
      if (!run) throw notFound('The run')
      const automation = ctx.app.db.get<AutomationRow>('SELECT * FROM automations WHERE id = ?', [run.automation_id]) ?? null
      const view = runDetail(run, emailsOf(ctx.app.db), automation)
      // What the run found is shown only to a role that may read the data behind it. A run of a type the registry no longer has says nothing about whose data it was: it is hidden too.
      const type = findType(run.type)
      if (!type || !can(who.role, type.permission)) return json({ ...view, outcome: null, hidden: true })
      return json({ ...view, hidden: false })
    }),
  ]
}
