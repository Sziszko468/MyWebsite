import { addMs, DAY, iso } from '../../lib/time.ts'
import { collectionInfo, type CollectionInfo } from './collect.ts'
import { bucketsOf, localDay, type Span } from './period.ts'
import { emptySection, flow, unavailable, type Basis, type Distribution, type Metric, type Section, type Series, type Table } from './model.ts'
import type { Ctx } from './quotes.ts'

/**
 * Visitor analytics in the business analytics (PROMPT 39): acquisition, engagement and the two conversion funnels, counted from what consenting visits reported
 * (`analytics_visits`, `analytics_events`), the server's own record of submissions, and the business records that carry attribution (`lead_attribution`). Everything
 * is a read-only, parameterised aggregation. A figure that cannot be known (collection off, nothing recorded yet, a period before measurement or past retention) is
 * `unavailable` with its reason, never a zero. Definitions: docs/analytics-growth/METRIC_DEFINITIONS.md.
 */

export const opt = <T>(value: T | null): [T | null, T | null] => [value, value]
export const percent = (part: number, whole: number): number | null => (whole === 0 ? null : Math.round((part / whole) * 1000) / 10)
export const ROW_LIMIT = 50

// ---- which period can be answered ------------------------------------------------------------------------------------------------------

export type Gap = 'collection_off' | 'no_data_yet' | 'before_collection' | 'older_than_retention'

export interface Coverage {
  info: CollectionInfo
  /** Why the period cannot be answered at all; `null` when it can (a zero is then a counted zero). */
  gap: Gap | null
  /** The comparison with the previous period is valid only when measurement covers all of it. */
  previous: Span | null
  limits: string[]
}

export function coverageOf(ctx: Ctx): Coverage {
  const info = collectionInfo(ctx.app)
  const cutoff = iso(addMs(ctx.now, -ctx.app.config.analytics.retentionDays * DAY))
  const { period } = ctx
  let gap: Gap | null = null
  if (period.toUtc <= cutoff) gap = 'older_than_retention'
  else if (info.firstHour === null) gap = info.enabled ? 'no_data_yet' : 'collection_off'
  else if (info.firstHour >= period.toUtc) gap = 'before_collection'
  else if (!info.enabled && info.lastHour !== null && period.fromUtc > info.lastHour) gap = 'collection_off'
  const before = period.previous
  const previous = gap === null && before !== null && info.firstHour !== null && info.firstHour <= before.fromUtc && before.fromUtc >= cutoff ? before : null
  const limits = ['consented_visits_only', 'signed_in_excluded', 'private_pages_excluded', 'times_kept_to_hour']
  if (gap === null && info.firstHour !== null && info.firstHour > period.fromUtc) limits.push('measurement_started_in_period')
  if (period.fromUtc < cutoff) limits.push('retention_removed_older')
  if (!info.enabled) limits.push('collection_off_now')
  return { info, gap, previous, limits }
}

/** The part of every growth section that says how it was measured. */
export function describe(section: Section, ctx: Ctx, coverage: Coverage): void {
  section.extra = {
    ...section.extra,
    collection: {
      enabled: coverage.info.enabled,
      firstDay: coverage.info.firstHour === null ? null : localDay(new Date(coverage.info.firstHour), ctx.period.zone),
      retentionDays: ctx.app.config.analytics.retentionDays,
      gap: coverage.gap,
    },
  }
}

export const basis = (source: Basis['source'], limits: string[] = [], language = true): Basis => ({ source, filters: language ? ['period', 'language'] : ['period'], limits })
export const figure = (metric: Metric, b: Basis): Metric => ({ ...metric, basis: b })

/** A section that cannot be answered: every figure unavailable for the same reason, and nothing drawn. */
export function gapSection(section: Section, coverage: Coverage, ids: string[]): Section {
  section.metrics.push(...ids.map((id) => unavailable(id, coverage.gap as string)))
  section.limitations.push(coverage.gap as string, ...coverage.limits)
  return section
}

// ---- visits and what they did ----------------------------------------------------------------------------------------------------------

