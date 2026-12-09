import type { AppContext, SessionInfo } from '../../context.ts'
import { ACTIONS } from '../ai/automation/actions.ts'
import { createProposal, ProposalRefused } from '../ai/automation/lifecycle.ts'
import { collectionInfo } from '../analytics/collect.ts'
import { LANDING_PAGES } from '../analytics/landings.ts'
import type { Alert } from '../analytics/alerts.ts'
import type { Metric, Section } from '../analytics/model.ts'
import { accessOf, buildSectionFor } from '../analytics/service.ts'
import { localDay } from '../analytics/period.ts'
import type { CheckResult, Item } from './redact.ts'

/**
 * The checks behind the automation types (PROMPT 41). Each reads through an existing rule rather than a new one: the analytics' alerts (PROMPT 32), the visitor sections and the
 * observation rules (PROMPT 39, 40), the projects' tasks and milestones, the controlled automation's proposals (PROMPT 33). Every query is bounded; a check returns codes, counts,
 * public references and dates (redact.ts keeps only those). A check changes nothing, except `stale_request_triage` outside a preview, which creates PROMPT 33 proposals that a
 * person must still approve one by one.
 */

export interface CheckCtx {
  app: AppContext
  /** Whose permissions the run uses (the administrator who started it, or the automation's owner for a scheduled run), re-read just before. */
  actor: SessionInfo
  now: Date
  zone: string
  params: Record<string, number | string>
  simulated: boolean
  automationRef: string
  /** Whether the administrator the run acts for may still do it, read from the database now (not from `actor`, which was read when the run started). A check that makes changes asks again before each one. */
  stillPermitted: () => boolean
  /** Throws when the run has used its time: called between the steps of a check. */
  checkTime: () => void
}

const LIMIT = 50
const DAY_MS = 86_400_000
const dayAfter = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)

const result = (items: Item[], facts: CheckResult['facts'] = {}): CheckResult => ({ outcome: items.length > 0 ? 'findings' : 'nothing_found', reason: null, items, facts })
const unavailable = (reason: string, facts: CheckResult['facts'] = {}): CheckResult => ({ outcome: 'unavailable', reason, items: [], facts })
const insufficient = (reason: string, facts: CheckResult['facts'] = {}): CheckResult => ({ outcome: 'insufficient_data', reason, items: [], facts })
const item = (over: Partial<Item> & Pick<Item, 'kind'>): Item => ({ reference: null, date: null, severity: null, path: null, value: null, page: null, ...over })

// ---- A. business records, through the analytics' alert rules ---------------------------------------------------------------------------

function alerts(ctx: CheckCtx, kinds: readonly string[]): CheckResult {
  const section = buildSectionFor(ctx.app, accessOf(ctx.actor), 'alerts', new URLSearchParams()).section
  ctx.checkTime()
  if (section.state === 'not_permitted') return unavailable('not_permitted')
  const list = ((section.extra?.items as Alert[] | undefined) ?? []).filter((alert) => kinds.includes(alert.kind))
  return result(
    list.slice(0, LIMIT).map((alert) => item({ kind: alert.reason, reference: alert.reference, date: alert.date, severity: alert.severity, path: alert.path })),
    { found: list.length, truncated: Boolean(section.extra?.truncated) },
  )
}

// ---- B. the first-party analytics ------------------------------------------------------------------------------------------------------

/** The smallest sample a comparison judges, and the change it calls meaningful (docs/automation-center/AUTOMATION_CATALOG.md). */
export const CONVERSION_RULE = { minVisits: 100, minSubmissions: 5, minRelativeChange: 50, minDifference: 3 } as const
/** The visits in the window below which a starting point that nobody saw is not reported. */
export const UNSEEN_MIN_VISITS = 100

const metricOf = (section: Section, id: string): Metric | undefined => section.metrics.find((metric) => metric.id === id)

