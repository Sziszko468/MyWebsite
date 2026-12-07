import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ENTRY_KINDS, entryKindOf, LANDING_PAGES } from '../src/modules/analytics/landings.ts'
import type { Section } from '../src/modules/analytics/model.ts'
import { buildSectionFor } from '../src/modules/analytics/service.ts'
import { at, event, send, visit } from './growthKit.ts'
import { quote, startServer, type TestServer } from './helpers.ts'

/**
 * PROMPT 40: the "Landing pages" section of the business analytics, counted from data put in through the real endpoints at known times. Every figure
 * below is worked out by hand from the visits described here; a click is never counted as a request, and what was sent is the server's own record.
 */

const ALL = { requests: true, clients: true, system: true }
const CURRENT = 'period=custom&from=2026-11-17&to=2026-11-23'

let server: TestServer
const build = (query: string, access = ALL, s: TestServer = server): Section => buildSectionFor(s.app.context, access, 'landings', new URLSearchParams(query)).section
const metric = (section: Section, id: string) => section.metrics.find((m) => m.id === id)!
const table = (section: Section, id: string) => section.tables.find((t) => t.id === id)!
const rowOf = (section: Section, id: string, ...key: string[]) => table(section, id).rows.find((row) => key.every((value, index) => row[index] === value))

/**
 * The visits of 18 November (collection starts on 10 November with one visit):
 *   A began on business platforms, used its main button, began the quote form and sent a request;
 *   B began on the home page, opened digital experiences and used "I have a question" there;
 *   C began on business platforms and only looked;
 *   D began on a project page and used the link to its service there (not a starting point's page);
 *   E (Dutch) began on maintenance and also opened business platforms (two starting points, one visit).
 */
beforeAll(async () => {
  server = await startServer({ env: { ANALYTICS_COLLECTION: 'true', PUBLIC_URL: 'https://site.test' } })
  at(server, '2026-11-10T09:00:00.000Z')
  await send(server, visit(), [event('page_viewed')])
  at(server, '2026-11-18T09:00:00.000Z')
  const a = visit({ landing: '/services/business-platforms' })
  await send(server, a, [event('page_viewed', {}, '/services/business-platforms'), event('cta_clicked', { cta: 'solution-primary' }, '/services/business-platforms'), event('form_started', { form: 'quote' }, '/configure')])
  const sent = await server.api('/api/quote-requests', { body: quote({ measurement: { v: 1, visit: a } }) })
  expect(sent.status, sent.text).toBe(201)
  await send(server, visit({ landing: '/' }), [event('page_viewed', {}, '/'), event('page_viewed', {}, '/services/digital-experiences'), event('cta_clicked', { cta: 'next-contact' }, '/services/digital-experiences')])
  await send(server, visit({ landing: '/services/business-platforms' }), [event('page_viewed', {}, '/services/business-platforms')])
  await send(server, visit({ landing: '/work/spendly' }), [event('page_viewed', {}, '/work/spendly'), event('cta_clicked', { cta: 'project-service' }, '/work/spendly')])
  await send(server, visit({ language: 'nl', landing: '/services/maintenance' }), [event('page_viewed', {}, '/services/maintenance'), event('page_viewed', {}, '/services/business-platforms')])
}, 60_000)
afterAll(async () => {
  await server.close()
})

