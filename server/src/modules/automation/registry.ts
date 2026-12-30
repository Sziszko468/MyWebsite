import type { Permission } from '../auth/permissions.ts'

/**
 * The automations the platform can run (PROMPT 41): a closed list written in code. An administrator chooses a type and its few parameters; nothing an administrator, a visitor
 * or a model types can become a query, a script or an instruction. Every type says what it reads, whose permission that needs, what it may do (only `report`, or `proposal`:
 * create a PROMPT 33 proposal that a person must still approve), and therefore whether switching it on needs an approval.
 *
 * What stays out on purpose (UNSUPPORTED, shown in the catalogue): sending anything to a customer, deciding about a quotation, money, deleting data, roles, publishing, settings,
 * external calls. A type that could do one of these does not exist here, and a test keeps it so.
 */

export const CATEGORIES = ['business', 'analytics', 'reminder', 'proposal'] as const
export type Category = (typeof CATEGORIES)[number]

/** 1 read-only: reads and reports. 2 proposal: prepares a proposed action that a person must approve on the existing approval screen. (3, an approved action, is the PROMPT 33 approval itself.) */
export const EXECUTION_CLASSES = ['read_only', 'proposal'] as const
export type ExecutionClass = (typeof EXECUTION_CLASSES)[number]

export type Effect = 'report' | 'proposal'

export type ParamSpec = { kind: 'int'; min: number; max: number; default: number } | { kind: 'choice'; options: readonly string[]; default: string }

export interface AutomationType {
  id: string
  category: Category
  executionClass: ExecutionClass
  /** The permission the data behind it needs: to create, approve, run it and see what it found. Managing any automation also needs `system:write`. */
  permission: Permission
  effects: readonly Effect[]
  params: Readonly<Record<string, ParamSpec>>
  /** A switch it depends on: without it a run is skipped and says why. */
  requires: 'analytics_collection' | 'ai_automation' | null
  /** Whether a schedule makes sense for it (all of them, today). */
  schedulable: boolean
}

const int = (min: number, max: number, value: number): ParamSpec => ({ kind: 'int', min, max, default: value })

export const TYPES: readonly AutomationType[] = [
  // A. The business's own records (the rules of the analytics' alerts, PROMPT 32).
  { id: 'quotes_awaiting_decision', category: 'business', executionClass: 'read_only', permission: 'requests:read', effects: ['report'], params: {}, requires: null, schedulable: true },
  { id: 'consultations_attention', category: 'business', executionClass: 'read_only', permission: 'requests:read', effects: ['report'], params: {}, requires: null, schedulable: true },
  { id: 'unanswered_conversations', category: 'business', executionClass: 'read_only', permission: 'clients:read', effects: ['report'], params: {}, requires: null, schedulable: true },
  { id: 'project_schedule_risks', category: 'business', executionClass: 'read_only', permission: 'clients:read', effects: ['report'], params: {}, requires: null, schedulable: true },
  { id: 'customer_approvals_waiting', category: 'business', executionClass: 'read_only', permission: 'clients:read', effects: ['report'], params: {}, requires: null, schedulable: true },
  // B. The first-party analytics (PROMPT 39 and 40): deterministic, with minimum samples.
  { id: 'conversion_change', category: 'analytics', executionClass: 'read_only', permission: 'requests:read', effects: ['report'], params: { days: { kind: 'choice', options: ['7', '14', '30'], default: '7' } }, requires: 'analytics_collection', schedulable: true },
  { id: 'measurement_gaps', category: 'analytics', executionClass: 'read_only', permission: 'requests:read', effects: ['report'], params: { silentDays: int(1, 30, 3) }, requires: 'analytics_collection', schedulable: true },
  { id: 'growth_observations', category: 'analytics', executionClass: 'read_only', permission: 'requests:read', effects: ['report'], params: {}, requires: 'analytics_collection', schedulable: true },
  // C. Reminders for the administrator.
  { id: 'upcoming_deadlines', category: 'reminder', executionClass: 'read_only', permission: 'clients:read', effects: ['report'], params: { days: int(1, 30, 7) }, requires: null, schedulable: true },
  { id: 'overdue_tasks', category: 'reminder', executionClass: 'read_only', permission: 'clients:read', effects: ['report'], params: {}, requires: null, schedulable: true },
  { id: 'pending_approvals', category: 'reminder', executionClass: 'read_only', permission: 'system:read', effects: ['report'], params: {}, requires: null, schedulable: true },
  { id: 'failed_jobs', category: 'reminder', executionClass: 'read_only', permission: 'system:read', effects: ['report'], params: { days: int(1, 30, 7) }, requires: null, schedulable: true },
  { id: 'maintenance_reminders', category: 'reminder', executionClass: 'read_only', permission: 'system:read', effects: ['report'], params: {}, requires: null, schedulable: true },
  // D. A proposal for a person: an internal triage status of quote requests left "new", through the controlled automation of PROMPT 33 (approved there, one by one).
  {
    id: 'stale_request_triage',
    category: 'proposal',
    executionClass: 'proposal',
    permission: 'requests:write',
    effects: ['proposal'],
    params: { olderThanDays: int(2, 30, 3), maxProposals: int(1, 10, 5) },
    requires: 'ai_automation',
    schedulable: true,
  },
]

export const TYPE_IDS = TYPES.map((type) => type.id)
export const findType = (id: string): AutomationType | undefined => TYPES.find((type) => type.id === id)

/** Switching a type on needs an approval bound to its exact configuration when it can do more than read. */
export const needsApproval = (type: AutomationType): boolean => type.executionClass !== 'read_only'

/** What the platform will not automate, with the reason code the screen words. */
export const UNSUPPORTED = [
  'customer_messages',
  'quotation_decisions',
  'prices_and_money',
  'refunds_and_payments',
  'deleting_data',
  'roles_and_permissions',
  'publishing_content',
  'production_settings',
  'external_calls',
  'ai_generated_drafts',
] as const

/** The parameters, checked strictly: exactly the type's keys, each within its bounds (a missing one takes its default). Returns the error codes by field, or the clean values. */
export function readParams(type: AutomationType, raw: unknown): { ok: true; params: Record<string, number | string> } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const input = raw === undefined || raw === null ? {} : raw
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: { params: 'invalid' } }
  const params: Record<string, number | string> = {}
  // Own keys only: "in" would also accept the names every object inherits (constructor, toString, …) as if they were parameters.
  for (const key of Object.keys(input)) if (!Object.hasOwn(type.params, key)) errors[`params.${key}`] = 'unknown'
  for (const [key, spec] of Object.entries(type.params)) {
    const value = (input as Record<string, unknown>)[key]
    if (value === undefined) {
      params[key] = spec.default
      continue
    }
    if (spec.kind === 'int') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < spec.min || value > spec.max) errors[`params.${key}`] = 'invalid'
      else params[key] = value
    } else if (typeof value !== 'string' || !spec.options.includes(value)) errors[`params.${key}`] = 'invalid'
    else params[key] = value
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, params }
}
