import type { AppContext, SessionInfo } from '../../context.ts'
import { HttpError } from '../../http/errors.ts'
import { iso, MINUTE } from '../../lib/time.ts'
import { can } from '../auth/permissions.ts'
import { businessZone } from '../analytics/service.ts'
import { CHECKS, LAST_EVALUATION, type CheckCtx } from './checks.ts'
import { isApprovalValid, pauseAfterFailures } from './lifecycle.ts'
import { redact, type CheckResult } from './redact.ts'
import { findType, type AutomationType } from './registry.ts'
import { latestSlot, slotsBetween, type Schedule } from './schedule.ts'
import { getAutomationById, getRun, newRunIds, type AutomationRow, type RunRow } from './store.ts'
import { audit } from '../system/audit.ts'

/**
 * Running automations (PROMPT 41). There is no scheduler process in this platform: a run happens when a person presses "Run now" or "Preview", or when automations are
 * evaluated, which the daily maintenance does and an administrator can ask for ("Check what is due now"). Every run:
 *   - has an idempotency key (the same request twice is one run; a schedule slot and its attempt are one key);
 *   - is alone: the database allows one running run per automation, and a run never starts another (no recursion);
 *   - re-reads the permissions of the administrator it acts for, and the approval of the exact configuration when the type needs one;
 *   - has a time budget, checked between the steps of its check; results are stored in one statement at the end, so a read-only run that fails leaves nothing half-written;
 *   - keeps only what redact.ts allows.
 * Three failed real runs in a row pause the automation. A scheduled slot is tried at most twice. A run left "running" by a crash is closed as failed (interrupted), never re-run.
 */

export const TIME_LIMIT_MS = 5_000
export const MAX_ATTEMPTS_PER_SLOT = 2
export const MAX_CONSECUTIVE_FAILURES = 3
export const MAX_RUNS_PER_EVALUATION = 20
export const INTERRUPTED_AFTER_MS = 10 * MINUTE
export const RUN_RETENTION_DAYS = 180
export const MAX_RUNS_KEPT = 500

class TimeLimit extends Error {}

/** How deep in a run this process is: a run that would start another is refused. */
let depth = 0
/** One evaluation at a time in this process. */
let evaluating = false

export interface RunRequest {
  trigger: 'manual' | 'schedule'
  simulated: boolean
  idempotencyKey: string
  slot: string | null
  attempt: number
  /** The administrator who asked (manual), or null (schedule: the automation's owner acts). */
  requestedBy: SessionInfo | null
}

interface Actor {
  session: SessionInfo
}

/** The administrator a run acts for, as stored now: an active account whose role may manage automations and read the type's data. */
function actorOf(app: AppContext, row: AutomationRow, request: RunRequest, type: AutomationType): Actor | { refused: string } {
  const id = request.requestedBy?.userId ?? row.owner_id
  if (!id) return { refused: 'owner_missing' }
  const user = app.db.get<{ id: string; email: string; role: 'admin' | 'editor'; status: string }>('SELECT id, email, role, status FROM admin_users WHERE id = ?', [id])
  if (!user || user.status !== 'active') return { refused: 'owner_missing' }
  if (!can(user.role, 'system:write') || !can(user.role, type.permission)) return { refused: 'permission_lost' }
  return { session: { userId: user.id, email: user.email, role: user.role, csrfToken: '', tokenHash: request.requestedBy?.tokenHash ?? '' } }
}

const parseParams = (row: AutomationRow): Record<string, number | string> => {
  try {
    const value = JSON.parse(row.params_json) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, number | string>) : {}
  } catch {
    return {}
  }
}

