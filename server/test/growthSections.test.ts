import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CONTACT_CHANNELS, CTA_IDS } from '../src/modules/analytics/visitorModel.ts'
import { judge, RULES } from '../src/modules/analytics/insights.ts'
import { SECTIONS, type Section } from '../src/modules/analytics/model.ts'
import { buildSectionFor } from '../src/modules/analytics/service.ts'
import { at, event, send, touch, visit } from './growthKit.ts'
import { quote, startServer, type TestServer } from './helpers.ts'
import { makeKit as makeQuotes } from './quotationKit.ts'

/**
 * PROMPT 39: the four visitor sections of the business analytics, counted from data put in through the real endpoints at known times, so every figure below is checked
 * against what was sent: the funnels by furthest stage, acquisition and campaigns, engagement, the qualified requests from the quotation workflow, the periods that
 * cannot be answered (unavailable, never zero), filters, the observation rules and their minimum samples, permissions, the CSV file, and the screen's words.
 */

const GROWTH = ['acquisition', 'engagement', 'conversion', 'insights'] as const
const ALL = { requests: true, clients: true, system: true }
const NONE = { requests: false, clients: false, system: false }

let server: TestServer
const refs: { requestId: string } = { requestId: '' }

const build = (name: (typeof GROWTH)[number], query: string, access = ALL, s: TestServer = server): Section => buildSectionFor(s.app.context, access, name, new URLSearchParams(query)).section
const metric = (section: Section, id: string) => section.metrics.find((m) => m.id === id)!
const table = (section: Section, id: string) => section.tables.find((t) => t.id === id)!
const rowOf = (section: Section, id: string, ...key: Array<string | null>) => table(section, id).rows.find((row) => key.every((value, index) => row[index] === value))
const CURRENT = 'period=custom&from=2026-11-17&to=2026-11-23'

const spring = touch({ source: 'newsletter', medium: 'email', campaign: 'spring' })

/**
 * The data: collection starts on 5 November; two visits in the previous week (11–16 November); six in the week examined (18 November):
 *   A looked at the home page only; B explored a project and used its button; C looked at a service (spring campaign); D began a quote form (spring);
 *   E began a quote form and sent a request (spring); F, a returning Dutch visitor, chose a consultation time. One more request is made without measurement.
 */
beforeAll(async () => {
  server = await startServer({ env: { ANALYTICS_COLLECTION: 'true', PUBLIC_URL: 'https://site.test' } })
  at(server, '2026-11-05T09:00:00.000Z')
  await send(server, visit(), [event('page_viewed')])
  at(server, '2026-11-12T09:00:00.000Z')
  await send(server, visit(), [event('page_viewed')])
  await send(server, visit(), [event('shop_opened', {}, '/services')])
  at(server, '2026-11-18T09:00:00.000Z')
  await send(server, visit(), [event('page_viewed')])
  await send(server, visit({ touch: touch({ source: 'google.com', medium: 'referral', referrer: 'google.com' }), landing: '/work' }), [
    event('page_viewed', {}, '/work'),
    event('project_opened', { project: 'spendly' }, '/work/spendly'),
    event('cta_clicked', { cta: 'project-contact' }, '/work/spendly'),
    event('page_viewed', {}, '/work/spendly/demo'),
  ])
  await send(server, visit({ touch: spring, landing: '/services/website' }), [event('service_viewed', { service: 'website' }, '/services/website')])
  await send(server, visit({ touch: spring, landing: '/configure' }), [event('form_started', { form: 'quote' }, '/configure')])
  const e = visit({ touch: spring, landing: '/services' })
  await send(server, e, [event('package_viewed', { plan: 'launch' }, '/services/packages/launch'), event('form_started', { form: 'quote' }, '/configure')])
  const submitted = await server.api('/api/quote-requests', { body: quote({ measurement: { v: 1, visit: e } }) })
  expect(submitted.status, submitted.text).toBe(201)
  refs.requestId = server.db.get<{ id: string }>('SELECT id FROM quote_requests WHERE reference = ?', [submitted.json.data.reference])!.id
  await send(server, visit({ language: 'nl', returning: true, landing: '/consultation' }), [event('booking_started', {}, '/consultation'), event('booking_slot_selected', { type: 'discovery' }, '/consultation')])
  expect((await server.api('/api/quote-requests', { body: quote({ email: 'other@example.com', description: 'Another request, from a visitor who did not agree to measurement.' }) })).status).toBe(201)
}, 60_000)
afterAll(async () => {
  await server.close()
})

