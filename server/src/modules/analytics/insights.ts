import { emptySection, type Section } from './model.ts'
import { bookingStage, countVisits, coverageOf, describe, engaged, quoteStage, ROW_LIMIT, visitGroups, type VisitGroup } from './growth.ts'
import type { Ctx } from './quotes.ts'

/**
 * Observations about the visitor data (PROMPT 39), each a fixed rule on counted visits: how many visits form the base, how many of them did the next thing, the share,
 * the smallest base the rule will judge and the share below which it says so. A rule with too small a base says "not enough data" and nothing else. The facts are the
 * counts; what they might mean is worded on the screen as a possibility, never as a cause. No model, no estimate, no invented number.
 */

export const RULES = {
  services_few_quote_starts: { minimum: 50, below: 5 },
  quote_starts_few_submissions: { minimum: 20, below: 30 },
  booking_starts_few_submissions: { minimum: 20, below: 30 },
  campaign_low_engagement: { minimum: 30, below: 20 },
  project_low_action: { minimum: 30, below: 3 },
} as const

export type RuleId = keyof typeof RULES
export type InsightStatus = 'observed' | 'not_observed' | 'insufficient'

export interface Insight {
  rule: RuleId
  /** The campaign or project the rule is about; `null` for a rule about the whole site. */
  subject: string | null
  base: number
  reached: number
  sharePercent: number | null
  minimum: number
  below: number
  status: InsightStatus
}

export function judge(rule: RuleId, base: number, reached: number, subject: string | null = null): Insight {
  const { minimum, below } = RULES[rule]
  const share = base === 0 ? null : Math.round((reached / base) * 1000) / 10
  const status: InsightStatus = base < minimum ? 'insufficient' : (reached / base) * 100 < below ? 'observed' : 'not_observed'
  return { rule, subject, base, reached, sharePercent: share, minimum, below, status }
}

const ORDER: Record<InsightStatus, number> = { observed: 0, not_observed: 1, insufficient: 2 }
/** A rule asked of many subjects: what was observed first, then the judged ones, then those without enough data; the biggest bases first. */
const sorted = (list: Insight[]): Insight[] => list.sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.base - a.base || (a.subject ?? '').localeCompare(b.subject ?? ''))

function bySubject(rule: RuleId, items: Array<{ subject: string; base: number; reached: number }>): Insight[] {
  return items.length === 0 ? [judge(rule, 0, 0)] : sorted(items.map((item) => judge(rule, item.base, item.reached, item.subject)))
}

function campaignsOf(visits: readonly VisitGroup[]): Array<{ subject: string; base: number; reached: number }> {
  const groups = new Map<string, { subject: string; base: number; reached: number }>()
  for (const visit of visits) {
    if (!visit.campaign) continue
    let group = groups.get(visit.campaign)
    if (!group) groups.set(visit.campaign, (group = { subject: visit.campaign, base: 0, reached: 0 }))
    group.base += visit.visits
    if (engaged(visit)) group.reached += visit.visits
  }
  return [...groups.values()]
}

/** Visits (started in the period) that viewed a project, and how many of them used a marked action on that project's page. */
function projectsOf(ctx: Ctx): Array<{ subject: string; base: number; reached: number }> {
  // One grouped pass over the two kinds of event: no join between the two sets, so the query planner cannot choose to read every click once for every visit (it did,
  // in two other shapes of this query, on synthetic data). No event is older than its visit, so the period's start bounds both.
  return ctx.db.all<{ subject: string; base: number; reached: number }>(
    `SELECT p.project AS subject, COUNT(*) AS base, SUM(p.clicked) AS reached
       FROM (SELECT e.visit_id AS visit_id, CASE WHEN e.name = 'project_opened' THEN json_extract(e.props, '$.project') ELSE substr(e.page, length('/work/') + 1) END AS project,
                    MAX(e.name = 'project_opened') AS opened, MAX(e.name = 'cta_clicked') AS clicked
               FROM analytics_events e
              WHERE e.name IN ('project_opened', 'cta_clicked') AND e.hour >= ? AND (e.name = 'project_opened' OR e.page LIKE '/work/%')
              GROUP BY e.visit_id, project) p
       JOIN analytics_visits v ON v.id = p.visit_id
      WHERE p.opened = 1 AND v.started_hour >= ? AND v.started_hour < ? AND (? IS NULL OR v.language = ?)
      GROUP BY p.project`,
    [ctx.period.fromUtc, ctx.period.fromUtc, ctx.period.toUtc, ctx.f.language, ctx.f.language],
  )
}

export function evaluate(visits: readonly VisitGroup[], projects: Array<{ subject: string; base: number; reached: number }>): Insight[] {
  const offered = visits.filter((v) => v.saw_offer)
  const quoteStarts = visits.filter((v) => quoteStage(v) >= 3)
  const bookingStarts = visits.filter((v) => bookingStage(v) >= 3)
  return [
    judge('services_few_quote_starts', countVisits(offered), countVisits(offered, (v) => quoteStage(v) >= 3)),
    judge('quote_starts_few_submissions', countVisits(quoteStarts), countVisits(quoteStarts, (v) => v.quote_done === 1)),
    judge('booking_starts_few_submissions', countVisits(bookingStarts), countVisits(bookingStarts, (v) => v.booking_done === 1)),
    ...bySubject('campaign_low_engagement', campaignsOf(visits)),
    ...bySubject('project_low_action', projects),
  ]
}

export function insightsSection(ctx: Ctx): Section {
  const section = emptySection('insights')
  const coverage = coverageOf(ctx)
  describe(section, ctx, coverage)
  if (coverage.gap) {
    section.limitations.push(coverage.gap, ...coverage.limits)
    return section
  }
  const all = evaluate(visitGroups(ctx, ctx.period), projectsOf(ctx))
  // Every rule is shown at least once; of a rule's many subjects, the first ROW_LIMIT (observed ones come first).
  const perRule = new Map<RuleId, number>()
  const insights = all.filter((insight) => {
    const shown = (perRule.get(insight.rule) ?? 0) + 1
    perRule.set(insight.rule, shown)
    return shown <= ROW_LIMIT
  })
  if (insights.length < all.length) section.limitations.push('rows_limited')
  section.extra = { ...section.extra, insights }
  section.tables.push({
    id: 'insightRules',
    columns: ['rule', 'subject', 'base', 'reached', 'sharePercent', 'minimum', 'belowPercent', 'status'],
    rows: insights.map((i) => [i.rule, i.subject, i.base, i.reached, i.sharePercent, i.minimum, i.below, i.status]),
    basis: { source: 'visits', filters: ['period', 'language'], limits: ['insights_are_rules', 'insight_thresholds_fixed'] },
  })
  section.limitations.push(...coverage.limits, 'insights_are_rules', 'insight_thresholds_fixed')
  return section
}