/** Records a run that did not run its check, with the reason. */
function skip(app: AppContext, row: AutomationRow, request: RunRequest, reason: string, actedAs: string | null): RunRow {
  const now = iso(app.clock.now())
  const { id, reference } = newRunIds(app.db)
  const inserted = app.db.run(
    `INSERT OR IGNORE INTO automation_runs (id, reference, automation_id, version, config_hash, type, trigger, simulated, slot, attempt, idempotency_key, status, reason, requested_by, acted_as, started_at, finished_at, duration_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'skipped', ?, ?, ?, ?, ?, 0)`,
    [id, reference, row.id, row.version, row.config_hash, row.type, request.trigger, request.simulated ? 1 : 0, request.slot, request.attempt, request.idempotencyKey, reason, request.requestedBy?.userId ?? null, actedAs, now, now],
  )
  if (inserted.changes === 0) return app.db.get<RunRow>('SELECT * FROM automation_runs WHERE automation_id = ? AND idempotency_key = ?', [row.id, request.idempotencyKey])!
  if (!request.simulated) audit(app, request.requestedBy, 'automation.run_skipped', 'automation', row.reference, { run: reference, reason })
  return getRun(app.db, reference)!
}

/** Runs one automation once. Returns the run (an existing one for a repeated idempotency key). */
export function runAutomation(app: AppContext, automationId: string, request: RunRequest): RunRow {
  const row = getAutomationById(app.db, automationId)
  if (!row) throw new HttpError(404, 'not_found', 'The automation was not found.')
  const existing = app.db.get<RunRow>('SELECT * FROM automation_runs WHERE automation_id = ? AND idempotency_key = ?', [row.id, request.idempotencyKey])
  if (existing) return existing
  if (depth > 0) return skip(app, row, request, 'nested_run', null)
  const type = findType(row.type)
  if (!type || !CHECKS[type.id]) return skip(app, row, request, 'unsupported_type', null)
  if (row.status === 'cancelled') return skip(app, row, request, 'cancelled', null)
  if (!request.simulated) {
    if (row.status === 'paused') return skip(app, row, request, 'paused', null)
    if (row.status === 'disabled') return skip(app, row, request, 'disabled', null)
    if (row.status !== 'active') return skip(app, row, request, 'not_active', null)
    if (type.executionClass !== 'read_only' && !isApprovalValid(row)) return skip(app, row, request, 'approval_not_valid', null)
  }
  const actor = actorOf(app, row, request, type)
  if ('refused' in actor) return skip(app, row, request, actor.refused, null)
  if (!request.simulated && type.requires === 'ai_automation' && !app.config.ai.automation.enabled) return skip(app, row, request, 'ai_automation_off', actor.session.userId)

  const started = app.clock.now()
  const startedMs = performance.now()
  const { id, reference } = newRunIds(app.db)
  try {
    app.db.run(
      `INSERT INTO automation_runs (id, reference, automation_id, version, config_hash, type, trigger, simulated, slot, attempt, idempotency_key, status, requested_by, acted_as, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)`,
      [id, reference, row.id, row.version, row.config_hash, row.type, request.trigger, request.simulated ? 1 : 0, request.slot, request.attempt, request.idempotencyKey, request.requestedBy?.userId ?? null, actor.session.userId, iso(started)],
    )
  } catch (error) {
    // Another run of the same automation is going (or the same key arrived at the same moment).
    const same = app.db.get<RunRow>('SELECT * FROM automation_runs WHERE automation_id = ? AND idempotency_key = ?', [row.id, request.idempotencyKey])
    if (same) return same
    if (error instanceof Error && /UNIQUE/i.test(error.message)) throw new HttpError(409, 'conflict', 'This automation is already running.', { details: { reason: 'already_running' } })
    throw error
  }

  const ctx: CheckCtx = {
    app,
    actor: actor.session,
    now: started,
    zone: businessZone(app),
    params: parseParams(row),
    simulated: request.simulated,
    automationRef: row.reference,
    checkTime: () => {
      if (performance.now() - startedMs > TIME_LIMIT_MS) throw new TimeLimit()
    },
  }
  let status: 'completed' | 'failed' = 'completed'
  let reason: string | null = null
  let outcome: CheckResult | null = null
  depth += 1
  try {
    outcome = redact(CHECKS[type.id]!(ctx))
  } catch (error) {
    status = 'failed'
    reason = error instanceof TimeLimit ? 'time_limit' : 'internal_error'
    if (!(error instanceof TimeLimit)) app.log.warn('an automation run failed', { automation: row.reference, run: reference, error: error instanceof Error ? error.name : 'unknown' })
  } finally {
    depth -= 1
  }
  const finished = app.clock.now()
  const duration = Math.max(0, Math.round(performance.now() - startedMs))
  const proposals = outcome ? outcome.items.filter((item) => item.kind === 'proposal_created').length : null
  app.db.transaction(() => {
    app.db.run('UPDATE automation_runs SET status = ?, reason = ?, outcome_json = ?, findings = ?, proposals = ?, finished_at = ?, duration_ms = ? WHERE id = ? AND status = \'running\'', [
      status,
      reason ?? (outcome && (outcome.outcome === 'unavailable' || outcome.outcome === 'insufficient_data') ? outcome.reason : null),
      outcome ? JSON.stringify(outcome) : null,
      outcome ? outcome.items.length : null,
      proposals,
      iso(finished),
      duration,
      id,
    ])
    if (!request.simulated) {
      if (status === 'completed') app.db.run('UPDATE automations SET last_run_at = ?, last_success_at = ?, consecutive_failures = 0 WHERE id = ?', [iso(finished), iso(finished), row.id])
      else app.db.run('UPDATE automations SET last_run_at = ?, consecutive_failures = consecutive_failures + 1 WHERE id = ?', [iso(finished), row.id])
      audit(app, request.requestedBy, 'automation.run', 'automation', row.reference, { run: reference, status, trigger: request.trigger, ...(reason ? { reason } : {}) })
    }
  })
  if (!request.simulated && status === 'failed') {
    const after = getAutomationById(app.db, row.id)!
    if (after.consecutive_failures >= MAX_CONSECUTIVE_FAILURES) pauseAfterFailures(app, after)
  }
  return getRun(app.db, reference)!
}