function conversionChange(ctx: CheckCtx): CheckResult {
  const days = Number(ctx.params.days)
  const today = localDay(ctx.now, ctx.zone)
  const window = (endDay: string) => {
    const query = new URLSearchParams({ period: 'custom', from: dayAfter(endDay, -(days - 1)), to: endDay })
    const section = buildSectionFor(ctx.app, accessOf(ctx.actor), 'acquisition', query).section
    ctx.checkTime()
    return { visits: metricOf(section, 'growthVisits'), sent: metricOf(section, 'growthSubmittingVisits'), state: section.state }
  }
  const current = window(dayAfter(today, -1))
  const previous = window(dayAfter(today, -1 - days))
  if (current.state === 'not_permitted') return unavailable('not_permitted')
  for (const metric of [current.visits, current.sent, previous.visits, previous.sent]) if (!metric || metric.state !== 'available') return unavailable(metric?.reason ?? 'no_data')
  const [cv, cs, pv, ps] = [current.visits!.value!, current.sent!.value!, previous.visits!.value!, previous.sent!.value!]
  const facts = { days, currentVisits: cv, currentSent: cs, previousVisits: pv, previousSent: ps, minVisits: CONVERSION_RULE.minVisits, minSubmissions: CONVERSION_RULE.minSubmissions, minRelativeChange: CONVERSION_RULE.minRelativeChange }
  if (cv < CONVERSION_RULE.minVisits || pv < CONVERSION_RULE.minVisits || Math.max(cs, ps) < CONVERSION_RULE.minSubmissions) return insufficient('sample_too_small', facts)
  const share = (sent: number, visits: number) => sent / visits
  const relative = ps === 0 ? null : Math.round(((share(cs, cv) - share(ps, pv)) / share(ps, pv)) * 1000) / 10
  const meaningful = Math.abs(cs - ps) >= CONVERSION_RULE.minDifference && (relative === null ? cs >= CONVERSION_RULE.minSubmissions : Math.abs(relative) >= CONVERSION_RULE.minRelativeChange)
  if (!meaningful) return result([], { ...facts, relativeChange: relative })
  return result([item({ kind: cs > ps ? 'conversion_rose' : 'conversion_fell', value: relative, severity: cs > ps ? 'low' : 'medium', path: '/analytics?section=conversion' })], { ...facts, relativeChange: relative })
}

function measurementGaps(ctx: CheckCtx): CheckResult {
  const info = collectionInfo(ctx.app)
  if (!info.enabled) return unavailable('collection_off')
  const items: Item[] = []
  const silentDays = Number(ctx.params.silentDays)
  const quietSince = new Date(ctx.now.getTime() - silentDays * DAY_MS).toISOString()
  if (info.lastHour === null || info.lastHour < quietSince) items.push(item({ kind: 'measurement_silent', date: info.lastHour, severity: 'high', path: '/analytics?section=acquisition' }))
  ctx.checkTime()
  const landings = buildSectionFor(ctx.app, accessOf(ctx.actor), 'landings', new URLSearchParams({ period: 'last_30_days' })).section
  ctx.checkTime()
  if (landings.state === 'not_permitted') return unavailable('not_permitted')
  const visits = metricOf(buildSectionFor(ctx.app, accessOf(ctx.actor), 'acquisition', new URLSearchParams({ period: 'last_30_days' })).section, 'growthVisits')
  ctx.checkTime()
  const judged = visits?.state === 'available' && (visits.value ?? 0) >= UNSEEN_MIN_VISITS
  if (judged) {
    const rows = landings.tables.find((table) => table.id === 'landingPerformance')?.rows ?? []
    for (const row of rows) if (row[2] === 0) items.push(item({ kind: 'starting_point_unseen', page: String(row[0]), severity: 'low', path: '/analytics?section=landings' }))
  }
  return result(items, { silentDays, lastHour: info.lastHour, visits30: visits?.state === 'available' ? (visits.value ?? null) : null, pagesJudged: judged, minVisits: UNSEEN_MIN_VISITS, startingPoints: LANDING_PAGES.length })
}