describe('acquisition', () => {
  it('counts the visits of the period, new and returning, the share that did something and the submitting visits, compared with a fully covered week before', () => {
    const s = build('acquisition', CURRENT)
    expect(Object.fromEntries(s.metrics.map((m) => [m.id, [m.value, m.previous]]))).toEqual({
      growthVisits: [6, 2],
      growthNewVisits: [5, 2],
      growthReturningVisits: [1, 0],
      growthEngagedShare: [83.3, 50],
      growthSubmittingVisits: [1, 0],
    })
    expect(s.series[0].points.map((p) => p.value)).toEqual([0, 6, 0, 0, 0, 0, 0])
    expect(s.limitations).toEqual(expect.arrayContaining(['consented_visits_only', 'attribution_incomplete', 'no_revenue_attribution']))
    expect(metric(s, 'growthVisits').basis).toEqual({ source: 'visits', filters: ['period', 'language'], limits: ['visit_is_one_tab'] })
  })

  it('groups by source, first touch, referring site, landing page and campaign, with the qualified requests from the business records', () => {
    const s = build('acquisition', CURRENT)
    expect(rowOf(s, 'acquisitionSources', 'newsletter', 'email')).toEqual(['newsletter', 'email', 3, 3, 2, 1])
    expect(rowOf(s, 'acquisitionSources', 'direct', 'none')).toEqual(['direct', 'none', 2, 1, 1, 0])
    expect(rowOf(s, 'referringDomains', 'google.com')).toEqual(['google.com', 1, 1, 0])
    expect(rowOf(s, 'landingPages', '/configure')).toEqual(['/configure', 1, 1, 1, 0])
    expect(rowOf(s, 'campaigns', 'spring', 'newsletter', 'email')).toEqual(['spring', 'newsletter', 'email', 3, 3, 2, 1, 1, 0])
    expect(rowOf(s, 'acquisitionFirstTouch', 'newsletter', 'email')).toEqual(['newsletter', 'email', 3, 1])
  })

  it('narrows to the visit language, and asks no other filter of the data', () => {
    const nl = build('acquisition', `${CURRENT}&language=nl`)
    expect(metric(nl, 'growthVisits')).toMatchObject({ value: 1, previous: 0 })
    expect(metric(nl, 'growthReturningVisits').value).toBe(1)
    expect(table(nl, 'campaigns').rows).toEqual([])
  })

  it('compares with the week before only when measurement covered the whole of it', () => {
    const s = build('acquisition', 'period=custom&from=2026-11-10&to=2026-11-16')
    expect(metric(s, 'growthVisits')).toMatchObject({ value: 2, previous: null, comparison: 'none' })
    expect(s.limitations).not.toContain('measurement_started_in_period')
    const early = build('acquisition', 'period=custom&from=2026-11-01&to=2026-11-07')
    expect(early.limitations).toContain('measurement_started_in_period')
    expect(metric(early, 'growthVisits').value).toBe(1)
  })

  it('draws the days in the business time zone', async () => {
    const owner = await server.signIn('admin', 'zone@site.test')
    const saved = await server.api('/api/admin/booking-settings', { method: 'PUT', headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrf }, body: { timeZone: 'Pacific/Auckland' } })
    expect(saved.status, saved.text).toBe(200)
    // 09:00 UTC on 18 November is the 18th in Auckland too (22:00); 09:00 UTC on the 12th as well. A visit at 11:00 UTC would be the next day there.
    const auckland = build('acquisition', CURRENT)
    expect(auckland.series[0].points.map((p) => p.value)).toEqual([0, 6, 0, 0, 0, 0, 0])
    expect(buildSectionFor(server.app.context, ALL, 'acquisition', new URLSearchParams(CURRENT)).meta.period.zone).toBe('Pacific/Auckland')
    await server.api('/api/admin/booking-settings', { method: 'PUT', headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrf }, body: { timeZone: 'UTC' } })
  })
})