/** Runs left "running" by a crash or a killed process: closed as failed, never run again by themselves. */
export function recoverInterrupted(app: AppContext): number {
  const before = iso(new Date(app.clock.now().getTime() - INTERRUPTED_AFTER_MS))
  return app.db.run("UPDATE automation_runs SET status = 'failed', reason = 'interrupted', finished_at = ? WHERE status = 'running' AND started_at < ?", [iso(app.clock.now()), before]).changes
}

export interface Evaluation {
  evaluatedAt: string
  zone: string
  scheduled: number
  ran: number
  skipped: number
  failed: number
  notDue: number
  /** Due automations left for the next evaluation because a run of theirs was going (one run at a time): nothing was written for them, so they are neither failed nor lost. */
  deferred: number
  missedSlots: number
  limited: boolean
}

/** Is a run of this automation going now? A preview counts: the database allows one running run per automation. */
const isRunning = (app: AppContext, automationId: string): boolean => app.db.get("SELECT 1 AS running FROM automation_runs WHERE automation_id = ? AND status = 'running' LIMIT 1", [automationId]) !== undefined

/** The refusal `runAutomation` gives when another run of the same automation is going (not the refusal of a second evaluation, which has its own reason). */
const isBusy = (error: unknown): boolean => error instanceof HttpError && error.details?.reason === 'already_running'

const scheduleOf = (row: AutomationRow): Schedule => ({ kind: row.schedule_kind, time: row.schedule_time, weekday: row.schedule_weekday })

/**
 * Looks at every active scheduled automation once and runs those whose latest slot has passed and has not been dealt with. Earlier missed slots are counted, not run. A slot that
 * failed is tried again at a later evaluation, at most `MAX_ATTEMPTS_PER_SLOT` times; a slot whose run a crash cut short (interrupted) is not tried again, and that run is not
 * one of the attempts. An automation that already has a run going (one at a time) is deferred to the next evaluation, with nothing written for it: the other automations are still
 * looked at, and the evaluation as a whole is only refused while another evaluation is going.
 */