function growthObservations(ctx: CheckCtx): CheckResult {
  const section = buildSectionFor(ctx.app, accessOf(ctx.actor), 'insights', new URLSearchParams({ period: 'last_30_days' })).section
  ctx.checkTime()
  if (section.state === 'not_permitted') return unavailable('not_permitted')
  const list = section.extra?.insights as Array<{ rule: string; status: string; base: number; sharePercent: number | null }> | undefined
  if (!list) return unavailable(section.limitations.find((code) => ['collection_off', 'no_data_yet', 'before_collection', 'older_than_retention'].includes(code)) ?? 'no_data')
  const facts = { observed: list.filter((i) => i.status === 'observed').length, notObserved: list.filter((i) => i.status === 'not_observed').length, insufficient: list.filter((i) => i.status === 'insufficient').length }
  if (facts.observed === 0 && facts.notObserved === 0) return insufficient('sample_too_small', facts)
  return result(
    list.filter((i) => i.status === 'observed').map((i) => item({ kind: i.rule, value: i.sharePercent, severity: 'medium', path: '/analytics?section=insights' })),
    facts,
  )
}

// ---- C. reminders ----------------------------------------------------------------------------------------------------------------------

const ACTIVE = "p.status NOT IN ('completed', 'cancelled')"
const sql = { active: ACTIVE }

function upcomingDeadlines(ctx: CheckCtx): CheckResult {
  const today = localDay(ctx.now, ctx.zone)
  const until = dayAfter(today, Number(ctx.params.days))
  const milestones = ctx.app.db.all<{ pid: string; reference: string; due_on: string }>(
    `SELECT p.id AS pid, p.reference AS reference, m.due_on AS due_on FROM client_milestones m JOIN client_projects p ON p.id = m.project_id
      WHERE ${sql.active} AND m.completed_at IS NULL AND m.status NOT IN ('completed', 'cancelled') AND m.due_on >= ? AND m.due_on <= ? ORDER BY m.due_on LIMIT ?`,
    [today, until, LIMIT],
  )
  ctx.checkTime()
  const tasks = ctx.app.db.all<{ pid: string; reference: string; due_on: string }>(
    `SELECT p.id AS pid, t.reference AS reference, t.due_on AS due_on FROM project_tasks t JOIN client_projects p ON p.id = t.project_id
      WHERE ${sql.active} AND t.status NOT IN ('completed', 'cancelled') AND t.due_on >= ? AND t.due_on <= ? ORDER BY t.due_on LIMIT ?`,
    [today, until, LIMIT],
  )
  ctx.checkTime()
  return result(
    [
      ...milestones.map((row) => item({ kind: 'milestone_due', reference: row.reference, date: row.due_on, severity: row.due_on === today ? 'high' : 'medium', path: `/client-projects/${row.pid}/work` })),
      ...tasks.map((row) => item({ kind: 'task_due', reference: row.reference, date: row.due_on, severity: row.due_on === today ? 'high' : 'low', path: `/client-projects/${row.pid}/work` })),
    ].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '')),
    { from: today, until },
  )
}

function overdueTasks(ctx: CheckCtx): CheckResult {
  const today = localDay(ctx.now, ctx.zone)
  const rows = ctx.app.db.all<{ pid: string; reference: string; due_on: string }>(
    `SELECT p.id AS pid, t.reference AS reference, t.due_on AS due_on FROM project_tasks t JOIN client_projects p ON p.id = t.project_id
      WHERE ${sql.active} AND t.status NOT IN ('completed', 'cancelled') AND t.due_on < ? ORDER BY t.due_on LIMIT ?`,
    [today, LIMIT],
  )
  ctx.checkTime()
  return result(rows.map((row) => item({ kind: 'task_overdue', reference: row.reference, date: row.due_on, severity: 'high', path: `/client-projects/${row.pid}/work` })), { today })
}