/** Visits that arrived the same way and did the same things, counted together: the database adds them up, so a long period is not one object per visit. */
export interface VisitGroup {
  visits: number
  language: string
  landing_page: string
  is_returning: number
  source: string
  medium: string
  campaign: string | null
  content: string | null
  referrer_domain: string | null
  first_source: string
  first_medium: string
  first_campaign: string | null
  saw_content: number
  saw_offer: number
  quote_start: number
  quote_done: number
  booking_interest: number
  booking_start: number
  booking_done: number
  contact_done: number
}

/**
 * The visits that started in the span (in the chosen language), grouped, each group with what its visits did at any time. One indexed read of the visits: what a visit
 * did is kept on its row as the events arrive (visitorModel.ts `stageFlags`).
 */
export function visitGroups(ctx: Ctx, span: Span): VisitGroup[] {
  return ctx.db.all<VisitGroup>(
    `SELECT COUNT(*) AS visits, language, landing_page, returning_visit AS is_returning, source, medium, campaign, content, referrer_domain, first_source, first_medium, first_campaign,
            saw_content, saw_offer, quote_start, quote_done, booking_interest, booking_start, booking_done, contact_done
       FROM analytics_visits WHERE started_hour >= ? AND started_hour < ? AND (? IS NULL OR language = ?)
      GROUP BY language, landing_page, returning_visit, source, medium, campaign, content, referrer_domain, first_source, first_medium, first_campaign, saw_content, saw_offer, quote_start, quote_done, booking_interest, booking_start, booking_done, contact_done`,
    [span.fromUtc, span.toUtc, ...opt(ctx.f.language)],
  )
}

/** How many visits the groups hold, or how many of them are in a group that `keep` accepts. */
export const countVisits = (groups: readonly VisitGroup[], keep: (g: VisitGroup) => boolean = () => true): number => groups.reduce((sum, g) => (keep(g) ? sum + g.visits : sum), 0)

/** A visit did something beyond arriving: explored content or the offer, began or sent a form. */
export const engaged = (v: VisitGroup): boolean => Boolean(v.saw_content || v.saw_offer || v.quote_start || v.quote_done || v.booking_interest || v.booking_start || v.booking_done || v.contact_done)
export const startedForm = (v: VisitGroup): boolean => Boolean(v.quote_start || v.booking_start || v.quote_done || v.booking_done)
export const submitted = (v: VisitGroup): boolean => Boolean(v.quote_done || v.booking_done || v.contact_done)

/** The furthest stage a visit reached (0 visit … 4 submitted): a visit that got further passed the earlier stages by definition, so the funnel only narrows. */
export const quoteStage = (v: VisitGroup): number => (v.quote_done ? 4 : v.quote_start ? 3 : v.saw_offer ? 2 : v.saw_content ? 1 : 0)
export const bookingStage = (v: VisitGroup): number => (v.booking_done ? 4 : v.booking_start ? 3 : v.booking_interest ? 2 : v.saw_content || v.saw_offer ? 1 : 0)
export const FUNNEL_STAGES = ['visits', 'explored', 'interested', 'started', 'submitted'] as const

interface Tally {
  visits: number
  engaged: number
  started: number
  submitted: number
}

function tallyBy(visits: readonly VisitGroup[], keyOf: (v: VisitGroup) => string[] | null): Array<{ key: string[]; tally: Tally }> {
  const groups = new Map<string, { key: string[]; tally: Tally }>()
  for (const visit of visits) {
    const key = keyOf(visit)
    if (key === null) continue
    const id = JSON.stringify(key)
    let group = groups.get(id)
    if (!group) groups.set(id, (group = { key, tally: { visits: 0, engaged: 0, started: 0, submitted: 0 } }))
    group.tally.visits += visit.visits
    if (engaged(visit)) group.tally.engaged += visit.visits
    if (startedForm(visit)) group.tally.started += visit.visits
    if (submitted(visit)) group.tally.submitted += visit.visits
  }
  return [...groups.values()].sort((a, b) => b.tally.visits - a.tally.visits || JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)))
}

/** A table of at most ROW_LIMIT rows; the section says when rows were left out. */
function table(section: Section, id: string, columns: string[], rows: Array<Array<string | number | null>>, b: Basis): void {
  if (rows.length > ROW_LIMIT && !section.limitations.includes('rows_limited')) section.limitations.push('rows_limited')
  section.tables.push({ id, columns, rows: rows.slice(0, ROW_LIMIT), basis: b } satisfies Table)
}