describe('the starting points’ pages', () => {
  it('are the website’s five, and the server knows them by the same addresses', async () => {
    // The website's own list, read as the website builds it (the server project does not compile the website's files).
    const site = (await import(/* @vite-ignore */ pathToFileURL(join(process.cwd(), 'src/content/solutions.ts')).href)) as { STARTING_POINTS: readonly string[]; startingPointPath: (id: string) => string }
    expect([...LANDING_PAGES]).toEqual(site.STARTING_POINTS.map(site.startingPointPath))
  })

  it('count visits that saw one (a visit that saw two once), began on one, used a button on one, and of them began a form or sent something', () => {
    const s = build(CURRENT)
    expect(Object.fromEntries(s.metrics.map((m) => [m.id, m.value]))).toEqual({
      landingVisits: 4,
      landingEntries: 3,
      landingCtaVisits: 2,
      landingStartedVisits: 1,
      landingSubmittedVisits: 1,
      landingSubmittedShare: 25,
    })
    expect(metric(s, 'landingCtaVisits').basis?.limits).toContain('click_is_not_a_lead')
  })

  it('show each of the five pages in a row of its own, a page nobody saw as a counted zero with no share', () => {
    const s = build(CURRENT)
    expect(table(s, 'landingPerformance').rows.map((row) => row[0])).toEqual([...LANDING_PAGES])
    expect(rowOf(s, 'landingPerformance', '/services/business-platforms')).toEqual(['/services/business-platforms', 2, 3, 3, 1, 1, 1, 33.3])
    expect(rowOf(s, 'landingPerformance', '/services/digital-experiences')).toEqual(['/services/digital-experiences', 0, 1, 1, 1, 0, 0, 0])
    expect(rowOf(s, 'landingPerformance', '/services/maintenance')).toEqual(['/services/maintenance', 1, 1, 1, 0, 0, 0, 0])
    expect(rowOf(s, 'landingPerformance', '/services/website')).toEqual(['/services/website', 0, 0, 0, 0, 0, 0, null])
  })

  it('list every marked button by the page it was used on, the starting points’ and the others', () => {
    const rows = table(build(CURRENT), 'ctaPerformance').rows
    expect(rows).toEqual(expect.arrayContaining([['/services/business-platforms', 'solution-primary', 1, 1], ['/services/digital-experiences', 'next-contact', 1, 1], ['/work/spendly', 'project-service', 1, 1]]))
    expect(rows).toHaveLength(3)
  })

  it('show how far visits got by the kind of page they began on', () => {
    const s = build(CURRENT)
    expect(table(s, 'entryJourney').rows.map((row) => row[0])).toEqual([...ENTRY_KINDS])
    expect(rowOf(s, 'entryJourney', 'starting_point')).toEqual(['starting_point', 3, 1, 1, 1])
    expect(rowOf(s, 'entryJourney', 'home')).toEqual(['home', 1, 0, 0, 0])
    expect(rowOf(s, 'entryJourney', 'project')).toEqual(['project', 1, 1, 0, 0])
    expect(rowOf(s, 'entryJourney', 'lab')).toEqual(['lab', 0, 0, 0, 0])
    expect(['/', '/services/maintenance', '/services/packages/care', '/configure', '/work', '/lab/liquid-matter', '/consultation', '/privacy'].map(entryKindOf)).toEqual(['home', 'starting_point', 'services', 'services', 'project', 'lab', 'contact', 'other'])
  })

  it('narrow to the visit language', () => {
    const s = build(`${CURRENT}&language=nl`)
    expect(metric(s, 'landingVisits').value).toBe(1)
    expect(metric(s, 'landingEntries').value).toBe(1)
    expect(metric(s, 'landingCtaVisits').value).toBe(0)
    expect(rowOf(s, 'landingPerformance', '/services/business-platforms')!.slice(1, 4)).toEqual([0, 1, 1])
  })
})

describe('periods that cannot be answered, and who may read it', () => {
  it('says unavailable (never zero) before measurement began, and without the permission to read requests says nothing', () => {
    const before = build('period=custom&from=2026-10-01&to=2026-10-07')
    for (const m of before.metrics) expect(m, m.id).toMatchObject({ state: 'unavailable', value: null, reason: 'before_collection' })
    expect(before.tables).toEqual([])
    const denied = build(CURRENT, { requests: false, clients: true, system: true })
    expect(denied.state).toBe('not_permitted')
    expect(denied.metrics).toEqual([])
  })

  it('a covered period with nothing on the pages counts real zeros and shows no share', () => {
    const s = build('period=custom&from=2026-11-12&to=2026-11-13')
    expect(metric(s, 'landingVisits')).toMatchObject({ state: 'available', value: 0 })
    expect(metric(s, 'landingSubmittedShare')).toMatchObject({ state: 'unavailable', reason: 'no_visits' })
  })
})

describe('the screen has words for everything this section can send', () => {
  it('in every language: figures, tables, columns, the kinds of first page, the buttons and the limits', async () => {
    const words = await import(/* @vite-ignore */ pathToFileURL(join(process.cwd(), 'src/admin/i18n/analytics.ts')).href)
    const sections = [build(CURRENT), build('period=custom&from=2026-10-01&to=2026-10-07'), build(`${CURRENT}&language=nl`)]
    const need: Record<string, Set<string>> = { metrics: new Set(), tables: new Set(), columns: new Set(), limitations: new Set(), reasons: new Set(), keys: new Set() }
    for (const s of sections) {
      for (const m of s.metrics) {
        need.metrics.add(m.id)
        if (m.reason) need.reasons.add(m.reason)
        m.basis?.limits.forEach((code) => need.limitations.add(code))
      }
      for (const t of s.tables) {
        need.tables.add(t.id)
        t.columns.forEach((column) => need.columns.add(column))
        t.basis?.limits.forEach((code) => need.limitations.add(code))
        t.rows.forEach((row) => row.forEach((value, index) => ['entry', 'cta'].includes(t.columns[index]!) && need.keys.add(String(value))))
      }
      s.limitations.forEach((code) => need.limitations.add(code))
    }
    for (const kind of ENTRY_KINDS) need.keys.add(kind)
    expect(need.metrics.size).toBe(6)
    expect(need.tables.size).toBe(3)
    for (const dictionary of [words.analyticsEn, words.analyticsHu, words.analyticsNl]) {
      for (const [group, codes] of Object.entries(need)) expect([...codes].filter((code) => !(code in dictionary[group])), `${dictionary.title} ${group}`).toEqual([])
      expect(dictionary.sections.landings?.name).toBeTruthy()
    }
  })
})