export function evaluateDue(app: AppContext, by: SessionInfo | null): Evaluation {
  if (evaluating) throw new HttpError(409, 'conflict', 'Automations are being evaluated right now.', { details: { reason: 'already_evaluating' } })
  evaluating = true
  try {
    recoverInterrupted(app)
    const now = app.clock.now()
    const zone = businessZone(app)
    const result: Evaluation = { evaluatedAt: iso(now), zone, scheduled: 0, ran: 0, skipped: 0, failed: 0, notDue: 0, deferred: 0, missedSlots: 0, limited: false }
    const rows = app.db.all<AutomationRow>("SELECT * FROM automations WHERE status = 'active' AND schedule_kind <> 'none' ORDER BY created_at LIMIT 200")
    result.scheduled = rows.length
    for (const row of rows) {
      const slot = latestSlot(scheduleOf(row), now, zone)
      if (slot === null || (row.active_since !== null && slot < row.active_since)) {
        result.notDue += 1
        continue
      }
      // A run closed as interrupted settles its slot: it may have done part of its work, so the slot is not run again by itself (and so it never counts as a failed attempt below).
      const done = app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ? AND slot = ? AND trigger = 'schedule' AND simulated = 0 AND (status IN ('completed', 'skipped', 'running') OR (status = 'failed' AND reason = 'interrupted'))", [row.id, slot])?.n ?? 0
      const failures = app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ? AND slot = ? AND trigger = 'schedule' AND simulated = 0 AND status = 'failed'", [row.id, slot])?.n ?? 0
      if (done > 0 || failures >= MAX_ATTEMPTS_PER_SLOT) {
        result.notDue += 1
        continue
      }
      if (result.ran + result.skipped + result.failed >= MAX_RUNS_PER_EVALUATION) {
        result.limited = true
        break
      }
      // One run at a time per automation: while one is going (a manual run, a preview) the slot is left for the next evaluation. Nothing is written for it, so it is neither a failed
      // attempt nor a lost slot, and the automations after it are still looked at.
      if (isRunning(app, row.id)) {
        result.deferred += 1
        continue
      }
      const previous = app.db.get<{ slot: string }>("SELECT MAX(slot) AS slot FROM automation_runs WHERE automation_id = ? AND trigger = 'schedule' AND simulated = 0", [row.id])?.slot ?? null
      const missed = previous ? Math.max(0, slotsBetween(scheduleOf(row), previous, slot) - 1) : 0
      const attempt = failures + 1
      let run: RunRow
      try {
        run = runAutomation(app, row.id, { trigger: 'schedule', simulated: false, idempotencyKey: `schedule:${slot}:${attempt}`, slot, attempt, requestedBy: null })
      } catch (error) {
        // Another run got in between the look above and the start (the database refuses a second one): the same, and the missed times are counted when the slot is run.
        if (isBusy(error)) {
          result.deferred += 1
          continue
        }
        throw error
      }
      result.missedSlots += missed
      if (run.status === 'completed') result.ran += 1
      else if (run.status === 'failed') result.failed += 1
      else result.skipped += 1
    }
    app.db.run('INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by', [LAST_EVALUATION, iso(now), iso(now), by?.userId ?? null])
    if (by) audit(app, by, 'automation.evaluated', 'automation', null, { ran: result.ran, skipped: result.skipped, failed: result.failed, deferred: result.deferred })
    return result
  } finally {
    evaluating = false
  }
}

/** Bounded history: runs older than the retention are deleted (the latest real run of each automation stays), and no automation keeps more than `MAX_RUNS_KEPT`. */
export function purgeRuns(app: AppContext): number {
  const cutoff = iso(new Date(app.clock.now().getTime() - RUN_RETENTION_DAYS * 86_400_000))
  let removed = app.db.run(
    `DELETE FROM automation_runs WHERE started_at < ? AND status <> 'running'
       AND id NOT IN (SELECT r.id FROM automation_runs r WHERE r.simulated = 0 AND r.started_at = (SELECT MAX(x.started_at) FROM automation_runs x WHERE x.automation_id = r.automation_id AND x.simulated = 0))`,
    [cutoff],
  ).changes
  removed += app.db.run(
    `DELETE FROM automation_runs WHERE status <> 'running' AND id IN (
       SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY automation_id ORDER BY started_at DESC) AS position FROM automation_runs) WHERE position > ?)`,
    [MAX_RUNS_KEPT],
  ).changes
  return removed
}