// ---- records that carry attribution ------------------------------------------------------------------------------------------------------

interface CampaignRecords {
  campaign: string
  source: string
  medium: string
  requests: number
  qualified: number
}

/** Quote requests and bookings made in the span whose sender arrived by a campaign, and how many of them the business took further. */
function campaignRecords(ctx: Ctx, span: Span): CampaignRecords[] {
  const params = [span.fromUtc, span.toUtc, ...opt(ctx.f.language)]
  const quotes = ctx.db.all<CampaignRecords>(
    `SELECT a.campaign AS campaign, a.source AS source, a.medium AS medium, COUNT(*) AS requests,
            SUM(CASE WHEN EXISTS (SELECT 1 FROM quotes q WHERE q.quote_request_id = r.id AND q.sent_at IS NOT NULL) THEN 1 ELSE 0 END) AS qualified
       FROM lead_attribution a JOIN quote_requests r ON r.id = a.quote_request_id
      WHERE r.created_at >= ? AND r.created_at < ? AND (? IS NULL OR r.language = ?) AND a.campaign IS NOT NULL GROUP BY a.campaign, a.source, a.medium`,
    params,
  )
  const bookings = ctx.db.all<CampaignRecords>(
    `SELECT a.campaign AS campaign, a.source AS source, a.medium AS medium, COUNT(*) AS requests, SUM(CASE WHEN b.status = 'completed' THEN 1 ELSE 0 END) AS qualified
       FROM lead_attribution a JOIN bookings b ON b.id = a.booking_id
      WHERE b.created_at >= ? AND b.created_at < ? AND (? IS NULL OR b.language = ?) AND a.campaign IS NOT NULL GROUP BY a.campaign, a.source, a.medium`,
    params,
  )
  return [...quotes, ...bookings]
}

// ---- acquisition --------------------------------------------------------------------------------------------------------------------------

const ACQUISITION_METRICS = ['growthVisits', 'growthNewVisits', 'growthReturningVisits', 'growthEngagedShare', 'growthSubmittingVisits']

