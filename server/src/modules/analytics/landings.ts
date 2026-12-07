import { basis, countVisits, coverageOf, describe, engaged, figure, gapSection, opt, percent, ROW_LIMIT, startedForm, submitted, visitGroups, type VisitGroup } from './growth.ts'
import { emptySection, flow, unavailable, type Section } from './model.ts'
import type { Span } from './period.ts'
import type { Ctx } from './quotes.ts'

/**
 * The starting points' pages and the calls to action (PROMPT 40), read from the same consented visit measurement as the other visitor sections
 * (PROMPT 39): which of the five pages visitors arrive on and look at, which marked buttons they use where, and how far visits get by the kind of page
 * they began on. A click is never a lead: what was sent is the server's own record (`*_received`). Definitions: docs/marketing-conversion/METRIC_DEFINITIONS.md.
 */

/**
 * The five starting points' pages (src/content/solutions.ts `STARTING_POINTS`; the server cannot import the website, so they are listed again and
 * server/test/landingsContract.test.ts compares the two). Two of them are pages that existed before (the website service, FULL EXPERIENCE).
 */
export const LANDING_PAGES = ['/services/website', '/services/digital-experiences', '/services/business-platforms', '/services/full-experience', '/services/maintenance'] as const

/** The kind of page a visit began on: the groups of the journey overview. */
export const ENTRY_KINDS = ['home', 'starting_point', 'services', 'project', 'lab', 'contact', 'other'] as const
export type EntryKind = (typeof ENTRY_KINDS)[number]

export function entryKindOf(page: string): EntryKind {
  if (page === '/') return 'home'
  if ((LANDING_PAGES as readonly string[]).includes(page)) return 'starting_point'
  if (page === '/services' || page.startsWith('/services/') || page === '/configure') return 'services'
  if (page === '/work' || page.startsWith('/work/')) return 'project'
  if (page === '/lab' || page.startsWith('/lab/')) return 'lab'
  if (page === '/contact' || page === '/consultation') return 'contact'
  return 'other'
}

const IN_LANDINGS = `(${LANDING_PAGES.map(() => '?').join(', ')})`
/** Constants of this file (the static SQL rule sees them through `sql`). */
const sql = { inLandings: IN_LANDINGS }

interface PageRow {
  page: string
  views: number
  visits: number
}

interface ReachRow {
  page: string
  visits: number
  started: number
  submitted: number
}

/** Views of the five pages in the span, and how many visits viewed each. */
function pageViews(ctx: Ctx, span: Span): PageRow[] {
  return ctx.db.all<PageRow>(
    `SELECT page, COUNT(*) AS views, COUNT(DISTINCT visit_id) AS visits FROM analytics_events
      WHERE name = 'page_viewed' AND hour >= ? AND hour < ? AND (? IS NULL OR language = ?) AND page IN ${sql.inLandings} GROUP BY page`,
    [span.fromUtc, span.toUtc, ...opt(ctx.f.language), ...LANDING_PAGES],
  )
}

/** Of the visits that viewed each page in the span, how many began a quote or booking form and how many sent something (at any time in the visit). */
function reachOf(ctx: Ctx, span: Span): ReachRow[] {
  return ctx.db.all<ReachRow>(
    `SELECT p.page AS page, COUNT(*) AS visits,
            SUM(CASE WHEN v.quote_start = 1 OR v.booking_start = 1 OR v.quote_done = 1 OR v.booking_done = 1 THEN 1 ELSE 0 END) AS started,
            SUM(CASE WHEN v.quote_done = 1 OR v.booking_done = 1 OR v.contact_done = 1 THEN 1 ELSE 0 END) AS submitted
       FROM (SELECT DISTINCT visit_id, page FROM analytics_events
              WHERE name = 'page_viewed' AND hour >= ? AND hour < ? AND (? IS NULL OR language = ?) AND page IN ${sql.inLandings}) p
       JOIN analytics_visits v ON v.id = p.visit_id
      GROUP BY p.page`,
    [span.fromUtc, span.toUtc, ...opt(ctx.f.language), ...LANDING_PAGES],
  )
}

