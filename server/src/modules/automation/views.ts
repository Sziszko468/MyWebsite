import type { Database } from '../../db/database.ts'
import { can, type Role } from '../auth/permissions.ts'
import { isApprovalValid } from './lifecycle.ts'
import type { CheckResult } from './redact.ts'
import { findType, needsApproval } from './registry.ts'
import { nextSlot, type Schedule } from './schedule.ts'
import type { AutomationRow, EventRow, RunRow } from './store.ts'

/**
 * What the Automation Center's API sends (PROMPT 41): the stored rows as the screen needs them, and nothing else. A run's outcome is the redacted one it was stored as; the
 * administrators are named by their sign-in address (the administration's own people, never customers). A type the code no longer knows is marked unsupported.
 */

export type Emails = Map<string, string>

export const emailsOf = (db: Database): Emails => new Map(db.all<{ id: string; email: string }>('SELECT id, email FROM admin_users').map((row) => [row.id, row.email]))
const person = (emails: Emails, id: string | null) => (id ? { id, email: emails.get(id) ?? null } : null)
export const scheduleOf = (row: AutomationRow): Schedule => ({ kind: row.schedule_kind, time: row.schedule_time, weekday: row.schedule_weekday })

const params = (row: AutomationRow): Record<string, unknown> => {
  try {
    return JSON.parse(row.params_json) as Record<string, unknown>
  } catch {
    return {}
  }
}

export function automationSummary(row: AutomationRow, emails: Emails, now: Date, zone: string, lastRun: RunRow | null) {
  const type = findType(row.type)
  return {
    reference: row.reference,
    type: row.type,
    supported: Boolean(type),
    category: type?.category ?? null,
    executionClass: type?.executionClass ?? null,
    label: row.label,
    status: row.status,
    pauseReason: row.pause_reason,
    version: row.version,
    schedule: scheduleOf(row),
    nextDue: row.status === 'active' ? nextSlot(scheduleOf(row), now, zone) : null,
    lastRun: lastRun ? { reference: lastRun.reference, status: lastRun.status, reason: lastRun.reason, startedAt: lastRun.started_at, durationMs: lastRun.duration_ms, simulated: lastRun.simulated === 1 } : null,
    lastRunAt: row.last_run_at,
    lastSuccessAt: row.last_success_at,
    consecutiveFailures: row.consecutive_failures,
    owner: person(emails, row.owner_id),
    updatedAt: row.updated_at,
  }
}

export function automationDetail(row: AutomationRow, emails: Emails, now: Date, zone: string, lastRun: RunRow | null, history: EventRow[], runs: RunRow[], role: Role) {
  const type = findType(row.type)
  const manage = can(role, 'system:write') && (type ? can(role, type.permission) : false)
  const s = row.status
  return {
    ...automationSummary(row, emails, now, zone, lastRun),
    params: params(row),
    configHash: row.config_hash,
    needsApproval: type ? needsApproval(type) : false,
    approval: row.approved_hash ? { version: row.approved_version, configHash: row.approved_hash, by: person(emails, row.approved_by), at: row.approved_at, valid: isApprovalValid(row) } : null,
    createdBy: person(emails, row.created_by),
    createdAt: row.created_at,
    activeSince: row.active_since,
    permission: type?.permission ?? null,
    effects: type?.effects ?? [],
    requires: type?.requires ?? null,
    abilities: {
      edit: manage && s !== 'cancelled',
      activate: manage && (s === 'draft' || s === 'disabled'),
      approve: manage && s === 'awaiting_approval',
      withdraw: manage && s === 'awaiting_approval',
      pause: manage && s === 'active',
      resume: manage && s === 'paused',
      disable: manage && s !== 'disabled' && s !== 'cancelled',
      cancel: manage && s !== 'cancelled',
      run: manage && s === 'active',
      preview: manage && s !== 'cancelled' && Boolean(type),
    },
    history: history.map((event) => ({ kind: event.kind, from: event.from_status, to: event.to_status, version: event.version, configHash: event.config_hash, actor: event.actor_type === 'server' ? null : person(emails, event.actor_id), actorType: event.actor_type, detail: event.detail, at: event.at })),
    runs: runs.map((run) => runSummary(run, emails, row)),
  }
}

export function runSummary(run: RunRow, emails: Emails, automation: Pick<AutomationRow, 'reference' | 'label'> | null) {
  return {
    reference: run.reference,
    automation: automation ? { reference: automation.reference, label: automation.label } : null,
    type: run.type,
    trigger: run.trigger,
    simulated: run.simulated === 1,
    status: run.status,
    reason: run.reason,
    findings: run.findings,
    proposals: run.proposals,
    startedAt: run.started_at,
    finishedAt: run.finished_at,
    durationMs: run.duration_ms,
    requestedBy: person(emails, run.requested_by),
  }
}

export function runDetail(run: RunRow, emails: Emails, automation: AutomationRow | null) {
  let outcome: CheckResult | null = null
  try {
    outcome = run.outcome_json ? (JSON.parse(run.outcome_json) as CheckResult) : null
  } catch {
    outcome = null
  }
  return {
    ...runSummary(run, emails, automation),
    outcome,
    diagnostics: {
      version: run.version,
      configHash: run.config_hash,
      slot: run.slot,
      attempt: run.attempt,
      idempotencyKey: run.idempotency_key.startsWith('manual:') ? 'manual' : run.idempotency_key,
      actedAs: person(emails, run.acted_as),
      automationVersionNow: automation?.version ?? null,
    },
  }
}