export function acquisitionSection(ctx: Ctx): Section {
  const section = emptySection('acquisition')
  const coverage = coverageOf(ctx)
  describe(section, ctx, coverage)
  if (coverage.gap) return gapSection(section, coverage, ACQUISITION_METRICS)
  const visits = visitGroups(ctx, ctx.period)
  const before = coverage.previous ? visitGroups(ctx, coverage.previous) : null
  const counted = (id: string, keep: (g: VisitGroup) => boolean, limits: string[] = []) => figure(flow(id, 'actual', countVisits(visits, keep), before ? countVisits(before, keep) : null), basis('visits', limits))
  const total = countVisits(visits)
  const returning = countVisits(visits, (v) => v.is_returning === 1)
  const share = percent(countVisits(visits, engaged), total)
  section.metrics.push(
    counted('growthVisits', () => true, ['visit_is_one_tab']),
    counted('growthNewVisits', (v) => !v.is_returning, ['returning_this_browser_only']),
    counted('growthReturningVisits', (v) => v.is_returning === 1, ['returning_this_browser_only']),
    share === null
      ? figure(unavailable('growthEngagedShare', 'no_visits'), basis('visits'))
      : figure({ ...flow('growthEngagedShare', 'derived', share, before ? percent(countVisits(before, engaged), countVisits(before)) : null), changePercent: null }, basis('visits')),
    counted('growthSubmittingVisits', submitted, ['submissions_need_consent']),
  )
  section.series.push(visitSeries(ctx))
  const language = tallyBy(visits, (v) => [v.language])
  section.distributions.push(
    { id: 'visitsNewReturning', total, items: [{ key: 'new_visit', value: total - returning }, { key: 'returning_visit', value: returning }], basis: basis('visits', ['returning_this_browser_only']) } satisfies Distribution,
    { id: 'visitsByLanguage', total, items: language.map((g) => ({ key: g.key[0], value: g.tally.visits })), basis: basis('visits') },
  )
  const rowsOf = (groups: ReturnType<typeof tallyBy>, pick: Array<keyof Tally>) => groups.map((g) => [...g.key, ...pick.map((name) => g.tally[name])])
  table(section, 'acquisitionSources', ['source', 'medium', 'visits', 'engagedVisits', 'startedVisits', 'submittedVisits'], rowsOf(tallyBy(visits, (v) => [v.source, v.medium]), ['visits', 'engaged', 'started', 'submitted']), basis('visits', ['last_touch_is_this_visit']))
  table(section, 'acquisitionFirstTouch', ['source', 'medium', 'visits', 'submittedVisits'], rowsOf(tallyBy(visits, (v) => [v.first_source, v.first_medium]), ['visits', 'submitted']), basis('visits', ['first_touch_window']))
  table(section, 'referringDomains', ['domain', 'visits', 'engagedVisits', 'submittedVisits'], rowsOf(tallyBy(visits, (v) => (v.referrer_domain ? [v.referrer_domain] : null)), ['visits', 'engaged', 'submitted']), basis('visits', ['referrer_not_always_sent']))
  table(section, 'landingPages', ['page', 'visits', 'engagedVisits', 'startedVisits', 'submittedVisits'], rowsOf(tallyBy(visits, (v) => [v.landing_page]), ['visits', 'engaged', 'started', 'submitted']), basis('visits'))

  // Campaigns: the visits that arrived with a campaign word, and the records made in the period that carry the same campaign.
  const campaigns = new Map<string, Array<string | number>>()
  for (const group of tallyBy(visits, (v) => (v.campaign ? [v.campaign, v.source, v.medium] : null))) {
    campaigns.set(JSON.stringify(group.key), [...group.key, group.tally.visits, group.tally.engaged, group.tally.started, group.tally.submitted, 0, 0])
  }
  for (const record of campaignRecords(ctx, ctx.period)) {
    const key = JSON.stringify([record.campaign, record.source, record.medium])
    const row = campaigns.get(key) ?? [record.campaign, record.source, record.medium, 0, 0, 0, 0, 0, 0]
    row[7] = (row[7] as number) + record.requests
    row[8] = (row[8] as number) + record.qualified
    campaigns.set(key, row)
  }
  table(section, 'campaigns', ['campaign', 'source', 'medium', 'visits', 'engagedVisits', 'startedVisits', 'submittedVisits', 'requests', 'qualified'], [...campaigns.values()].sort((a, b) => (b[3] as number) - (a[3] as number) || String(a[0]).localeCompare(String(b[0]))), basis('visits', ['campaign_records_by_record_date', 'qualified_definition']))
  table(section, 'campaignContent', ['campaign', 'content', 'visits', 'submittedVisits'], rowsOf(tallyBy(visits, (v) => (v.content ? [v.campaign ?? '', v.content] : null)), ['visits', 'submitted']), basis('visits'))
  section.limitations.push(...coverage.limits, 'attribution_incomplete', 'no_revenue_attribution')
  return section
}

function visitSeries(ctx: Ctx): Series {
  const { granularity, buckets } = bucketsOf(ctx.period, ctx.period.zone)
  const hours = ctx.db.all<{ hour: string; visits: number }>(
    'SELECT started_hour AS hour, COUNT(*) AS visits FROM analytics_visits WHERE started_hour >= ? AND started_hour < ? AND (? IS NULL OR language = ?) GROUP BY started_hour ORDER BY started_hour',
    [ctx.period.fromUtc, ctx.period.toUtc, ...opt(ctx.f.language)],
  )
  let at = 0
  const points = buckets.map((bucket) => {
    let value = 0
    while (at < hours.length && hours[at].hour < bucket.toUtc) {
      if (hours[at].hour >= bucket.fromUtc) value += hours[at].visits
      at += 1
    }
    return { key: bucket.key, from: bucket.from, to: bucket.to, value }
  })
  return { id: 'growthVisitsSeries', granularity, unit: 'count', points, basis: basis('visits') }
}

// ---- engagement ---------------------------------------------------------------------------------------------------------------------------

/** Events that happened in the span, from visits in the chosen language. */
const IN_SPAN = 'FROM analytics_events e WHERE e.hour >= ? AND e.hour < ? AND (? IS NULL OR e.language = ?)'
const sql = { inSpan: IN_SPAN }

interface Counted {
  key: string
  events: number
  visits: number
}

