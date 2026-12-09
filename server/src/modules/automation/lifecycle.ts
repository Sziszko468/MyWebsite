import type { AppContext, SessionInfo } from '../../context.ts'
import { forbidden, HttpError, notFound, validationFailed, type FieldErrors } from '../../http/errors.ts'
import { cleanLine, length } from '../../lib/text.ts'
import { iso } from '../../lib/time.ts'
import { can } from '../auth/permissions.ts'
import { findType, needsApproval, readParams, type AutomationType } from './registry.ts'
import { readSchedule, type Schedule } from './schedule.ts'
import { configHashOf, getAutomation, getAutomationById, newAutomationIds, record, type AutomationRow, type Status } from './store.ts'

/**
 * An automation's life (PROMPT 41). Draft → (awaiting approval →) active; active ⇄ paused; anything → disabled or cancelled. Every move is a conditional update on the status and
 * the version the person saw (two screens cannot both win), and every move is a line in the automation's history and in the audit log.
 *
 * Approval is bound to the exact configuration: the version and the hash of the type, the parameters and the schedule. Changing any of them is a new version and withdraws the
 * approval; disabling withdraws it too, so nothing that was switched off can come back on by itself. Managing automations needs `system:write`; a type's own data permission is
 * needed as well to create, approve, enable or run it, and both are read again from the administrator's current role at every step.
 */

export const TRANSITIONS: Readonly<Record<Status, readonly Status[]>> = {
  draft: ['awaiting_approval', 'active', 'disabled', 'cancelled'],
  awaiting_approval: ['active', 'draft', 'disabled', 'cancelled'],
  active: ['paused', 'awaiting_approval', 'disabled', 'cancelled'],
  paused: ['active', 'awaiting_approval', 'disabled', 'cancelled'],
  disabled: ['active', 'awaiting_approval', 'cancelled'],
  cancelled: [],
}

export const canMove = (from: Status, to: Status): boolean => TRANSITIONS[from].includes(to)

export const changed = (reason: string, message: string) => new HttpError(409, 'conflict', message, { details: { reason } })

/** The administrator may manage automations, and the type's data. Read from the role stored now (the session is resolved per request). */
export function requireManager(session: SessionInfo | null, type?: AutomationType): SessionInfo {
  if (!session) throw new HttpError(401, 'unauthorized', 'Sign in to continue.')
  if (!can(session.role, 'system:write')) throw forbidden()
  if (type && !can(session.role, type.permission)) throw forbidden()
  return session
}

export interface ConfigInput {
  type: unknown
  label: unknown
  params: unknown
  schedule: unknown
}

export interface Config {
  type: AutomationType
  label: string | null
  params: Record<string, number | string>
  schedule: Schedule
}

/** The whole configuration, checked strictly against the registry: an unknown type, key or value is refused with the field it is about. */
export function readConfig(input: ConfigInput, fixedType?: string): Config {
  const errors: FieldErrors = {}
  // The type is a string that names a type of the registry, and nothing that merely reads like one when turned into text (a list with one name in it).
  const named = fixedType ?? input.type
  const type = typeof named === 'string' ? findType(named) : undefined
  if (!type) throw validationFailed({ type: 'invalid' })
  let label: string | null = null
  if (input.label !== undefined && input.label !== null && input.label !== '') {
    if (typeof input.label !== 'string') errors.label = 'invalid'
    else {
      // The platform's own cleaning of a line of text: no control characters, no invisible direction overrides.
      const clean = cleanLine(input.label)
      if (length(clean) > 80) errors.label = 'tooLong'
      else label = clean || null
    }
  }
  const params = readParams(type, input.params)
  if (!params.ok) Object.assign(errors, params.errors)
  const schedule = readSchedule(input.schedule)
  if (!schedule.ok) Object.assign(errors, schedule.errors)
  if (schedule.ok && schedule.schedule.kind !== 'none' && !type.schedulable) errors['schedule.kind'] = 'invalid'
  if (Object.keys(errors).length > 0 || !params.ok || !schedule.ok) throw validationFailed(errors)
  return { type, label, params: params.params, schedule: schedule.schedule }
}

const hashOf = (config: Config) => configHashOf({ type: config.type.id, params: config.params, schedule: { kind: config.schedule.kind, time: config.schedule.time, weekday: config.schedule.weekday } })

