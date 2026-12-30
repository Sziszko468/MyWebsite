/**
 * PROMPT 39: the website's own collector in the browser, with stand-ins for the network, the clock and the storage: how a visit arrived is read without keeping any
 * address; nothing is made or sent without consent; one small request per moment, each event once; private pages and failures; consent taken back; forms.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { campaignWord, externalReferrer, readTouch } from './attribution'
import { channelOf, ctaOf } from './clicks'
import { consentActions } from './consent'
import type { AnalyticsEvent } from './events'
import { firstPartyEndpoint, firstPartyProvider } from './firstParty'
import { clearProviders, registerProvider, track } from './tracker'
import { FIRST_TOUCH_DAYS, MEASURE_KEY, VISIT_KEY, visitFor, type Arrival, type Stores } from './visit'

const memory = () => {
  const map = new Map<string, string>()
  return { map, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), removeItem: (key: string) => void map.delete(key) }
}
const stores = () => ({ session: memory(), local: memory() }) satisfies Stores
const arrival: Arrival = { landing: '/services', touch: { source: 'newsletter', medium: 'email', campaign: 'spring', content: null, referrer: null } }
const day = (text: string) => new Date(`${text}T12:00:00Z`)

describe('how a visit arrived', () => {
  it('reads only the four campaign words and the other site’s name; never a path, another parameter or a full address', () => {
    expect(readTouch('?utm_source=Newsletter&utm_medium=email&utm_campaign=Spring+Sale&utm_content=top&token=abc&email=a%40b.c', 'https://www.mail.example.org/inbox/42?id=secret', 'site.test')).toEqual({ source: 'newsletter', medium: 'email', campaign: 'spring-sale', content: 'top', referrer: 'mail.example.org' })
    expect(readTouch('', 'https://google.com/search?q=private+words', 'site.test')).toEqual({ source: 'google.com', medium: 'referral', campaign: null, content: null, referrer: 'google.com' })
    expect(readTouch('', '', 'site.test')).toEqual({ source: 'direct', medium: 'none', campaign: null, content: null, referrer: null })
    expect(readTouch('?utm_campaign=autumn', '', 'site.test')).toMatchObject({ source: 'direct', campaign: 'autumn' })
  })

  it('counts the site itself, with or without www, as no referrer, and refuses odd referrers', () => {
    expect(externalReferrer('https://www.site.test/en/work', 'site.test')).toBeNull()
    expect(externalReferrer('https://site.test/', 'www.site.test')).toBeNull()
    expect(externalReferrer('android-app://com.example', 'site.test')).toBeNull()
    expect(externalReferrer('http://192.168.1.1/x', 'site.test')).toBeNull()
    expect(externalReferrer('not an address', 'site.test')).toBeNull()
  })

  it('drops campaign words that look like an address, a number or a token', () => {
    for (const raw of ['anna@example.com', '36301234567', 'abcdefghij0123456789abcdef', 'x'.repeat(41), '<script>', '']) expect(campaignWord(raw), raw).toBeNull()
    expect(campaignWord('  Black Friday 2026 ')).toBe('black-friday-2026')
  })
})

describe('what the browser keeps', () => {
  it('makes a visit for the tab once; returning means an earlier day; the first arrival is kept for the window, then replaced', () => {
    const device = memory()
    const visitOn = (date: string, tab = memory(), touch = arrival.touch) => visitFor({ landing: '/', touch }, 'en', day(date), { session: tab, local: device }, null)
    const tab = memory()
    const first = visitOn('2026-11-01', tab, { ...arrival.touch, source: 'first' })
    expect(first.id).toMatch(/^[0-9a-f]{32}$/)
    expect(first.returning).toBe(false)
    expect(visitOn('2026-11-01', tab).id).toBe(first.id)
    const sameDay = visitOn('2026-11-01')
    expect(sameDay.id).not.toBe(first.id)
    expect(sameDay.returning).toBe(false)
    const later = visitOn('2026-11-20', memory(), { ...arrival.touch, source: 'later' })
    expect(later.returning).toBe(true)
    expect(later.first.source).toBe('first')
    expect(later.touch.source).toBe('later')
    const beyond = new Date(Date.UTC(2026, 10, 1 + FIRST_TOUCH_DAYS)).toISOString().slice(0, 10)
    expect(visitOn(beyond, memory(), { ...arrival.touch, source: 'anew' }).first.source).toBe('anew')
    expect(Object.keys(JSON.parse(device.map.get(MEASURE_KEY)!))).toEqual(['v', 'firstDay', 'lastDay', 'first'])
  })

  it('keeps one visit in memory when storage refuses everything, and ignores a damaged record', () => {
    const broken: Stores = { session: { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') }, removeItem: () => undefined }, local: null }
    const one = visitFor(arrival, 'en', day('2026-11-01'), broken, null)
    expect(visitFor(arrival, 'en', day('2026-11-01'), broken, one)).toBe(one)
    const damaged = stores()
    damaged.session.setItem(VISIT_KEY, '{"v":1,"id":"x"}')
    damaged.local.setItem(MEASURE_KEY, 'not json')
    expect(visitFor(arrival, 'hu', day('2026-11-01'), damaged, null)).toMatchObject({ returning: false, language: 'hu', landing: '/services' })
  })
})

describe('the collector', () => {
  let clock = 0
  let run: (() => void)[] = []
  let sent: Array<{ url: string; init: RequestInit; body: any }> = []
  let answer: () => Promise<Response> = () => Promise.resolve(new Response(null, { status: 202 }))
  const device = stores()
  const beacons: Array<{ url: string; text: Promise<string> }> = []
  const make = () =>
    firstPartyProvider('/api/analytics/events', arrival, {
      fetch: ((url: string, init: RequestInit) => {
        sent.push({ url, init, body: JSON.parse(init.body as string) })
        return answer()
      }) as never,
      beacon: (url, data) => (beacons.push({ url, text: data.text() }), true),
      now: () => clock,
      later: (task) => void run.push(task),
      stores: device,
    })
  const later = () => run.splice(0).forEach((task) => task())
  let provider = make()

  beforeEach(() => {
    clock = 1_000_000
    run = []
    sent = []
    beacons.length = 0
    device.session.map.clear()
    device.local.map.clear()
    answer = () => Promise.resolve(new Response(null, { status: 202 }))
    clearProviders()
    consentActions.reset()
    provider = make()
    registerProvider(provider)
  })
  afterEach(() => {
    clearProviders()
    consentActions.reset()
  })

  it('creates and sends nothing without consent', () => {
    track('page_viewed', {})
    later()
    expect(sent).toEqual([])
    expect(provider.visit()).toBeNull()
    expect(device.session.map.size + device.local.map.size).toBe(0)
  })

  it('sends what happened in one moment together, with the visit and nothing else, as the server expects it', () => {
    consentActions.grant()
    track('page_viewed', {})
    track('service_viewed', { service: 'website' })
    expect(sent).toEqual([])
    later()
    expect(sent).toHaveLength(1)
    const [{ url, init, body }] = sent
    expect(url).toBe('/api/analytics/events')
    expect(init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'same-origin', referrerPolicy: 'no-referrer' })
    expect(Object.keys(body)).toEqual(['v', 'visit', 'events'])
    expect(Object.keys(body.visit).sort()).toEqual(['first', 'id', 'landing', 'language', 'returning', 'touch'])
    expect(body.events.map((e: any) => [e.name, Object.keys(e).sort()])).toEqual([
      ['page_viewed', ['id', 'name', 'page', 'props']],
      ['service_viewed', ['id', 'name', 'page', 'props']],
    ])
  })

  it('counts the same thing reported twice at once only once, and again later', () => {
    consentActions.grant()
    track('shop_opened', {})
    track('shop_opened', {})
    clock += 999
    track('shop_opened', {})
    clock += 1001
    track('shop_opened', {})
    later()
    expect(sent[0].body.events).toHaveLength(2)
  })

  it('sends a full batch at once, and never an event of somebody’s own page', () => {
    consentActions.grant()
    for (let i = 0; i < 20; i += 1) {
      clock += 2000
      provider.send({ name: 'page_viewed', props: {}, page: `/work/p${i}`, lang: 'en', time: clock })
    }
    expect(sent).toHaveLength(1)
    for (const page of ['/quote', '/request', '/consultation/booking', '/client-portal', '/work/preview/x']) provider.send({ name: 'booking_cancel_requested', props: {}, page, lang: 'en', time: clock } as AnalyticsEvent)
    later()
    expect(sent).toHaveLength(1)
  })

  it('is never broken by a failing network, and sends no form measurement once the server declines to measure', async () => {
    consentActions.grant()
    answer = () => Promise.reject(new Error('offline'))
    track('page_viewed', {})
    expect(() => later()).not.toThrow()
    await Promise.resolve()
    expect(provider.visit()).not.toBeNull()
    answer = () => Promise.resolve(new Response(null, { status: 204 }))
    clock += 2000
    track('page_viewed', {})
    later()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(provider.visit()).toBeNull()
  })

  it('sends what is waiting with a beacon when the page goes away', async () => {
    consentActions.grant()
    track('page_viewed', {})
    provider.leaving()
    expect(beacons).toHaveLength(1)
    expect(JSON.parse(await beacons[0].text).events).toHaveLength(1)
    later()
    expect(sent).toEqual([])
  })

  it('drops what is waiting and removes what it kept when consent is taken back', () => {
    consentActions.grant()
    track('page_viewed', {})
    provider.visit()
    expect(device.session.map.has(VISIT_KEY) && device.local.map.has(MEASURE_KEY)).toBe(true)
    consentActions.deny()
    provider.forget()
    later()
    expect(sent).toEqual([])
    expect(device.session.map.size + device.local.map.size).toBe(0)
  })
})

describe('forms and configuration', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  it('is chosen only by the word first-party and a configured backend', () => {
    expect(firstPartyEndpoint('https://collector.example/e')).toBeNull()
    expect(firstPartyEndpoint(undefined)).toBeNull()
    // This build has no backend address.
    expect(firstPartyEndpoint('first-party')).toBeNull()
  })

  it('adds the visit to this site’s own forms only, with consent only, and forgets it when consent is taken back', async () => {
    vi.stubEnv('VITE_API_URL', '/')
    vi.resetModules()
    const first = await import('./firstParty')
    const consent = await import('./consent')
    consent.consentActions.reset()
    expect(first.firstPartyEndpoint('first-party')).toBe('/api/analytics/events')
    const device = stores()
    const provider = first.startFirstParty('/api/analytics/events', { stores: device, fetch: (() => Promise.resolve(new Response(null, { status: 202 }))) as never })
    expect(first.measurementFor('/api/contact')).toEqual({})
    consent.consentActions.grant()
    const added = first.measurementFor('/api/quote-requests')
    expect(added.measurement?.v).toBe(1)
    expect(added.measurement?.visit.id).toMatch(/^[0-9a-f]{32}$/)
    expect(first.measurementFor('https://forms.example.com/contact')).toEqual({})
    expect(first.measurementFor(null)).toEqual({})
    consent.consentActions.deny()
    expect(first.measurementFor('/api/contact')).toEqual({})
    expect(device.session.map.size + device.local.map.size).toBe(0)
    expect(provider.id).toBe('first-party')
  })
})

describe('what a click means', () => {
  /** An element standing in for the DOM: `closest` finds the given attributes. */
  const element = (found: Record<string, Record<string, string>>): Pick<Element, 'closest'> => ({
    closest: ((selector: string) => (found[selector] ? { getAttribute: (name: string) => found[selector][name] ?? null } : null)) as never,
  })

  it('names only a known call to action', () => {
    expect(ctaOf(element({ '[data-cta]': { 'data-cta': 'project-contact' } }))).toBe('project-contact')
    expect(ctaOf(element({ '[data-cta]': { 'data-cta': 'whatever' } }))).toBeNull()
    expect(ctaOf(element({}))).toBeNull()
  })

  it('says only the kind of a contact link, never its address', () => {
    expect(channelOf(element({ 'a[href]': { href: 'mailto:someone@example.com' } }))).toBe('email')
    expect(channelOf(element({ 'a[href]': { href: 'tel:+3612345678' } }))).toBe('phone')
    expect(channelOf(element({ 'a[href]': { href: 'https://github.com/x', 'data-contact': 'github' } }))).toBe('github')
    expect(channelOf(element({ 'a[href]': { href: 'https://x.test', 'data-contact': 'mystery' } }))).toBe('other')
    expect(channelOf(element({ 'a[href]': { href: '/en/contact' } }))).toBeNull()
    expect(channelOf(element({}))).toBeNull()
  })
})