const params = (ctx: Ctx, span: Span, name: string): Array<string | null> => [span.fromUtc, span.toUtc, ...opt(ctx.f.language), name]

const countOf = (ctx: Ctx, span: Span, name: string): number => ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n ${sql.inSpan} AND e.name = ?`, params(ctx, span, name))?.n ?? 0
const visitCountOf = (ctx: Ctx, span: Span, name: string): number => ctx.db.get<{ n: number }>(`SELECT COUNT(DISTINCT e.visit_id) AS n ${sql.inSpan} AND e.name = ?`, params(ctx, span, name))?.n ?? 0

/** One event grouped by one of its values (a constant path chosen here, never input). */
function byProp(ctx: Ctx, name: string, prop: 'service' | 'plan' | 'extra' | 'project' | 'experiment' | 'cta' | 'channel' | 'language'): Counted[] {
  return ctx.db.all<Counted>(`SELECT json_extract(e.props, ?) AS key, COUNT(*) AS events, COUNT(DISTINCT e.visit_id) AS visits ${sql.inSpan} AND e.name = ? GROUP BY key ORDER BY events DESC, key`, [`$.${prop}`, ...params(ctx, ctx.period, name)])
}
const byPage = (ctx: Ctx, name: string): Counted[] => ctx.db.all<Counted>(`SELECT e.page AS key, COUNT(*) AS events, COUNT(DISTINCT e.visit_id) AS visits ${sql.inSpan} AND e.name = ? GROUP BY e.page ORDER BY events DESC, key`, params(ctx, ctx.period, name))

const DEMO_PAGE = /^\/work\/([a-z0-9-]+)\/demo$/
const PROJECT_PAGE = /^\/work\/([a-z0-9-]+)$/

const ENGAGEMENT_METRICS = ['growthPageViews', 'growthProjectViews', 'growthDemoViews', 'growthLabLaunches', 'growthComparisonVisits', 'growthConfiguratorVisits', 'growthCtaClicks', 'growthContactClicks']

export function engagementSection(ctx: Ctx): Section {
  const section = emptySection('engagement')
  const coverage = coverageOf(ctx)
  describe(section, ctx, coverage)
  if (coverage.gap) return gapSection(section, coverage, ENGAGEMENT_METRICS)
  const demoViews = (span: Span): number => ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n ${sql.inSpan} AND e.name = ? AND e.page LIKE '/work/%/demo'`, params(ctx, span, 'page_viewed'))?.n ?? 0
  const measure = (id: string, value: (span: Span) => number, limits: string[] = []) => figure(flow(id, 'actual', value(ctx.period), coverage.previous ? value(coverage.previous) : null), basis('visit_events', limits))
  section.metrics.push(
    measure('growthPageViews', (span) => countOf(ctx, span, 'page_viewed')),
    measure('growthProjectViews', (span) => countOf(ctx, span, 'project_opened')),
    measure('growthDemoViews', demoViews, ['demo_milestones_not_measured']),
    measure('growthLabLaunches', (span) => countOf(ctx, span, 'lab_experience_opened')),
    measure('growthComparisonVisits', (span) => visitCountOf(ctx, span, 'comparison_viewed')),
    measure('growthConfiguratorVisits', (span) => visitCountOf(ctx, span, 'configurator_started')),
    measure('growthCtaClicks', (span) => countOf(ctx, span, 'cta_clicked'), ['marked_actions_only']),
    measure('growthContactClicks', (span) => countOf(ctx, span, 'contact_link_clicked'), ['click_is_not_contact']),
  )

  const pages = byPage(ctx, 'page_viewed')
  table(section, 'topPages', ['page', 'views', 'visits'], pages.map((p) => [p.key, p.events, p.visits]), basis('visit_events'))

  const projects = new Map<string, [string, number, number, number, number]>()
  const projectRow = (slug: string) => {
    let row = projects.get(slug)
    if (!row) projects.set(slug, (row = [slug, 0, 0, 0, 0]))
    return row
  }
  for (const item of byProp(ctx, 'project_opened', 'project')) Object.assign(projectRow(item.key), { 1: item.events, 2: item.visits })
  for (const item of byPage(ctx, 'cta_clicked')) {
    const slug = PROJECT_PAGE.exec(item.key)?.[1]
    if (slug) projectRow(slug)[3] += item.events
  }
  for (const item of pages) {
    const slug = DEMO_PAGE.exec(item.key)?.[1]
    if (slug) projectRow(slug)[4] += item.events
  }
  table(section, 'projectEngagement', ['project', 'views', 'visits', 'ctaClicks', 'demoViews'], [...projects.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])), basis('visit_events', ['marked_actions_only']))

  table(section, 'serviceInterest', ['service', 'views', 'visits'], byProp(ctx, 'service_viewed', 'service').map((s) => [s.key, s.events, s.visits]), basis('visit_events'))

  const plans = new Map<string, [string, number, number, number, number]>()
  const planRow = (code: string) => {
    let row = plans.get(code)
    if (!row) plans.set(code, (row = [code, 0, 0, 0, 0]))
    return row
  }
  for (const item of byProp(ctx, 'package_viewed', 'plan')) planRow(item.key)[1] = item.events
  for (const item of byProp(ctx, 'package_selected', 'plan')) planRow(item.key)[2] = item.events
  for (const item of byProp(ctx, 'comparison_used', 'plan')) planRow(item.key)[3] = item.events
  for (const item of byProp(ctx, 'recommendation_viewed', 'plan')) planRow(item.key)[4] = item.events
  table(section, 'packageInterest', ['plan', 'pageViews', 'selections', 'comparisonChoices', 'recommendations'], [...plans.values()].sort((a, b) => b[1] + b[2] - (a[1] + a[2]) || a[0].localeCompare(b[0])), basis('visit_events', ['interest_is_not_a_request']))
  table(section, 'addonInterest', ['extra', 'selections', 'visits'], byProp(ctx, 'addon_selected', 'extra').map((s) => [s.key, s.events, s.visits]), basis('visit_events', ['interest_is_not_a_request']))

  const touched = new Map(byProp(ctx, 'lab_interaction', 'experiment').map((item) => [item.key, item.visits]))
  table(section, 'labEngagement', ['experiment', 'launches', 'visits', 'interactedVisits'], byProp(ctx, 'lab_experience_opened', 'experiment').map((s) => [s.key, s.events, s.visits, touched.get(s.key) ?? 0]), basis('visit_events', ['interaction_is_first_touch']))

  const distribution = (id: string, items: Counted[], b: Basis) => section.distributions.push({ id, total: items.reduce((sum, item) => sum + item.events, 0), items: items.map((item) => ({ key: item.key, value: item.events })), basis: b })
  distribution('ctaByName', byProp(ctx, 'cta_clicked', 'cta'), basis('visit_events', ['marked_actions_only']))
  distribution('contactByChannel', byProp(ctx, 'contact_link_clicked', 'channel'), basis('visit_events', ['click_is_not_contact']))
  distribution('languageChoices', byProp(ctx, 'language_selected', 'language'), basis('visit_events'))
  section.limitations.push(...coverage.limits, 'demo_milestones_not_measured', 'views_are_not_readers')
  return section
}

