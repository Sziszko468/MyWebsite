import { get, post, put } from './client'

/**
 * The Automation Center's endpoints (`/api/admin/automation-center`, server/src/modules/automation, PROMPT 41). The screen shows what the server sends and sends back the administrator's
 * decisions; the server checks the role, the version and, for an approval, the exact configuration again every time. Nothing here decides what may run.
 */

export const AUTOMATION_STATUSES = ['draft', 'awaiting_approval', 'active', 'paused', 'disabled', 'cancelled'] as const
export type AutomationStatus = (typeof AUTOMATION_STATUSES)[number]

export const RUN_STATUSES = ['running', 'completed', 'skipped', 'failed'] as const
export type RunStatus = (typeof RUN_STATUSES)[number]

export const TRIGGERS = ['manual', 'schedule'] as const
export type Trigger = (typeof TRIGGERS)[number]

export type Category = 'business' | 'analytics' | 'reminder' | 'proposal'
export type ExecutionClass = 'read_only' | 'proposal'
export type ScheduleKind = 'none' | 'daily' | 'weekly'

export type ParamSpec = { kind: 'int'; min: number; max: number; default: number } | { kind: 'choice'; options: string[]; default: string }

export interface TypeEntry {
  id: string
  category: Category
  executionClass: ExecutionClass
  permission: string
  effects: Array<'report' | 'proposal'>
  needsApproval: boolean
  requires: 'analytics_collection' | 'ai_automation' | null
  params: Record<string, ParamSpec>
  schedulable: boolean
  /** The signed-in administrator may create, approve and run it. */
  permitted: boolean
}

export interface CenterConfig {
  types: TypeEntry[]
  unsupported: string[]
  canManage: boolean
  zone: string
  lastEvaluation: string | null
  switches: { aiAutomation: boolean; analyticsCollection: boolean }
  limits: { timeLimitMs: number; attemptsPerSlot: number; failuresBeforePause: number; runRetentionDays: number }
  scheduling: 'maintenance_and_on_request'
}

export interface Schedule {
  kind: ScheduleKind
  time: string | null
  weekday: number | null
}

export interface Person {
  id: string
  email: string | null
}

export interface LastRun {
  reference: string
  status: RunStatus
  reason: string | null
  startedAt: string
  durationMs: number | null
  simulated: boolean
}

export interface AutomationSummary {
  reference: string
  type: string
  supported: boolean
  category: Category | null
  executionClass: ExecutionClass | null
  label: string | null
  status: AutomationStatus
  pauseReason: 'by_admin' | 'repeated_failures' | null
  version: number
  schedule: Schedule
  nextDue: string | null
  lastRun: LastRun | null
  lastRunAt: string | null
  lastSuccessAt: string | null
  consecutiveFailures: number
  owner: Person | null
  updatedAt: string
}

export interface Abilities {
  edit: boolean
  activate: boolean
  approve: boolean
  withdraw: boolean
  pause: boolean
  resume: boolean
  disable: boolean
  cancel: boolean
  run: boolean
  preview: boolean
}

export interface HistoryEvent {
  kind: string
  from: AutomationStatus | null
  to: AutomationStatus | null
  version: number
  configHash: string
  actor: Person | null
  actorType: 'admin' | 'server'
  detail: string | null
  at: string
}

export interface RunSummary {
  reference: string
  automation: { reference: string; label: string | null } | null
  type: string
  trigger: Trigger
  simulated: boolean
  status: RunStatus
  reason: string | null
  findings: number | null
  proposals: number | null
  startedAt: string
  finishedAt: string | null
  durationMs: number | null
  requestedBy: Person | null
}

export interface AutomationDetail extends AutomationSummary {
  params: Record<string, number | string>
  configHash: string
  needsApproval: boolean
  approval: { version: number; configHash: string; by: Person | null; at: string; valid: boolean } | null
  createdBy: Person | null
  createdAt: string
  activeSince: string | null
  permission: string | null
  effects: Array<'report' | 'proposal'>
  requires: TypeEntry['requires']
  abilities: Abilities
  history: HistoryEvent[]
  runs: RunSummary[]
}

export type Outcome = 'findings' | 'nothing_found' | 'insufficient_data' | 'unavailable' | 'proposals_created' | 'would_propose'

export interface OutcomeItem {
  kind: string
  reference: string | null
  date: string | null
  severity: 'high' | 'medium' | 'low' | null
  path: string | null
  value: number | null
  page: string | null
}

