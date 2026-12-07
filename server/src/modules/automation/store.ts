import type { AppContext, SessionInfo } from '../../context.ts'
import type { Database } from '../../db/database.ts'
import { newId, newReference, sha256Hex } from '../../lib/crypto.ts'
import { iso } from '../../lib/time.ts'
import { audit } from '../system/audit.ts'
import type { ScheduleKind } from './schedule.ts'

/** The rows of the Automation Center (PROMPT 41, migration 0021) and the few statements every other file uses. */

export const STATUSES = ['draft', 'awaiting_approval', 'active', 'paused', 'disabled', 'cancelled'] as const
export type Status = (typeof STATUSES)[number]
export const RUN_STATUSES = ['running', 'completed', 'skipped', 'failed'] as const
export type RunStatus = (typeof RUN_STATUSES)[number]

export interface AutomationRow {
  id: string
  reference: string
  type: string
  label: string | null
  status: Status
  pause_reason: 'by_admin' | 'repeated_failures' | null
  version: number
  params_json: string
  config_hash: string
  schedule_kind: ScheduleKind
  schedule_time: string | null
  schedule_weekday: number | null
  approved_version: number | null
  approved_hash: string | null
  approved_by: string | null
  approved_at: string | null
  owner_id: string | null
  created_by: string | null
  active_since: string | null
  consecutive_failures: number
  last_run_at: string | null
  last_success_at: string | null
  created_at: string
  updated_at: string
}

export interface RunRow {
  id: string
  reference: string
  automation_id: string
  version: number
  config_hash: string
  type: string
  trigger: 'manual' | 'schedule'
  simulated: number
  slot: string | null
  attempt: number
  idempotency_key: string
  status: RunStatus
  reason: string | null
  outcome_json: string | null
  findings: number | null
  proposals: number | null
  requested_by: string | null
  acted_as: string | null
  started_at: string
  finished_at: string | null
  duration_ms: number | null
}

export interface EventRow {
  id: number
  automation_id: string
  kind: string
  from_status: string | null
  to_status: string | null
  version: number
  config_hash: string
  actor_type: 'admin' | 'server'
  actor_id: string | null
  detail: string | null
  at: string
}

/** Canonical JSON (sorted keys) of what an approval approves: the type, the parameters and the schedule. A different value is a different configuration. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`
  return JSON.stringify(value)
}

export const configHashOf = (config: { type: string; params: Record<string, unknown>; schedule: { kind: string; time: string | null; weekday: number | null } }): string => sha256Hex(canonical({ v: 1, ...config }))

export const getAutomation = (db: Database, reference: string): AutomationRow | undefined => db.get<AutomationRow>('SELECT * FROM automations WHERE reference = ?', [reference])
export const getAutomationById = (db: Database, id: string): AutomationRow | undefined => db.get<AutomationRow>('SELECT * FROM automations WHERE id = ?', [id])
export const getRun = (db: Database, reference: string): RunRow | undefined => db.get<RunRow>('SELECT * FROM automation_runs WHERE reference = ?', [reference])

function uniqueReference(db: Database, prefix: 'AUT' | 'RUN', table: 'automations' | 'automation_runs'): string {
  const sql = { table }
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const reference = newReference(prefix)
    if (!db.get(`SELECT 1 FROM ${sql.table} WHERE reference = ?`, [reference])) return reference
  }
  throw new Error('no free reference')
}

export const newAutomationIds = (db: Database) => ({ id: newId(), reference: uniqueReference(db, 'AUT', 'automations') })
export const newRunIds = (db: Database) => ({ id: newId(), reference: uniqueReference(db, 'RUN', 'automation_runs') })

/** One line of an automation's history, and the same line in the audit log. */
export function record(
  app: AppContext,
  row: Pick<AutomationRow, 'id' | 'reference' | 'version' | 'config_hash'>,
  event: { kind: string; from: Status | null; to: Status | null; actor: Pick<SessionInfo, 'userId'> | null; detail?: string | null },
): void {
  app.db.run(
    'INSERT INTO automation_events (automation_id, kind, from_status, to_status, version, config_hash, actor_type, actor_id, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [row.id, event.kind, event.from, event.to, row.version, row.config_hash, event.actor ? 'admin' : 'server', event.actor?.userId ?? null, event.detail ?? null, iso(app.clock.now())],
  )
  audit(app, event.actor, `automation.${event.kind}`, 'automation', row.reference, { from: event.from, to: event.to, version: row.version, ...(event.detail ? { detail: event.detail } : {}) })
}

export const historyOf = (db: Database, automationId: string, limit = 100): EventRow[] => db.all<EventRow>('SELECT * FROM automation_events WHERE automation_id = ? ORDER BY id DESC LIMIT ?', [automationId, limit])
