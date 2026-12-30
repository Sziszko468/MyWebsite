import type { AppContext, SessionInfo } from '../../context.ts'
import { HttpError } from '../../http/errors.ts'
import { iso, MINUTE } from '../../lib/time.ts'
import { can } from '../auth/permissions.ts'
import { businessZone } from '../analytics/service.ts'
import { CHECKS, LAST_EVALUATION, type CheckCtx } from './checks.ts'
import { acquireEvaluationLock, holdsEvaluationLock, releaseEvaluationLock, renewEvaluationLock } from './lock.ts'
import { isApprovalValid, pauseAfterFailures, requireManager } from './lifecycle.ts'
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
 * Three failed real runs in a row pause the automation. A scheduled slot is tried at most twice. A run left "running" by a crash is closed as failed (interrupted), never re-run, and a process that finishes such a run late cannot account for it (its update of the run changes no row, so the statistics, the failure count and the audit log are left as the recovery wrote them). A due slot that meets an automation with a run going waits (migration 0022) and runs later as its first attempt. One evaluation at a time across every process that uses the database: the lock is a lease in the database (lock.ts, migration 0023), renewed before every scheduled run.
 */

export const TIME_LIMIT_MS = 5_000
export const MAX_ATTEMPTS_PER_SLOT = 2
export const MAX_CONSECUTIVE_FAILURES = 3
export const MAX_RUNS_PER_EVALUATION = 20
/** Slots put off because a run of their automation was going: at most this many are kept per automation (the oldest), and at most this many are run per automation at an evaluation. */
export const MAX_PENDING_SLOTS = 3
export const MAX_PENDING_RUNS_PER_EVALUATION = 1
export const INTERRUPTED_AFTER_MS = 10 * MINUTE
export const RUN_RETENTION_DAYS = 180
export const MAX_RUNS_KEPT = 500

class TimeLimit extends Error {}

/** How deep in a run this process is: a run that would start another is refused. */
let depth = 0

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