/** Uses of each marked button on each page in the span, and by how many visits. */
function ctaUses(ctx: Ctx, span: Span): Array<{ page: string; cta: string; uses: number; visits: number }> {
  return ctx.db.all<{ page: string; cta: string; uses: number; visits: number }>(
    `SELECT page, json_extract(props, '$.cta') AS cta, COUNT(*) AS uses, COUNT(DISTINCT visit_id) AS visits FROM analytics_events
      WHERE name = 'cta_clicked' AND hour >= ? AND hour < ? AND (? IS NULL OR language = ?) GROUP BY page, cta ORDER BY uses DESC, page, cta`,
    [span.fromUtc, span.toUtc, ...opt(ctx.f.language)],
  )
}

const LANDING_METRICS = ['landingVisits', 'landingEntries', 'landingCtaVisits', 'landingStartedVisits', 'landingSubmittedVisits']

export function landingsSection(ctx: Ctx): Section {
  const section = emptySection('landings')
  const coverage = coverageOf(ctx)
  describe(section, ctx, coverage)
  if (coverage.gap) return gapSection(section, coverage, LANDING_METRICS)

  const isLanding = (page: string): boolean => (LANDING_PAGES as readonly string[]).includes(page)
  // The visits are read once per span and grouped (growth.ts): what each did is on its row.
  const groups = visitGroups(ctx, ctx.period)
  const totals = (span: Span, spanGroups: readonly VisitGroup[]) => {
    const reach = reachOf(ctx, span)
    const entries = countVisits(spanGroups, (g) => isLanding(g.landing_page))
    // A visit that viewed two of the pages is one visit: counted from the distinct visits, not added up per page.
    const viewers = ctx.db.get<{ n: number }>(
      `SELECT COUNT(DISTINCT visit_id) AS n FROM analytics_events WHERE name = 'page_viewed' AND hour >= ? AND hour < ? AND (? IS NULL OR language = ?) AND page IN ${sql.inLandings}`,
      [span.fromUtc, span.toUtc, ...opt(ctx.f.language), ...LANDING_PAGES],
    )?.n ?? 0
    const ctaVisitors = ctx.db.get<{ n: number }>(
      `SELECT COUNT(DISTINCT visit_id) AS n FROM analytics_events WHERE name = 'cta_clicked' AND hour >= ? AND hour < ? AND (? IS NULL OR language = ?) AND page IN ${sql.inLandings}`,
      [span.fromUtc, span.toUtc, ...opt(ctx.f.language), ...LANDING_PAGES],
    )?.n ?? 0
    const distinct = ctx.db.get<{ started: number; submitted: number }>(
      `SELECT COALESCE(SUM(CASE WHEN v.quote_start = 1 OR v.booking_start = 1 OR v.quote_done = 1 OR v.booking_done = 1 THEN 1 ELSE 0 END), 0) AS started,
              COALESCE(SUM(CASE WHEN v.quote_done = 1 OR v.booking_done = 1 OR v.contact_done = 1 THEN 1 ELSE 0 END), 0) AS submitted
         FROM (SELECT DISTINCT visit_id FROM analytics_events WHERE name = 'page_viewed' AND hour >= ? AND hour < ? AND (? IS NULL OR language = ?) AND page IN ${sql.inLandings}) p
         JOIN analytics_visits v ON v.id = p.visit_id`,
      [span.fromUtc, span.toUtc, ...opt(ctx.f.language), ...LANDING_PAGES],
    ) ?? { started: 0, submitted: 0 }
    return { reach, entries, viewers, ctaVisitors, started: distinct.started, submitted: distinct.submitted }
  }

  const now = totals(ctx.period, groups)
  const before = coverage.previous ? totals(coverage.previous, visitGroups(ctx, coverage.previous)) : null
  const count = (id: string, pick: (t: typeof now) => number, limits: string[] = []) => figure(flow(id, 'actual', pick(now), before ? pick(before) : null), basis('visit_events', limits))
  section.metrics.push(
    count('landingVisits', (t) => t.viewers),
    figure(flow('landingEntries', 'actual', now.entries, before ? before.entries : null), basis('visits', ['entry_is_first_page'])),
    count('landingCtaVisits', (t) => t.ctaVisitors, ['click_is_not_a_lead']),
    count('landingStartedVisits', (t) => t.started, ['any_time_in_visit']),
    count('landingSubmittedVisits', (t) => t.submitted, ['any_time_in_visit', 'submissions_need_consent']),
  )

  // One row per page, always all five (a page nobody saw is a counted zero in a covered period).
  const views = new Map(pageViews(ctx, ctx.period).map((row) => [row.page, row]))
  const reach = new Map(now.reach.map((row) => [row.page, row]))
  const entriesByPage = new Map<string, number>()
  for (const group of groups) if (isLanding(group.landing_page)) entriesByPage.set(group.landing_page, (entriesByPage.get(group.landing_page) ?? 0) + group.visits)
  const ctaVisitsByPage = new Map<string, number>()
  for (const row of ctx.db.all<{ page: string; n: number }>(
    `SELECT page, COUNT(DISTINCT visit_id) AS n FROM analytics_events WHERE name = 'cta_clicked' AND hour >= ? AND hour < ? AND (? IS NULL OR language = ?) AND page IN ${sql.inLandings} GROUP BY page`,
    [ctx.period.fromUtc, ctx.period.toUtc, ...opt(ctx.f.language), ...LANDING_PAGES],
  ))
    ctaVisitsByPage.set(row.page, row.n)
  section.tables.push({
    id: 'landingPerformance',
    columns: ['page', 'entries', 'visits', 'views', 'ctaVisits', 'startedVisits', 'submittedVisits', 'submittedSharePercent'],
    rows: LANDING_PAGES.map((page) => {
      const visits = views.get(page)?.visits ?? 0
      const sent = reach.get(page)?.submitted ?? 0
      return [page, entriesByPage.get(page) ?? 0, visits, views.get(page)?.views ?? 0, ctaVisitsByPage.get(page) ?? 0, reach.get(page)?.started ?? 0, sent, percent(sent, visits)]
    }),
    basis: basis('visit_events', ['any_time_in_visit', 'click_is_not_a_lead', 'share_needs_base']),
  })

  // Every marked button, on every page (the starting points' and the rest), most used first.
  const allCta = ctaUses(ctx, ctx.period)
  if (allCta.length > ROW_LIMIT) section.limitations.push('rows_limited')
  section.tables.push({ id: 'ctaPerformance', columns: ['page', 'cta', 'uses', 'visits'], rows: allCta.slice(0, ROW_LIMIT).map((row) => [row.page, row.cta, row.uses, row.visits]), basis: basis('visit_events', ['click_is_not_a_lead', 'marked_actions_only']) })

  // How far visits got, by the kind of page they began on (from the visits alone).
  const byEntry = new Map<EntryKind, VisitGroup[]>()
  for (const group of groups) {
    const kind = entryKindOf(group.landing_page)
    byEntry.set(kind, [...(byEntry.get(kind) ?? []), group])
  }
  section.tables.push({
    id: 'entryJourney',
    columns: ['entry', 'visits', 'engagedVisits', 'startedVisits', 'submittedVisits'],
    rows: ENTRY_KINDS.map((kind) => {
      const groups = byEntry.get(kind) ?? []
      return [kind, countVisits(groups), countVisits(groups, engaged), countVisits(groups, startedForm), countVisits(groups, submitted)]
    }),
    basis: basis('visits', ['entry_is_first_page', 'any_time_in_visit']),
  })

  if (now.viewers === 0) section.metrics.push(unavailable('landingSubmittedShare', 'no_visits'))
  else section.metrics.push(figure({ ...flow('landingSubmittedShare', 'derived', percent(now.submitted, now.viewers) as number, null), comparison: 'none' as const }, basis('visit_events', ['any_time_in_visit', 'share_needs_base'])))

  section.limitations.push(...coverage.limits, 'click_is_not_a_lead', 'any_time_in_visit', 'no_experiments', 'no_revenue_attribution')
  return section
}