function pendingApprovals(ctx: CheckCtx): CheckResult {
  const proposals = ctx.app.db.all<{ reference: string; created_at: string }>("SELECT reference, created_at FROM ai_actions WHERE status = 'awaiting_approval' ORDER BY created_at LIMIT ?", [LIMIT])
  const automations = ctx.app.db.all<{ reference: string; updated_at: string }>("SELECT reference, updated_at FROM automations WHERE status = 'awaiting_approval' ORDER BY updated_at LIMIT ?", [LIMIT])
  ctx.checkTime()
  return result(
    [
      ...proposals.map((row) => item({ kind: 'proposal_awaiting_approval', reference: row.reference, date: row.created_at, severity: 'medium', path: `/automation/${row.reference}` })),
      ...automations.map((row) => item({ kind: 'automation_awaiting_approval', reference: row.reference, date: row.updated_at, severity: 'medium', path: `/automation-center/${row.reference}` })),
    ],
    { proposals: proposals.length, automations: automations.length },
  )
}

function failedJobs(ctx: CheckCtx): CheckResult {
  const since = new Date(ctx.now.getTime() - Number(ctx.params.days) * DAY_MS).toISOString()
  // E-mails: how many of each kind failed, never to whom.
  const mail = ctx.app.db.all<{ kind: string; n: number; last: string }>(
    "SELECT kind, COUNT(*) AS n, MAX(updated_at) AS last FROM email_deliveries WHERE status IN ('failed', 'bounced', 'complained') AND updated_at >= ? GROUP BY kind ORDER BY n DESC LIMIT ?",
    [since, LIMIT],
  )
  ctx.checkTime()
  const runs = ctx.app.db.all<{ reference: string; finished_at: string }>("SELECT reference, finished_at FROM automation_runs WHERE status = 'failed' AND simulated = 0 AND started_at >= ? ORDER BY started_at DESC LIMIT ?", [since, LIMIT])
  const actions = ctx.app.db.all<{ reference: string; updated_at: string }>("SELECT reference, updated_at FROM ai_actions WHERE status = 'failed' AND updated_at >= ? ORDER BY updated_at DESC LIMIT ?", [since, LIMIT])
  ctx.checkTime()
  return result(
    [
      ...mail.map((row) => item({ kind: 'email_failed', value: row.n, date: row.last, severity: 'high', path: '/notifications' })),
      ...runs.map((row) => item({ kind: 'automation_run_failed', reference: row.reference, date: row.finished_at, severity: 'medium', path: `/automation-center/runs/${row.reference}` })),
      ...actions.map((row) => item({ kind: 'proposal_failed', reference: row.reference, date: row.updated_at, severity: 'medium', path: `/automation/${row.reference}` })),
    ],
    { since, emailKinds: mail.length, emails: mail.reduce((sum, row) => sum + row.n, 0), runs: runs.length, proposals: actions.length },
  )
}

/** The settings key that holds when scheduled automations were last looked at. */
export const LAST_EVALUATION = 'automation.last_evaluation'

function maintenanceReminders(ctx: CheckCtx): CheckResult {
  const config = ctx.app.config
  const items: Item[] = []
  if (config.retentionDays === null) items.push(item({ kind: 'retention_not_set', severity: 'low', path: '/settings' }))
  if (config.email.provider === 'none') items.push(item({ kind: 'email_not_configured', severity: 'high', path: '/settings' }))
  else if (!config.email.enabled) items.push(item({ kind: 'email_paused', severity: 'high', path: '/settings' }))
  if (config.email.provider !== 'none' && !config.email.notifyTo) items.push(item({ kind: 'owner_address_missing', severity: 'medium', path: '/settings' }))
  if (!config.backup.enabled) items.push(item({ kind: 'backup_not_configured', severity: 'medium', path: '/settings' }))
  const scheduled = ctx.app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM automations WHERE status = 'active' AND schedule_kind <> 'none'")?.n ?? 0
  const last = ctx.app.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [LAST_EVALUATION])?.value ?? null
  if (scheduled > 0 && (last === null || Date.parse(last) < ctx.now.getTime() - 2 * DAY_MS)) items.push(item({ kind: 'schedules_not_evaluated', date: last, severity: 'medium', path: '/automation-center' }))
  ctx.checkTime()
  return result(items, { scheduled, lastEvaluation: last })
}