// ---- conversion --------------------------------------------------------------------------------------------------------------------------

export interface GrowthFunnel {
  id: 'quote' | 'consultation'
  stages: Array<{ stage: (typeof FUNNEL_STAGES)[number]; count: number; conversionFromPrevious: number | null; shareOfVisits: number | null }>
}

export function funnelOf(id: GrowthFunnel['id'], visits: readonly VisitGroup[], stageOf: (v: VisitGroup) => number): GrowthFunnel {
  const reached = FUNNEL_STAGES.map(() => 0)
  for (const visit of visits) {
    const last = stageOf(visit)
    for (let stage = 0; stage <= last; stage += 1) reached[stage] += visit.visits
  }
  return {
    id,
    stages: FUNNEL_STAGES.map((stage, index) => ({
      stage,
      count: reached[index],
      conversionFromPrevious: index === 0 ? null : percent(reached[index], reached[index - 1]),
      shareOfVisits: index === 0 ? null : percent(reached[index], reached[0]),
    })),
  }
}

interface RecordCounts {
  received: number
  attributed: number
  qualified: number
}

/** The records made in the period: how many carry attribution (their sender had agreed to measurement), and how many of those the business took further. */
function recordsIn(ctx: Ctx, kind: 'quote' | 'consultation'): RecordCounts {
  const params = [ctx.period.fromUtc, ctx.period.toUtc, ...opt(ctx.f.language)]
  const row =
    kind === 'quote'
      ? ctx.db.get<RecordCounts>(
          `SELECT COUNT(*) AS received, COUNT(a.quote_request_id) AS attributed,
                  COALESCE(SUM(CASE WHEN a.quote_request_id IS NOT NULL AND EXISTS (SELECT 1 FROM quotes q WHERE q.quote_request_id = r.id AND q.sent_at IS NOT NULL) THEN 1 ELSE 0 END), 0) AS qualified
             FROM quote_requests r LEFT JOIN lead_attribution a ON a.quote_request_id = r.id WHERE r.created_at >= ? AND r.created_at < ? AND (? IS NULL OR r.language = ?)`,
          params,
        )
      : ctx.db.get<RecordCounts>(
          `SELECT COUNT(*) AS received, COUNT(a.booking_id) AS attributed, COALESCE(SUM(CASE WHEN a.booking_id IS NOT NULL AND b.status = 'completed' THEN 1 ELSE 0 END), 0) AS qualified
             FROM bookings b LEFT JOIN lead_attribution a ON a.booking_id = b.id WHERE b.created_at >= ? AND b.created_at < ? AND (? IS NULL OR b.language = ?)`,
          params,
        )
  return row ?? { received: 0, attributed: 0, qualified: 0 }
}

