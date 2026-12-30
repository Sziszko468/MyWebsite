import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { BROWSER_EVENTS, campaignWord, CONTACT_CHANNELS, CTA_IDS, FORMS, PAGE_ROOTS, readEvent, SERVER_EVENTS, storedPage } from '../src/modules/analytics/visitorModel.ts'
import { hex } from './growthKit.ts'

/**
 * PROMPT 39: the website and the server agree about the measurement. The website's own modules are loaded and held against the server's rules: every event and value
 * the pages can send is accepted, the lists are the same, a campaign word the browser keeps is one the server keeps, and every page of the website is either stored
 * as itself or (a private one) not at all.
 */

const load = (path: string): Promise<any> => import(/* @vite-ignore */ pathToFileURL(join(process.cwd(), path)).href)
const events = await load('src/analytics/events.ts')
const tracker = await load('src/analytics/tracker.ts')
const attribution = await load('src/analytics/attribution.ts')
const pages = await load('src/routes/pages.ts')

/** One plausible report of every event, with the values the website's types allow. */
const SAMPLES: Record<string, Record<string, unknown>> = {
  page_viewed: {},
  language_selected: { language: 'nl' },
  shop_opened: {},
  service_viewed: { service: 'website' },
  package_viewed: { plan: 'launch' },
  comparison_viewed: {},
  comparison_used: { plan: 'grow' },
  package_selected: { need: 'website', plan: 'custom' },
  addon_selected: { need: 'webapp', extra: 'pages' },
  recommendation_viewed: { plan: 'build' },
  configurator_started: { flow: 'builder' },
  configurator_completed: { needs: 3 },
  summary_viewed: { flow: 'full-experience' },
  form_started: { form: 'quote' },
  quote_request_submitted: { form: 'inquiry', items: 2 },
  project_opened: { project: 'logistics-platform' },
  lab_experience_opened: { experiment: 'liquid-matter' },
  lab_interaction: { experiment: 'generative-objects' },
  cta_clicked: { cta: 'header-start' },
  contact_link_clicked: { channel: 'email' },
  consultation_type_viewed: { type: 'discovery' },
  booking_started: {},
  booking_slot_selected: { type: 'discovery' },
  booking_submitted: { type: 'discovery' },
  booking_confirmed: { type: 'discovery', confirmed: false },
  booking_cancel_requested: {},
  booking_reschedule_requested: {},
}

describe('the same events on both sides', () => {
  it('knows exactly the events the website declares, and keeps the server’s own to itself', () => {
    expect(Object.keys(BROWSER_EVENTS).sort()).toEqual([...events.EVENT_NAMES].sort())
    expect(Object.keys(SAMPLES).sort()).toEqual([...events.EVENT_NAMES].sort())
    for (const name of SERVER_EVENTS) expect(events.EVENT_NAMES).not.toContain(name)
  })

  it('accepts every event as the website sends it (after its own cleaning)', () => {
    for (const [name, props] of Object.entries(SAMPLES)) {
      const clean = tracker.sanitize(props)
      expect(clean, name).toEqual(props)
      expect(readEvent({ id: hex(24), name, props: clean, page: '/services' }), name).toMatchObject({ name, page: '/services' })
    }
  })

  it('has the same closed lists of buttons, channels and forms', () => {
    expect([...CTA_IDS]).toEqual([...events.CTA_IDS])
    expect([...CONTACT_CHANNELS]).toEqual([...events.CONTACT_CHANNELS])
    expect([...FORMS]).toEqual([...events.FORM_IDS])
  })

  it('keeps every campaign word the browser keeps, and drops what the browser drops', () => {
    for (const raw of ['newsletter', 'Spring Sale', 'cpc', 'a.b_c~d-e', 'x'.repeat(24), '123456789', 'anna@example.com', 'https://x.test', '-bad', 'é', 'ok2026', 'a'.repeat(40), 'ab-'.repeat(13)]) {
      const kept = attribution.campaignWord(raw) as string | null
      if (kept === null) continue
      expect(campaignWord(kept), raw).toBe(kept)
    }
    for (const raw of ['anna@example.com', 'https://x.test', '36301234567', 'a'.repeat(30), 'q?x=1']) {
      expect(attribution.campaignWord(raw), raw).toBeNull()
      expect(campaignWord(raw), raw).toBeNull()
    }
  })
})

describe('the same pages', () => {
  it('stores every public page of the website as itself, and nothing of a private one', () => {
    const all = pages.PAGES as Array<{ path: string }>
    expect(all.length).toBeGreaterThan(40)
    for (const page of all) {
      const stored = storedPage(page.path)
      const root = page.path.split('/')[1] ?? ''
      if (/^\/(quote|request|client-portal|consultation\/booking|work\/preview)(\/|$)/.test(page.path)) expect(stored, page.path).toBeNull()
      else if (page.path !== '/design-system') {
        expect(PAGE_ROOTS, page.path).toContain(root)
        expect(stored, page.path).toBe(page.path)
      }
    }
    for (const demo of ['/work/spendly/demo', '/lab/design-system', '/lab/generative-objects']) expect(storedPage(demo)).toBe(demo)
  })
})