/** Whether the account a run acts for may still do it, read from the database now: it can change while a check goes on (another process), so a check that makes changes asks again before each one. */
const stillPermitted = (app: AppContext, userId: string, type: AutomationType): boolean => {
  const user = app.db.get<{ role: 'admin' | 'editor'; status: string }>('SELECT role, status FROM admin_users WHERE id = ?', [userId])
  return user !== undefined && user.status === 'active' && can(user.role, 'system:write') && can(user.role, type.permission)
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
    stillPermitted: () => stillPermitted(app, actor.session.userId, type),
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
  // Only the process that moves the run out of "running" accounts for it (TASK 44.1). A process that was stalled for longer than INTERRUPTED_AFTER_MS may find its run already closed as
  // failed (interrupted) by another process's recovery: the conditional update then changes no row, and what this process learned (completed, failed) must not reach the automation's
  // statistics, the failure count, the pause rule or the audit log, because it would contradict the run's stored state. The run that is returned is read back from the database.
  let finalized = false
  app.db.transaction(() => {
    const updated = app.db.run('UPDATE automation_runs SET status = ?, reason = ?, outcome_json = ?, findings = ?, proposals = ?, finished_at = ?, duration_ms = ? WHERE id = ? AND status = \'running\'', [
      status,
      reason ?? (outcome && (outcome.outcome === 'unavailable' || outcome.outcome === 'insufficient_data') ? outcome.reason : null),
      outcome ? JSON.stringify(outcome) : null,
      outcome ? outcome.items.length : null,
      proposals,
      iso(finished),
      duration,
      id,
    ])
    if (updated.changes !== 1) return
    finalized = true
    if (!request.simulated) {
      if (status === 'completed') app.db.run('UPDATE automations SET last_run_at = ?, last_success_at = ?, consecutive_failures = 0 WHERE id = ?', [iso(finished), iso(finished), row.id])
      else app.db.run('UPDATE automations SET last_run_at = ?, consecutive_failures = consecutive_failures + 1 WHERE id = ?', [iso(finished), row.id])
      audit(app, request.requestedBy, 'automation.run', 'automation', row.reference, { run: reference, status, trigger: request.trigger, ...(reason ? { reason } : {}) })
    }
  })
  if (!finalized) app.log.warn('an automation run finished after another process had already closed it; its result was not recorded', { automation: row.reference, run: reference })
  if (finalized && !request.simulated && status === 'failed') {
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
  /** Slots waiting because a run of their automation was going (one run at a time), counted for the automations that were busy at this evaluation: they wait, durably, for a later evaluation, and nothing was written to the automation's runs, so they are neither failed nor lost. */
  deferred: number
  /** Slots that had been put off earlier and were run now (they are counted in ran, skipped or failed as well). */
  resumed: number
  /** Runs this evaluation started that another process had already closed as interrupted by the time they finished (the evaluation was stalled for longer than ten minutes): they are not counted in ran, skipped or failed, their result was not recorded, they are not failures of the automation and they are not run again. */
  interrupted: number
  missedSlots: number
  limited: boolean
  /** The evaluation lost its lock (its lease ran out and another evaluation may have taken over) and stopped early: what had already run is kept, nothing more was started, and the last-checked time was left to the evaluation that holds the lock. */
  lockLost: boolean
}

/** Is a run of this automation going now? A preview counts: the database allows one running run per automation. */
const isRunning = (app: AppContext, automationId: string): boolean => app.db.get("SELECT 1 AS running FROM automation_runs WHERE automation_id = ? AND status = 'running' LIMIT 1", [automationId]) !== undefined

/** The refusal `runAutomation` gives when another run of the same automation is going (not the refusal of a second evaluation, which has its own reason). */
const isBusy = (error: unknown): boolean => error instanceof HttpError && error.details?.reason === 'already_running'

const scheduleOf = (row: AutomationRow): Schedule => ({ kind: row.schedule_kind, time: row.schedule_time, weekday: row.schedule_weekday })

/**
 * What the rules say about one scheduled slot of an automation. It is `open` (still to be run) unless a real run of it completed, was skipped or is going, was cut short by a crash
 * (a run closed as interrupted settles its slot: it may have done part of its work, so the slot is not run again by itself, and it never counts as a failed attempt), or the slot has
 * failed `MAX_ATTEMPTS_PER_SLOT` times. `failures`: the failed attempts so far.
 */
function slotState(app: AppContext, automationId: string, slot: string): { open: boolean; failures: number } {
  const done = app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ? AND slot = ? AND trigger = 'schedule' AND simulated = 0 AND (status IN ('completed', 'skipped', 'running') OR (status = 'failed' AND reason = 'interrupted'))", [automationId, slot])?.n ?? 0
  const failures = app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ? AND slot = ? AND trigger = 'schedule' AND simulated = 0 AND status = 'failed'", [automationId, slot])?.n ?? 0
  return { open: done === 0 && failures < MAX_ATTEMPTS_PER_SLOT, failures }
}

// ---- slots put off because a run of their automation was going (TASK 43, migration 0022) -------------------------------------------------------

/** The slots of an automation that are waiting, oldest first. */
const waitingSlots = (app: AppContext, automationId: string): string[] => app.db.all<{ slot: string }>('SELECT slot FROM automation_pending_slots WHERE automation_id = ? ORDER BY slot', [automationId]).map((row) => row.slot)

/**
 * Drops the notes of this automation that no longer mean anything: a run of the slot exists (from then on the ordinary rules decide about retries, so a slot is never run twice
 * because of a note), the slot is from before the automation was switched on, or the configuration (type, parameters, schedule) is not the one the slot was put off under.
 */
function tidyWaiting(app: AppContext, row: AutomationRow): void {
  app.db.run(
    `DELETE FROM automation_pending_slots WHERE automation_id = ? AND (
       config_hash <> ?
       OR (? IS NOT NULL AND slot < ?)
       OR slot IN (SELECT slot FROM automation_runs WHERE automation_id = ? AND trigger = 'schedule' AND simulated = 0))`,
    [row.id, row.config_hash, row.active_since, row.active_since, row.id],
  )
}

/**
 * Notes that a due slot is waiting because a run of its automation was going. One statement: at most `MAX_PENDING_SLOTS` notes per automation, and the oldest are the ones kept (a
 * newer slot never takes the place of an older one). Returns whether the slot is waiting now; false when the limit kept it out, and then it is treated as before: only the latest slot is
 * looked at, and the earlier ones are counted as missed.
 */
function putOff(app: AppContext, row: AutomationRow, slot: string, now: Date): boolean {
  app.db.run(
    `INSERT OR IGNORE INTO automation_pending_slots (automation_id, slot, config_hash, deferred_at)
     SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM automation_pending_slots WHERE automation_id = ?) < ?`,
    [row.id, slot, row.config_hash, iso(now), row.id, MAX_PENDING_SLOTS],
  )
  return app.db.get('SELECT 1 AS waiting FROM automation_pending_slots WHERE automation_id = ? AND slot = ?', [row.id, slot]) !== undefined
}

/** A slot an automation owes at this evaluation: `failures` attempts failed so far, `waited`: it had been put off before. */
interface Owed {
  slot: string
  failures: number
  waited: boolean
}

/**
 * Starts the run of an owed slot as its next attempt (the first one for a slot that was put off: waiting uses up nothing). Null when it could not start because a run of the automation
 * was going, whether it was seen before the start or the database refused the second running run at the start. Nothing is written then.
 */
function startSlot(app: AppContext, row: AutomationRow, owed: Owed, schedule: Schedule, waiting: readonly string[]): { run: RunRow; missed: number } | null {
  if (isRunning(app, row.id)) return null
  const previous = app.db.get<{ slot: string }>("SELECT MAX(slot) AS slot FROM automation_runs WHERE automation_id = ? AND trigger = 'schedule' AND simulated = 0", [row.id])?.slot ?? null
  // Slots between the previous run and this one that were never looked at are missed. Those that are waiting are not: they are still to be run.
  const between = waiting.filter((slot) => slot < owed.slot && (previous === null || slot > previous)).length
  const missed = previous ? Math.max(0, slotsBetween(schedule, previous, owed.slot) - 1 - between) : 0
  const attempt = owed.failures + 1
  try {
    return { run: runAutomation(app, row.id, { trigger: 'schedule', simulated: false, idempotencyKey: `schedule:${owed.slot}:${attempt}`, slot: owed.slot, attempt, requestedBy: null }), missed }
  } catch (error) {
    // Another run got in between the look and the start: the same as seeing it before. The missed times are counted when the slot is run.
    if (isBusy(error)) return null
    throw error
  }
}

/** Looks at one automation. Returns false when the evaluation has to stop: its budget of runs is used up, or it no longer holds the evaluation lock. */
function evaluateOne(app: AppContext, row: AutomationRow, now: Date, zone: string, result: Evaluation, token: string): boolean {
  tidyWaiting(app, row)
  const schedule = scheduleOf(row)
  const latest = latestSlot(schedule, now, zone)
  if (latest === null || (row.active_since !== null && latest < row.active_since)) {
    result.notDue += 1
    return true
  }
  const waiting = waitingSlots(app, row.id)
  // First the oldest slot that was put off and is older than the latest (one at an evaluation, so a backlog is never run in one go), then the latest slot, as before.
  const owed: Owed[] = []
  for (const slot of waiting) {
    if (owed.length >= MAX_PENDING_RUNS_PER_EVALUATION || slot >= latest) break
    // The ordinary rules decide whether a slot is still to be run, whatever a note says.
    const waited = slotState(app, row.id, slot)
    if (waited.open) owed.push({ slot, failures: waited.failures, waited: true })
  }
  const state = slotState(app, row.id, latest)
  if (state.open) owed.push({ slot: latest, failures: state.failures, waited: waiting.includes(latest) })
  if (owed.length === 0) {
    result.notDue += 1
    return true
  }
  for (let index = 0; index < owed.length; index += 1) {
    if (result.ran + result.skipped + result.failed + result.interrupted >= MAX_RUNS_PER_EVALUATION) {
      result.limited = true
      return false
    }
    const item = owed[index]!
    // Before every scheduled run: is the lock still this evaluation's? (This also extends the lease.) If not, another evaluation may be running the same slots: start nothing more.
    if (!renewEvaluationLock(app, token)) {
      result.lockLost = true
      return false
    }
    const started = startSlot(app, row, item, schedule, waiting)
    if (started === null) {
      // One run at a time per automation: while one is going (a manual run, a preview) its due slots are put off, durably, and the automations after it are still looked at. Nothing is
      // written to its runs, so they are neither failed attempts nor used-up slots.
      for (const rest of owed.slice(index)) putOff(app, row, rest.slot, now)
      result.deferred += waitingSlots(app, row.id).length
      return true
    }
    result.missedSlots += started.missed
    if (item.waited) result.resumed += 1
    app.db.run('DELETE FROM automation_pending_slots WHERE automation_id = ? AND slot = ?', [row.id, item.slot])
    // A run that another process had already closed as interrupted (see runAutomation) is not a genuine failed attempt: it is counted on its own, not as ran, skipped or failed, and its
    // slot is settled (slotState), so it is not run again either.
    if (started.run.status === 'failed' && started.run.reason === 'interrupted') result.interrupted += 1
    else if (started.run.status === 'completed') result.ran += 1
    else if (started.run.status === 'failed') result.failed += 1
    else result.skipped += 1
    // A failed run may have paused the automation (three in a row): nothing more is run for it in this evaluation.
    if (getAutomationById(app.db, row.id)?.status !== 'active') return true
  }
  return true
}

/**
 * Looks at every active scheduled automation once and runs the slots it owes. The latest slot that has passed is run if it has not been dealt with; earlier missed slots are counted, not
 * run, except a slot that was put off because a run of its automation was going: that one stays waiting (durably) and is run as its first attempt at the next evaluation in which the
 * automation is free, before the latest slot, whatever newer slots have come by then. At most one waiting slot is run per automation per evaluation, and at most three are kept per automation
 * (the oldest). A slot that failed is tried again at a later evaluation, at most `MAX_ATTEMPTS_PER_SLOT` times in total, while it is still the latest; a slot whose run a crash cut short
 * (interrupted) is not tried again, and that run is not one of the attempts. An automation that has a run going is not run and not failed: the others are still looked at, and the evaluation as a
 * whole is only refused while another evaluation is going.
 *
 * "Another evaluation is going" means one in any process that uses this database (TASK 44): the lock is a lease in the database (lock.ts). The evaluation checks that it still holds it before
 * every scheduled run, and when it does not (the lease ran out and another evaluation may have taken over) it stops: what had already run is kept, nothing more is started, `lockLost` is set,
 * and the last-checked time is left alone. It always releases only its own lock, also when it throws.
 */
export function evaluateDue(app: AppContext, by: SessionInfo | null): Evaluation {
  // An evaluation asked for by a person is theirs to ask for only with the right to manage automations: the route checks it, and so does the service, so no other caller can start the runs of
  // every due automation without it. (The server's own evaluation, the daily maintenance, passes null.) Each run still acts as its automation's owner, whose rights are read again at its start.
  if (by) requireManager(by)
  const token = acquireEvaluationLock(app)
  if (token === null) throw new HttpError(409, 'conflict', 'Automations are being evaluated right now.', { details: { reason: 'already_evaluating' } })
  try {
    recoverInterrupted(app)
    // Notes of waiting slots are only kept for automations that are active and scheduled; a switched-off one is switched on later than its old slots.
    app.db.run("DELETE FROM automation_pending_slots WHERE automation_id IN (SELECT id FROM automations WHERE status <> 'active' OR schedule_kind = 'none')")
    const now = app.clock.now()
    const zone = businessZone(app)
    const result: Evaluation = { evaluatedAt: iso(now), zone, scheduled: 0, ran: 0, skipped: 0, failed: 0, notDue: 0, deferred: 0, resumed: 0, interrupted: 0, missedSlots: 0, limited: false, lockLost: false }
    const rows = app.db.all<AutomationRow>("SELECT * FROM automations WHERE status = 'active' AND schedule_kind <> 'none' ORDER BY created_at LIMIT 200")
    result.scheduled = rows.length
    for (const row of rows) if (!evaluateOne(app, row, now, zone, result, token)) break
    // The last-checked time is written only by the evaluation that still holds the lock, in the same transaction as the check (an evaluation that lost it must not overwrite a newer one's).
    const recorded = app.db.transaction(() => {
      if (result.lockLost || !holdsEvaluationLock(app, token)) return false
      app.db.run('INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by', [LAST_EVALUATION, iso(now), iso(now), by?.userId ?? null])
      return true
    })
    if (!recorded) result.lockLost = true
    if (by) audit(app, by, 'automation.evaluated', 'automation', null, { ran: result.ran, skipped: result.skipped, failed: result.failed, deferred: result.deferred, resumed: result.resumed, ...(result.interrupted > 0 ? { interrupted: result.interrupted } : {}), ...(result.lockLost ? { lockLost: true } : {}) })
    return result
  } finally {
    // Only this evaluation's own lock is released. A failure to release is not an error of the evaluation (the lease ends by itself).
    try {
      releaseEvaluationLock(app, token)
    } catch (error) {
      app.log.warn('the lock of the automation evaluation could not be released; it ends by itself', { error: error instanceof Error ? error.name : 'unknown' })
    }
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