describe('the funnels', () => {
  const stages = (section: Section, id: string) => (section.extra!.funnels as Array<{ id: string; stages: Array<{ count: number; conversionFromPrevious: number | null }> }>).find((f) => f.id === id)!.stages

  it('counts each visit by the furthest stage it reached, so the funnel only narrows', () => {
    const s = build('conversion', CURRENT)
    expect(stages(s, 'quote').map((stage) => stage.count)).toEqual([6, 4, 3, 2, 1])
    expect(stages(s, 'quote').map((stage) => stage.conversionFromPrevious)).toEqual([null, 66.7, 75, 66.7, 50])
    // Consultations: B, C and E looked at content (E a package page), F chose a time.
    expect(stages(s, 'consultation').map((stage) => stage.count)).toEqual([6, 4, 1, 1, 0])
    expect(table(s, 'quoteFunnel').rows.map((row) => row[1])).toEqual([6, 4, 3, 2, 1])
    expect(table(s, 'consultationFunnel').rows[4]).toEqual(['submitted', 0, 0, 0])
  })

  it('counts submissions from the server’s own record, and says what share of all requests carries arrival data', () => {
    const s = build('conversion', CURRENT)
    expect(metric(s, 'growthQuoteSubmissions').value).toBe(1)
    expect(metric(s, 'growthBookingSubmissions').value).toBe(0)
    expect(metric(s, 'growthQuoteConsentShare')).toMatchObject({ value: 50, comparison: 'none' })
    expect(metric(s, 'growthBookingConsentShare')).toMatchObject({ state: 'unavailable', value: null, reason: 'no_records' })
    expect(rowOf(s, 'qualifiedLeads', 'quote_request')).toEqual(['quote_request', 2, 1, 0])
  })

  it('counts a request as qualified once a quotation has been sent for it, and nothing before', async () => {
    const owner = await server.signIn('admin', 'quotes@site.test')
    const quotes = makeQuotes(server, owner)
    const draft = await quotes.send('POST', `/api/admin/quote-requests/${refs.requestId}/quotes`)
    expect(draft.status, draft.text).toBe(201)
    const quoteId = draft.json.data.quotation.id as string
    expect(rowOf(build('conversion', CURRENT), 'qualifiedLeads', 'quote_request')![3]).toBe(0)
    const { draftBody } = await import('./quotationKit.ts')
    expect((await quotes.send('PUT', `/api/admin/quotes/${quoteId}`, draftBody())).status).toBe(200)
    expect((await quotes.send('POST', `/api/admin/quotes/${quoteId}/send`, { note: 'x' })).status).toBe(200)
    expect(rowOf(build('conversion', CURRENT), 'qualifiedLeads', 'quote_request')).toEqual(['quote_request', 2, 1, 1])
    expect(rowOf(build('acquisition', CURRENT), 'campaigns', 'spring', 'newsletter', 'email')!.slice(7)).toEqual([1, 1])
  })
})

describe('engagement', () => {
  it('counts views, projects with their button uses and demo views, services, packages and clicks from the events of the period', () => {
    const s = build('engagement', CURRENT)
    expect(Object.fromEntries(s.metrics.map((m) => [m.id, m.value]))).toEqual({ growthPageViews: 3, growthProjectViews: 1, growthDemoViews: 1, growthLabLaunches: 0, growthComparisonVisits: 0, growthConfiguratorVisits: 0, growthCtaClicks: 1, growthContactClicks: 0 })
    expect(rowOf(s, 'projectEngagement', 'spendly')).toEqual(['spendly', 1, 1, 1, 1])
    expect(rowOf(s, 'serviceInterest', 'website')).toEqual(['website', 1, 1])
    expect(rowOf(s, 'packageInterest', 'launch')).toEqual(['launch', 1, 0, 0, 0])
    expect(s.limitations).toContain('demo_milestones_not_measured')
  })
})

describe('periods that cannot be answered are unavailable, never zero', () => {
  const unavailableFor = (query: string, reason: string) => {
    for (const name of GROWTH) {
      const s = build(name, query)
      for (const m of s.metrics) expect(m, `${name}.${m.id}`).toMatchObject({ state: 'unavailable', value: null, reason })
      expect([s.tables, s.series, s.distributions], name).toEqual([[], [], []])
      expect(s.limitations, name).toContain(reason)
    }
  }

  it('before measurement began, and older than the retention period', () => {
    unavailableFor('period=custom&from=2026-10-01&to=2026-10-07', 'before_collection')
    unavailableFor('period=custom&from=2026-01-01&to=2026-01-07', 'older_than_retention')
  })

  it('with nothing recorded yet, and with collection off', async () => {
    const empty = await startServer({ env: { ANALYTICS_COLLECTION: 'true' }, seed: false })
    const off = await startServer({ seed: false })
    for (const [s, reason] of [
      [empty, 'no_data_yet'],
      [off, 'collection_off'],
    ] as const) {
      const section = build('acquisition', 'period=last_30_days', ALL, s)
      expect(metric(section, 'growthVisits')).toMatchObject({ state: 'unavailable', value: null, reason })
      expect(build('insights', 'period=last_30_days', ALL, s).extra?.insights).toBeUndefined()
    }
    await empty.close()
    await off.close()
  })

  it('counts a real zero for a covered period in which nothing happened', () => {
    const s = build('conversion', 'period=custom&from=2026-11-13&to=2026-11-14')
    expect(metric(s, 'growthQuoteSubmissions')).toMatchObject({ state: 'available', value: 0 })
    expect(metric(s, 'growthQuoteConsentShare')).toMatchObject({ state: 'unavailable', reason: 'no_records' })
    expect(metric(build('acquisition', 'period=custom&from=2026-11-13&to=2026-11-14'), 'growthEngagedShare')).toMatchObject({ state: 'unavailable', reason: 'no_visits' })
  })
})