export interface RunDetail extends RunSummary {
  outcome: { outcome: Outcome; reason: string | null; items: OutcomeItem[]; facts: Record<string, number | string | boolean | null> } | null
  /** The administrator's role may not read the data behind this type: the findings are not sent. */
  hidden: boolean
  diagnostics: { version: number; configHash: string; slot: string | null; attempt: number; idempotencyKey: string; actedAs: Person | null; automationVersionNow: number | null }
}

export interface Overview {
  counts: Record<AutomationStatus, number>
  failing: number
  pendingApprovals: { automations: number; proposals: number }
  upcoming: AutomationSummary[]
  attention: AutomationSummary[]
  recentFailedRuns: RunSummary[]
  /** Due times waiting for the next check because a run of their automation was going. */
  waitingSlots: number
  lastEvaluation: string | null
  zone: string
}

export interface Evaluation {
  evaluatedAt: string
  zone: string
  scheduled: number
  ran: number
  skipped: number
  failed: number
  notDue: number
  /** Due automations left for the next check because a run of theirs was going. */
  deferred: number
  /** Times that had been put off earlier and were run now. */
  resumed: number
  /** Runs that another check had already closed as interrupted when they finished: their result was not recorded. */
  interrupted: number
  missedSlots: number
  limited: boolean
  /** The check lost its lock to another check and stopped early: what had run is kept. */
  lockLost: boolean
}

export interface Page<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

export interface AutomationQuery {
  status?: string
  type?: string
  q?: string
  page?: number
}

export interface RunQuery {
  status?: string
  type?: string
  trigger?: string
  from?: string
  to?: string
  automation?: string
  q?: string
  page?: number
}

export interface ConfigBody {
  label?: string | null
  params?: Record<string, number | string>
  schedule?: Schedule | { kind: 'none' }
}

export const LIFECYCLE_STEPS = ['activate', 'withdraw', 'pause', 'resume', 'disable', 'cancel'] as const
export type LifecycleStep = (typeof LIFECYCLE_STEPS)[number]

const BASE = '/api/admin/automation-center'
const one = (reference: string, tail = '') => `${BASE}/automations/${encodeURIComponent(reference)}${tail}`
const clean = <T extends object>(query: T) => Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined && value !== '')) as Record<string, string | number>

export const automationCenter = {
  config: (signal?: AbortSignal) => get<CenterConfig>(`${BASE}/config`, { signal }).then((answer) => answer.data),
  overview: (signal?: AbortSignal) => get<Overview>(`${BASE}/overview`, { signal }).then((answer) => answer.data),
  list: (query: AutomationQuery, signal?: AbortSignal) => get<Page<AutomationSummary>>(`${BASE}/automations`, { query: clean(query), signal }).then((answer) => answer.data),
  detail: (reference: string, signal?: AbortSignal) => get<AutomationDetail>(one(reference), { signal }).then((answer) => answer.data),
  create: (body: ConfigBody & { type: string }) => post<AutomationDetail>(`${BASE}/automations`, body).then((answer) => answer.data),
  edit: (reference: string, body: ConfigBody & { version: number }) => put<AutomationDetail>(one(reference), body).then((answer) => answer.data),
  step: (reference: string, step: LifecycleStep, version: number) => post<AutomationDetail>(one(reference, `/${step}`), { version }).then((answer) => answer.data),
  /** The approval of what was on the screen: its version and configuration hash, and the person's explicit confirmation. */
  approve: (reference: string, reviewed: { version: number; configHash: string }) => post<AutomationDetail>(one(reference, '/approve'), { ...reviewed, confirm: true }).then((answer) => answer.data),
  run: (reference: string, body: { idempotencyKey: string; simulated: boolean }) => post<RunDetail>(one(reference, '/run'), body).then((answer) => answer.data),
  evaluate: () => post<Evaluation>(`${BASE}/evaluate`, {}).then((answer) => answer.data),
  runs: (query: RunQuery, signal?: AbortSignal) => get<Page<RunSummary>>(`${BASE}/runs`, { query: clean(query), signal }).then((answer) => answer.data),
  runDetail: (reference: string, signal?: AbortSignal) => get<RunDetail>(`${BASE}/runs/${encodeURIComponent(reference)}`, { signal }).then((answer) => answer.data),
}

/** A key for ONE press of "Run now" or "Preview": the same key again is the same run (a double click, a retried request). */
export function newRunKey(): string {
  const random = globalThis.crypto
  if (typeof random?.randomUUID === 'function') return random.randomUUID()
  const bytes = new Uint8Array(16)
  random.getRandomValues(bytes)
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}