const CONVERSION_METRICS = ['growthQuoteSubmissions', 'growthBookingSubmissions', 'growthContactSubmissions', 'growthQuoteConsentShare', 'growthBookingConsentShare']

export function conversionSection(ctx: Ctx): Section {
  const section = emptySection('conversion')
  const coverage = coverageOf(ctx)
  describe(section, ctx, coverage)
  if (coverage.gap) return gapSection(section, coverage, CONVERSION_METRICS)
  const submissions = (id: string, name: string) => figure(flow(id, 'actual', countOf(ctx, ctx.period, name), coverage.previous ? countOf(ctx, coverage.previous, name) : null), basis('server_submissions', ['submissions_need_consent']))
  const quoteRecords = recordsIn(ctx, 'quote')
  const bookingRecords = recordsIn(ctx, 'consultation')
  const consentShare = (id: string, records: RecordCounts): Metric => {
    const value = percent(records.attributed, records.received)
    const metric = value === null ? unavailable(id, 'no_records') : { ...flow(id, 'derived', value, null), comparison: 'none' as const }
    return figure(metric, basis('business_records', ['consent_share_shows_coverage']))
  }
  section.metrics.push(
    submissions('growthQuoteSubmissions', 'quote_received'),
    submissions('growthBookingSubmissions', 'booking_received'),
    submissions('growthContactSubmissions', 'contact_received'),
    consentShare('growthQuoteConsentShare', quoteRecords),
    consentShare('growthBookingConsentShare', bookingRecords),
  )
  const visits = visitGroups(ctx, ctx.period)
  const funnels = [funnelOf('quote', visits, quoteStage), funnelOf('consultation', visits, bookingStage)]
  section.extra = { ...section.extra, funnels }
  for (const funnel of funnels) {
    table(section, funnel.id === 'quote' ? 'quoteFunnel' : 'consultationFunnel', ['stage', 'visits', 'fromPreviousPercent', 'shareOfVisitsPercent'], funnel.stages.map((s) => [s.stage, s.count, s.conversionFromPrevious, s.shareOfVisits]), basis('visits', ['furthest_stage_counts_earlier', funnel.id === 'quote' ? 'quote_funnel_definition' : 'consultation_funnel_definition']))
  }
  table(
    section,
    'qualifiedLeads',
    ['kind', 'received', 'withAttribution', 'qualified'],
    [
      ['quote_request', quoteRecords.received, quoteRecords.attributed, quoteRecords.qualified],
      ['consultation_booking', bookingRecords.received, bookingRecords.attributed, bookingRecords.qualified],
    ],
    basis('business_records', ['qualified_definition', 'qualified_can_still_change']),
  )
  section.limitations.push(...coverage.limits, 'visit_funnel_not_person_funnel', 'accepted_is_not_revenue', 'qualified_not_visit_linked')
  return section
}