describe('what a visit did is kept on the visit', () => {
  it('adds up over several requests: a later event never takes an earlier stage away', async () => {
    const s = await startServer({ env: { ANALYTICS_COLLECTION: 'true' }, seed: false })
    const one = visit()
    await send(s, one, [event('service_viewed', { service: 'website' }, '/services/website')])
    await send(s, one, [event('booking_started', {}, '/consultation')])
    await send(s, one, [event('page_viewed')])
    expect(s.db.all('SELECT saw_content, saw_offer, quote_start, booking_interest, booking_start, event_count FROM analytics_visits', [])).toEqual([
      { saw_content: 1, saw_offer: 1, quote_start: 0, booking_interest: 1, booking_start: 0, event_count: 3 },
    ])
    await s.close()
  })

  it('counts every one of many identical visits, everywhere, and narrows visits and events to the chosen language', async () => {
    const s = await startServer({ env: { ANALYTICS_COLLECTION: 'true' }, seed: false })
    const looked = () => event('service_viewed', { service: 'website' }, '/services/website')
    for (let i = 0; i < 3; i += 1) await send(s, visit({ touch: spring }), [looked()])
    await send(s, visit({ touch: spring, language: 'nl' }), [looked()])
    const of = (name: (typeof GROWTH)[number], query = 'period=today') => build(name, query, ALL, s)
    const quoteFunnel = of('conversion').tables.find((x) => x.id === 'quoteFunnel')!
    expect(quoteFunnel.rows.map((row) => row[1])).toEqual([4, 4, 4, 0, 0])
    const acquisition = of('acquisition')
    expect(metric(acquisition, 'growthVisits').value).toBe(4)
    expect(rowOf(acquisition, 'acquisitionSources', 'newsletter', 'email')).toEqual(['newsletter', 'email', 4, 4, 0, 0])
    expect(acquisition.series[0].points.reduce((sum, point) => sum + (point.value ?? 0), 0)).toBe(4)
    expect(rowOf(of('engagement'), 'serviceInterest', 'website')).toEqual(['website', 4, 4])
    expect(rowOf(of('engagement', 'period=today&language=nl'), 'serviceInterest', 'website')).toEqual(['website', 1, 1])
    expect(metric(of('acquisition', 'period=today&language=nl'), 'growthVisits').value).toBe(1)
    await s.close()
  })

  it('counts a project visit once, and only a button used on that project’s own page, in the chosen language', async () => {
    const s = await startServer({ env: { ANALYTICS_COLLECTION: 'true' }, seed: false })
    const gamma = () => event('project_opened', { project: 'gamma' }, '/work/gamma')
    const click = (page: string) => event('cta_clicked', { cta: 'project-contact' }, page)
    await send(s, visit(), [gamma(), gamma(), click('/work/gamma'), click('/work/gamma')])
    await send(s, visit(), [gamma(), click('/work/gamma/demo')])
    await send(s, visit(), [gamma(), click('/work/delta')])
    await send(s, visit({ language: 'nl' }), [gamma(), click('/work/gamma')])
    await send(s, visit(), [click('/work/epsilon')])
    const projects = (query: string) =>
      (build('insights', query, ALL, s).extra!.insights as Array<{ rule: string; subject: string | null; base: number; reached: number }>).filter((i) => i.rule === 'project_low_action').map((i) => [i.subject, i.base, i.reached])
    expect(projects('period=today')).toEqual([['gamma', 4, 2]])
    expect(projects('period=today&language=nl')).toEqual([['gamma', 1, 1]])
    await s.close()
  })
})