export function createAutomation(app: AppContext, session: SessionInfo, input: ConfigInput): AutomationRow {
  const probe = typeof input.type === 'string' ? findType(input.type) : undefined
  requireManager(session, probe)
  const config = readConfig(input)
  const now = iso(app.clock.now())
  const { id, reference } = newAutomationIds(app.db)
  const hash = hashOf(config)
  app.db.transaction(() => {
    app.db.run(
      `INSERT INTO automations (id, reference, type, label, status, version, params_json, config_hash, schedule_kind, schedule_time, schedule_weekday, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'draft', 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, reference, config.type.id, config.label, JSON.stringify(config.params), hash, config.schedule.kind, config.schedule.time, config.schedule.weekday, session.userId, now, now],
    )
    const row = getAutomationById(app.db, id)!
    record(app, row, { kind: 'created', from: null, to: 'draft', actor: session })
    record(app, row, { kind: 'validated', from: 'draft', to: 'draft', actor: session })
  })
  return getAutomationById(app.db, id)!
}

function load(app: AppContext, reference: string): AutomationRow {
  const row = getAutomation(app.db, reference)
  if (!row) throw notFound('The automation')
  return row
}

function typeOf(row: AutomationRow): AutomationType {
  const type = findType(row.type)
  if (!type) throw changed('unsupported_type', 'This automation\'s type is no longer supported; it can only be cancelled.')
  return type
}

/** Moves the status if it is still what the person saw. `set` adds columns to change in the same statement. */
function move(app: AppContext, row: AutomationRow, to: Status, expectedVersion: number, set: Record<string, string | number | null>, event: { kind: string; actor: SessionInfo | null; detail?: string }): AutomationRow {
  if (row.version !== expectedVersion) throw changed('version_changed', 'The automation was changed after you opened it. Look at it again.')
  if (row.status !== to && !canMove(row.status, to)) throw changed('invalid_transition', 'That is not possible from the automation\'s current state.')
  const now = iso(app.clock.now())
  const columns: Record<string, string | number | null> = { ...set, status: to, updated_at: now }
  const names = Object.keys(columns)
  // The column names come from this file only (the static SQL rule sees them through `sql`).
  const sql = { columns: names.map((name) => `${name} = ?`).join(', ') }
  return app.db.transaction(() => {
    const result = app.db.run(`UPDATE automations SET ${sql.columns} WHERE id = ? AND status = ? AND version = ?`, [...names.map((name) => columns[name] ?? null), row.id, row.status, row.version])
    if (result.changes !== 1) throw changed('state_changed', 'Someone else changed this automation at the same time. Look at it again.')
    const after = getAutomationById(app.db, row.id)!
    record(app, after, { kind: event.kind, from: row.status, to, actor: event.actor, detail: event.detail })
    return after
  })
}

const approvalValid = (row: AutomationRow): boolean => row.approved_hash === row.config_hash && row.approved_version === row.version

/** Edits the configuration: a new version. An approval of the old one no longer counts, so an automation that needs one goes back to waiting for it. */
export function editAutomation(app: AppContext, session: SessionInfo, reference: string, expectedVersion: number, input: ConfigInput): AutomationRow {
  const row = load(app, reference)
  const type = typeOf(row)
  requireManager(session, type)
  if (row.status === 'cancelled') throw changed('invalid_transition', 'A cancelled automation cannot be changed.')
  if (row.version !== expectedVersion) throw changed('version_changed', 'The automation was changed after you opened it. Look at it again.')
  const config = readConfig(input, row.type)
  const hash = hashOf(config)
  if (hash === row.config_hash && config.label === row.label) return row
  const now = iso(app.clock.now())
  const approvalNeeded = needsApproval(type) && hash !== row.config_hash
  const to: Status = approvalNeeded && (row.status === 'active' || row.status === 'paused') ? 'awaiting_approval' : row.status
  // The label is not part of what an approval approves (the hash covers the type, the parameters and the schedule). An approval that is valid for this version therefore stays valid for the
  // next one when only the label changes: without this a rename would leave an active automation whose approval no longer counts, that skips every run and cannot be approved again.
  const carryApproval = hash === row.config_hash && row.approved_hash !== null && approvalValid(row)
  return app.db.transaction(() => {
    const result = app.db.run(
      `UPDATE automations SET label = ?, params_json = ?, config_hash = ?, schedule_kind = ?, schedule_time = ?, schedule_weekday = ?, version = version + 1,
          approved_version = CASE WHEN ? = 1 THEN version + 1 ELSE approved_version END, status = ?, pause_reason = CASE WHEN ? = 'paused' THEN pause_reason ELSE NULL END, updated_at = ?
        WHERE id = ? AND version = ? AND status = ?`,
      [config.label, JSON.stringify(config.params), hash, config.schedule.kind, config.schedule.time, config.schedule.weekday, carryApproval ? 1 : 0, to, to, now, row.id, row.version, row.status],
    )
    if (result.changes !== 1) throw changed('state_changed', 'Someone else changed this automation at the same time. Look at it again.')
    const after = getAutomationById(app.db, row.id)!
    record(app, after, { kind: 'edited', from: row.status, to, actor: session })
    record(app, after, { kind: 'validated', from: to, to, actor: session })
    if (approvalNeeded && row.approved_hash !== null) record(app, after, { kind: 'approval_invalidated', from: to, to, actor: session, detail: 'configuration_changed' })
    return after
  })
}

/** Switching on: a read-only automation goes active; one that can do more asks for an approval of exactly this version first. Disabled ones come back the same way. */
export function activateAutomation(app: AppContext, session: SessionInfo, reference: string, expectedVersion: number): AutomationRow {
  const row = load(app, reference)
  const type = typeOf(row)
  requireManager(session, type)
  if (row.status !== 'draft' && row.status !== 'disabled') throw changed('invalid_transition', 'Only a draft or a disabled automation can be switched on.')
  const kind = row.status === 'disabled' ? 'enabled' : 'activated'
  if (needsApproval(type)) return move(app, row, 'awaiting_approval', expectedVersion, {}, { kind: 'approval_requested', actor: session })
  const now = iso(app.clock.now())
  return move(app, row, 'active', expectedVersion, { owner_id: session.userId, active_since: now, consecutive_failures: 0, pause_reason: null }, { kind, actor: session })
}

/** The approval of one exact configuration. The version and the hash the person reviewed must be the current ones. */
export function approveAutomation(app: AppContext, session: SessionInfo, reference: string, reviewed: { version: number; configHash: string }): AutomationRow {
  const row = load(app, reference)
  const type = typeOf(row)
  requireManager(session, type)
  if (row.status !== 'awaiting_approval') throw changed('invalid_transition', 'This automation is not waiting for an approval.')
  if (reviewed.version !== row.version || reviewed.configHash !== row.config_hash) throw changed('configuration_changed', 'The configuration changed after you reviewed it. Review it again before approving.')
  const now = iso(app.clock.now())
  const after = move(app, row, 'active', reviewed.version, { approved_version: row.version, approved_hash: row.config_hash, approved_by: session.userId, approved_at: now, owner_id: session.userId, active_since: now, consecutive_failures: 0, pause_reason: null }, { kind: 'approved', actor: session })
  return after
}

/** Back to a draft while it waits for an approval (the person changed their mind before approving). */
export function withdrawApproval(app: AppContext, session: SessionInfo, reference: string, expectedVersion: number): AutomationRow {
  const row = load(app, reference)
  requireManager(session)
  if (row.status !== 'awaiting_approval') throw changed('invalid_transition', 'This automation is not waiting for an approval.')
  return move(app, row, 'draft', expectedVersion, {}, { kind: 'approval_withdrawn', actor: session })
}

export function pauseAutomation(app: AppContext, session: SessionInfo, reference: string, expectedVersion: number): AutomationRow {
  const row = load(app, reference)
  requireManager(session)
  if (row.status !== 'active') throw changed('invalid_transition', 'Only an active automation can be paused.')
  return move(app, row, 'paused', expectedVersion, { pause_reason: 'by_admin' }, { kind: 'paused', actor: session, detail: 'by_admin' })
}

/** Resuming keeps the approval only if it still matches; otherwise it waits for a new one. */
export function resumeAutomation(app: AppContext, session: SessionInfo, reference: string, expectedVersion: number): AutomationRow {
  const row = load(app, reference)
  const type = typeOf(row)
  requireManager(session, type)
  if (row.status !== 'paused') throw changed('invalid_transition', 'Only a paused automation can be resumed.')
  if (needsApproval(type) && !approvalValid(row)) return move(app, row, 'awaiting_approval', expectedVersion, { pause_reason: null }, { kind: 'approval_requested', actor: session })
  const now = iso(app.clock.now())
  return move(app, row, 'active', expectedVersion, { pause_reason: null, consecutive_failures: 0, owner_id: session.userId, active_since: now }, { kind: 'resumed', actor: session })
}

/** Disabling keeps the history and withdraws any approval: switching it on again is a new decision. */
export function disableAutomation(app: AppContext, session: SessionInfo, reference: string, expectedVersion: number): AutomationRow {
  const row = load(app, reference)
  requireManager(session)
  if (row.status === 'disabled' || row.status === 'cancelled') throw changed('invalid_transition', 'This automation is already switched off.')
  return move(app, row, 'disabled', expectedVersion, { approved_version: null, approved_hash: null, approved_by: null, approved_at: null, pause_reason: null }, { kind: 'disabled', actor: session })
}

/** Cancelled is final: nothing runs it again; its runs and history stay. */
export function cancelAutomation(app: AppContext, session: SessionInfo, reference: string, expectedVersion: number): AutomationRow {
  const row = load(app, reference)
  requireManager(session)
  if (row.status === 'cancelled') throw changed('invalid_transition', 'This automation is already cancelled.')
  return move(app, row, 'cancelled', expectedVersion, { approved_version: null, approved_hash: null, approved_by: null, approved_at: null, pause_reason: null }, { kind: 'cancelled', actor: session })
}

/** The server's own move: three failed runs in a row pause the automation until a person resumes it. */
export function pauseAfterFailures(app: AppContext, row: AutomationRow): void {
  if (row.status !== 'active') return
  const now = iso(app.clock.now())
  const result = app.db.run("UPDATE automations SET status = 'paused', pause_reason = 'repeated_failures', updated_at = ? WHERE id = ? AND status = 'active'", [now, row.id])
  if (result.changes === 1) record(app, getAutomationById(app.db, row.id)!, { kind: 'auto_paused', from: 'active', to: 'paused', actor: null, detail: 'repeated_failures' })
}

export const isApprovalValid = approvalValid