// ---- D. proposals for a person ----------------------------------------------------------------------------------------------------------

function staleRequestTriage(ctx: CheckCtx): CheckResult {
  const olderThan = new Date(ctx.now.getTime() - Number(ctx.params.olderThanDays) * DAY_MS).toISOString()
  const candidates = ctx.app.db.all<{ id: string; reference: string; created_at: string }>(
    `SELECT r.id AS id, r.reference AS reference, r.created_at AS created_at FROM quote_requests r
      WHERE r.status = 'new' AND r.archived_at IS NULL AND r.created_at < ?
        AND NOT EXISTS (SELECT 1 FROM ai_actions a WHERE a.target_type = 'quote_request' AND a.target_id = r.id AND a.status IN ('proposed', 'awaiting_approval', 'approved', 'executing'))
      ORDER BY r.created_at LIMIT ?`,
    [olderThan, Number(ctx.params.maxProposals)],
  )
  ctx.checkTime()
  if (ctx.simulated) {
    return { outcome: candidates.length > 0 ? 'would_propose' : 'nothing_found', reason: null, items: candidates.map((row) => item({ kind: 'would_propose_triage', reference: row.reference, date: row.created_at, path: `/quotes/${row.id}` })), facts: { candidates: candidates.length } }
  }
  const items: Item[] = []
  let refused = 0
  let failed = 0
  let permissionLost = false
  const action = ACTIONS['quote_request.triage_status']
  for (const row of candidates) {
    ctx.checkTime()
    // The administrator may have lost the right (another process changed the role or switched the account off) since the run began: nothing more is proposed in their name.
    if (!ctx.stillPermitted()) {
      permissionLost = true
      break
    }
    try {
      const params = action.parse({ status: 'under_review' })
      const assessed = action.assess(ctx.app, ctx.actor, row.id, params, 'en')
      const { row: proposal, duplicate } = createProposal(ctx.app, {
        session: ctx.actor,
        conversationId: null,
        language: 'en',
        type: 'quote_request.triage_status',
        assessed,
        params,
        reason: `Automation ${ctx.automationRef}: this request has been new for more than ${Number(ctx.params.olderThanDays)} days.`,
        origin: 'automation',
      })
      if (!duplicate) items.push(item({ kind: 'proposal_created', reference: proposal.reference, date: proposal.created_at, path: `/automation/${proposal.reference}` }))
    } catch (error) {
      if (error instanceof ProposalRefused) {
        refused += 1
        if (error.code === 'automation_disabled') break
      } else failed += 1
    }
  }
  if (permissionLost && items.length === 0) return unavailable('permission_lost', { candidates: candidates.length })
  return { outcome: items.length > 0 ? 'proposals_created' : 'nothing_found', reason: null, items, facts: { candidates: candidates.length, created: items.length, refused, notPossible: failed, ...(permissionLost ? { permissionLost: true } : {}) } }
}

export const CHECKS: Readonly<Record<string, (ctx: CheckCtx) => CheckResult>> = {
  quotes_awaiting_decision: (ctx) => alerts(ctx, ['request_not_reviewed', 'quotation_waiting_long']),
  consultations_attention: (ctx) => alerts(ctx, ['consultation_requires_attention']),
  unanswered_conversations: (ctx) => alerts(ctx, ['unanswered_customer_message']),
  project_schedule_risks: (ctx) => alerts(ctx, ['overdue_milestone', 'blocked_task', 'project_on_hold']),
  customer_approvals_waiting: (ctx) => alerts(ctx, ['pending_customer_approval']),
  conversion_change: conversionChange,
  measurement_gaps: measurementGaps,
  growth_observations: growthObservations,
  upcoming_deadlines: upcomingDeadlines,
  overdue_tasks: overdueTasks,
  pending_approvals: pendingApprovals,
  failed_jobs: failedJobs,
  maintenance_reminders: maintenanceReminders,
  stale_request_triage: staleRequestTriage,
}