describe('observations', () => {
  it('judge only a base of at least the minimum, speak only below the share, and show the sample', () => {
    const { minimum, below } = RULES.quote_starts_few_submissions
    expect(judge('quote_starts_few_submissions', minimum - 1, 0)).toMatchObject({ status: 'insufficient', base: minimum - 1, sharePercent: 0 })
    expect(judge('quote_starts_few_submissions', minimum, 0).status).toBe('observed')
    expect(judge('quote_starts_few_submissions', minimum, (minimum * below) / 100).status).toBe('not_observed')
    expect(judge('quote_starts_few_submissions', 0, 0)).toMatchObject({ status: 'insufficient', sharePercent: null })
  })

  it('on little data say only that there is not enough', () => {
    const s = build('insights', CURRENT)
    const insights = s.extra!.insights as Array<{ status: string; base: number }>
    expect(insights.length).toBeGreaterThanOrEqual(5)
    expect(insights.filter((i) => i.status !== 'insufficient')).toEqual([])
    expect(table(s, 'insightRules').rows.every((row) => row[7] === 'insufficient')).toBe(true)
  })

  it('observe, from enough visits, a campaign that did little, services without quote forms and a project without actions; a share at the threshold is not observed', async () => {
    const s = await startServer({ env: { ANALYTICS_COLLECTION: 'true' }, seed: false })
    const cold = touch({ source: 'ads', medium: 'cpc', campaign: 'cold' })
    for (let i = 0; i < 30; i += 1) await send(s, visit({ touch: cold }), [event('page_viewed')])
    for (let i = 0; i < 50; i += 1) await send(s, visit(), [event('service_viewed', { service: 'website' }, '/services/website'), ...(i === 0 ? [event('form_started', { form: 'quote' }, '/configure')] : [])])
    for (let i = 0; i < 30; i += 1) await send(s, visit(), [event('project_opened', { project: 'alpha' }, '/work/alpha')])
    for (let i = 0; i < 100; i += 1) await send(s, visit(), [event('project_opened', { project: 'beta' }, '/work/beta'), ...(i < 3 ? [event('cta_clicked', { cta: 'project-contact' }, '/work/beta')] : [])])
    const insights = build('insights', 'period=today', ALL, s).extra!.insights as Array<{ rule: string; subject: string | null; status: string; base: number; reached: number }>
    const one = (rule: string, subject: string | null = null) => insights.find((i) => i.rule === rule && i.subject === subject)
    expect(one('services_few_quote_starts')).toMatchObject({ status: 'observed', base: 50, reached: 1 })
    expect(one('campaign_low_engagement', 'cold')).toMatchObject({ status: 'observed', base: 30, reached: 0 })
    expect(one('project_low_action', 'alpha')).toMatchObject({ status: 'observed', base: 30, reached: 0 })
    expect(one('project_low_action', 'beta')).toMatchObject({ status: 'not_observed', base: 100, reached: 3 })
    expect(one('quote_starts_few_submissions')).toMatchObject({ status: 'insufficient', base: 1 })
    await s.close()
  }, 60_000)
})

describe('who may read them, and what they hold', () => {
  it('needs the permission to read requests; without a session there is nothing', async () => {
    for (const name of GROWTH) expect(build(name, CURRENT, NONE)).toMatchObject({ state: 'not_permitted', metrics: [], tables: [] })
    expect((await server.api('/api/admin/analytics?section=acquisition')).status).toBe(401)
    const editor = await server.signIn('editor', 'editor@site.test')
    const reply = await server.api(`/api/admin/analytics?section=acquisition&${CURRENT}`, { headers: { Cookie: editor.cookie } })
    expect(reply.status, reply.text).toBe(200)
    expect(reply.headers.get('cache-control')).toBe('private, no-store')
  })

  it('holds no name, address, reference or visit id: aggregates only, on screen and in the CSV file', async () => {
    const editor = await server.signIn('editor', 'csv@site.test')
    const ids = server.db.all<{ id: string }>('SELECT id FROM analytics_visits').map((row) => row.id)
    const references = server.db.all<{ reference: string }>('SELECT reference FROM quote_requests').map((row) => row.reference)
    for (const name of GROWTH) {
      const answer = JSON.stringify(build(name, CURRENT))
      const csv = await (await server.fetch(`/api/admin/analytics/export?report=${name}&${CURRENT}`, { headers: { Cookie: editor.cookie } })).text()
      expect(csv, name).toContain(`# Report: ${name}`)
      for (const forbidden of [...ids, ...references, 'anna@example.com', 'other@example.com', 'Anna Kov', 'bakery']) {
        expect(answer, `${name} ${forbidden}`).not.toContain(forbidden)
        expect(csv, `${name} ${forbidden}`).not.toContain(forbidden)
      }
    }
    const funnel = await (await server.fetch(`/api/admin/analytics/export?report=conversion&${CURRENT}`, { headers: { Cookie: editor.cookie } })).text()
    expect(funnel).toContain('[table:quoteFunnel]')
    expect(funnel).toMatch(/\nvisits,6,/)
  })

  it('takes no other filter than the period and the language', async () => {
    const owner = await server.signIn('admin', 'filters@site.test')
    expect((await server.api('/api/admin/analytics?section=acquisition&source=newsletter', { headers: { Cookie: owner.cookie } })).status).toBe(422)
    // The visitor sections are the last five: the four of PROMPT 39 and, before the observations, the landing pages of PROMPT 40 (their own test file).
    expect(SECTIONS.slice(-5)).toEqual(['acquisition', 'engagement', 'conversion', 'landings', 'insights'])
  })
})

describe('the screen has words for everything the server can send', () => {
  it('in every language: figures, tables, columns, charts, limitations, reasons, sources, rules, stages and buttons', async () => {
    const words = await import(/* @vite-ignore */ pathToFileURL(join(process.cwd(), 'src/admin/i18n/analytics.ts')).href)
    const sections = [
      ...GROWTH.map((name) => build(name, CURRENT)),
      ...GROWTH.map((name) => build(name, 'period=custom&from=2026-10-01&to=2026-10-07')),
      ...GROWTH.map((name) => build(name, 'period=custom&from=2026-11-01&to=2026-11-07')),
    ]
    const need: Record<string, Set<string>> = { metrics: new Set(), tables: new Set(), columns: new Set(), series: new Set(), distributions: new Set(), limitations: new Set(), reasons: new Set(), keys: new Set() }
    const sources = new Set<string>()
    for (const s of sections) {
      for (const m of s.metrics) {
        need.metrics.add(m.id)
        if (m.reason) need.reasons.add(m.reason)
      }
      for (const t of s.tables) {
        need.tables.add(t.id)
        t.columns.forEach((column) => need.columns.add(column))
        t.rows.forEach((row) => row.forEach((value, index) => ['stage', 'rule', 'status', 'kind'].includes(t.columns[index]) && need.keys.add(String(value))))
      }
      for (const series of s.series) need.series.add(series.id)
      for (const d of s.distributions) {
        need.distributions.add(d.id)
        if (d.id !== 'visitsByLanguage' && d.id !== 'languageChoices') d.items.forEach((item) => need.keys.add(item.key))
      }
      for (const code of s.limitations) need.limitations.add(code)
      for (const item of [...s.metrics, ...s.tables, ...s.series, ...s.distributions]) {
        if (!item.basis) continue
        sources.add(item.basis.source)
        item.basis.limits.forEach((code) => need.limitations.add(code))
      }
    }
    for (const rule of Object.keys(RULES)) need.keys.add(rule)
    for (const id of [...CTA_IDS, ...CONTACT_CHANNELS, 'observed', 'not_observed', 'insufficient']) need.keys.add(id)
    for (const code of ['collection_off', 'no_data_yet', 'before_collection', 'older_than_retention', 'retention_removed_older', 'collection_off_now', 'rows_limited']) need.limitations.add(code)
    expect(need.metrics.size).toBeGreaterThanOrEqual(18)
    expect(need.tables.size).toBeGreaterThanOrEqual(15)
    for (const dictionary of [words.analyticsEn, words.analyticsHu, words.analyticsNl]) {
      for (const [group, codes] of Object.entries(need)) {
        const missing = [...codes].filter((code) => !(code in dictionary[group]))
        expect(missing, `${dictionary.title} ${group}`).toEqual([])
      }
      for (const source of sources) expect(dictionary.growth.sources[source], source).toBeTruthy()
      for (const section of GROWTH) expect(dictionary.sections[section]?.name, section).toBeTruthy()
      for (const rule of Object.keys(RULES)) {
        expect(dictionary.growth.insights.facts[rule], rule).toContain('{base}')
        expect(dictionary.growth.insights.readings[rule], rule).toBeTruthy()
      }
    }
  })
})
