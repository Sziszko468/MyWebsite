import { afterEach, describe, expect, it } from 'vitest'
import { runMaintenance } from '../src/modules/system/maintenance.ts'
import { count, DAY_MS, event, hex, rows, send, touch, visit } from './growthKit.ts'
import { startServer, type TestServer } from './helpers.ts'

/**
 * PROMPT 39: what `POST /api/analytics/events` stores and what it refuses, against the running server: switched off by default, a closed list of events with exact
 * values, pages that are never private or free text, each event once, the privacy signals and signed-in people left out, the limits, and retention.
 */

let server: TestServer
afterEach(async () => {
  await server?.close()
})

const on = (env: Record<string, string> = {}) => startServer({ env: { ANALYTICS_COLLECTION: 'true', ...env }, seed: false })

describe('switched off', () => {
  it('is the default: the request is answered 204 and nothing at all is stored', async () => {
    server = await startServer({ seed: false })
    expect(server.config.analytics).toEqual({ collection: false, retentionDays: 180, dailyEventLimit: 2000 })
    const reply = await send(server, visit(), [event('page_viewed')])
    expect(reply.status).toBe(204)
    expect([count(server, 'analytics_visits'), count(server, 'analytics_events')]).toEqual([0, 0])
  })
})

describe('what is stored', () => {
  it('keeps the visit with how it arrived, and each event with its page, values and the hour only', async () => {
    server = await on()
    const arrived = touch({ source: 'newsletter', medium: 'email', campaign: 'spring-2026', content: 'top', referrer: 'mail.example.org' })
    const who = visit({ landing: '/work/', touch: arrived })
    server.clock.advance(23 * 60_000 + 45_000)
    const reply = await send(server, who, [event('project_opened', { project: 'spendly' }, '/work/spendly/'), event('cta_clicked', { cta: 'project-contact' }, '/work/spendly')])
    expect(reply.status, reply.text).toBe(202)
    expect(reply.json.data).toEqual({ accepted: 2, ignored: 0 })
    expect(rows(server, 'SELECT * FROM analytics_visits')).toEqual([
      expect.objectContaining({ id: who.id, started_hour: '2026-11-03T10:00:00.000Z', language: 'en', landing_page: '/work', returning_visit: 0, source: 'newsletter', medium: 'email', campaign: 'spring-2026', content: 'top', referrer_domain: 'mail.example.org', event_count: 2 }),
    ])
    expect(rows(server, 'SELECT name, page, props, source, hour FROM analytics_events ORDER BY name')).toEqual([
      { name: 'cta_clicked', page: '/work/spendly', props: '{"cta":"project-contact"}', source: 'browser', hour: '2026-11-03T10:00:00.000Z' },
      { name: 'project_opened', page: '/work/spendly', props: '{"project":"spendly"}', source: 'browser', hour: '2026-11-03T10:00:00.000Z' },
    ])
  })

  it('stores each event once, however often it is sent, and keeps the visit’s first arrival', async () => {
    server = await on()
    const who = visit({ touch: touch({ source: 'first-source' }) })
    const one = event('page_viewed')
    expect((await send(server, who, [one, one])).json.data).toEqual({ accepted: 1, ignored: 1 })
    expect((await send(server, { ...who, touch: touch({ source: 'later-source' }) }, [one])).json.data).toEqual({ accepted: 0, ignored: 1 })
    expect(count(server, 'analytics_events')).toBe(1)
    expect(rows(server, 'SELECT source, event_count FROM analytics_visits')).toEqual([{ source: 'first-source', event_count: 1 }])
  })

  it('has no column for an address of a network or a person, a browser’s description or anything typed', async () => {
    server = await on()
    await send(server, visit(), [event('page_viewed')], { 'User-Agent': 'MarkerBrowser/9.9' })
    for (const table of ['analytics_visits', 'analytics_events', 'lead_attribution']) {
      const columns = rows<{ name: string }>(server, 'SELECT name FROM pragma_table_info(?)', [table]).map((column) => column.name)
      expect(columns.join(' '), table).not.toMatch(/ip|email|name_|user|agent|phone|text|message|title|token|reference$/i)
    }
    const everything = JSON.stringify([rows(server, 'SELECT * FROM analytics_visits'), rows(server, 'SELECT * FROM analytics_events')])
    expect(everything).not.toMatch(/127\.0\.0\.1|MarkerBrowser|::1/)
    expect(server.logs.join('\n')).not.toMatch(/MarkerBrowser/)
  })
})

describe('what is refused', () => {
  it('ignores an event that is unknown, forged, carries anything extra or free text, or happened on a private page; an unknown page is stored as /other', async () => {
    server = await on()
    const secret = 'Zx9_-'.repeat(8) + 'abc'
    const events = [
      event('made_up_event'),
      event('quote_received'),
      event('booking_received'),
      event('toString'),
      event('page_viewed', { note: 'anything' }),
      event('service_viewed', { service: 'My name is Anna, call me' }),
      event('service_viewed', { service: 'website', extra: 'x' }),
      event('service_viewed', {}),
      event('configurator_completed', { needs: 1000 }),
      event('booking_confirmed', { type: 'discovery', confirmed: 'yes' }),
      event('cta_clicked', { cta: 'anything-else' }),
      event('booking_cancel_requested', {}, `/consultation/booking/${secret}`),
      event('page_viewed', {}, `/quote/${secret}`),
      event('page_viewed', {}, '/client-portal/projects'),
      event('page_viewed', {}, '/work/preview/link/' + secret),
      { id: 'not-hex', name: 'page_viewed', props: {}, page: '/' },
      'not an event',
      null,
      event('page_viewed', {}, '/anna-kovacs'),
      event('page_viewed', {}, '/work?email=anna@example.com'),
      event('page_viewed', {}, '/Work'),
    ]
    const reply = await send(server, visit(), events.slice(0, 20))
    expect(reply.status).toBe(202)
    expect(reply.json.data).toEqual({ accepted: 2, ignored: 18 })
    await send(server, visit(), [events[20]])
    expect(rows(server, 'SELECT name, page FROM analytics_events ORDER BY page')).toEqual([
      { name: 'page_viewed', page: '/other' },
      { name: 'page_viewed', page: '/other' },
      { name: 'page_viewed', page: '/other' },
    ])
    expect(JSON.stringify(rows(server, 'SELECT * FROM analytics_events'))).not.toMatch(/anna|Zx9/)
  })

  it('drops the campaign words that look like an address, a number or a token, and never keeps a full address', async () => {
    server = await on()
    const nasty = touch({ source: 'https://evil.example/?q=1', medium: 'a'.repeat(30), campaign: 'anna@example.com', content: '36301234567', referrer: 'https://evil.example/path' })
    await send(server, visit({ touch: nasty, landing: '/quote/secret-secret-secret-secret-secret' }), [event('page_viewed')])
    expect(rows(server, 'SELECT source, medium, campaign, content, referrer_domain, landing_page FROM analytics_visits')).toEqual([{ source: 'unknown', medium: 'none', campaign: null, content: null, referrer_domain: null, landing_page: '/other' }])
  })

  it('answers 400 to anything that is not a measurement request, and 413 to a long one', async () => {
    server = await on()
    const raw = (body: string) => server.api('/api/analytics/events', { method: 'POST', raw: body, headers: { 'Content-Type': 'text/plain' } })
    const good = visit()
    for (const body of ['not json', '[]', JSON.stringify({ v: 2, visit: good, events: [event('page_viewed')] }), JSON.stringify({ v: 1, visit: good, events: [] }), JSON.stringify({ v: 1, visit: good, events: Array.from({ length: 21 }, () => event('page_viewed')) }), JSON.stringify({ v: 1, visit: { ...good, id: 'short' }, events: [event('page_viewed')] }), JSON.stringify({ v: 1, visit: { ...good, language: 'de' }, events: [event('page_viewed')] }), JSON.stringify({ v: 1, visit: { ...good, touch: null }, events: [event('page_viewed')] })]) {
      expect((await raw(body)).status, body.slice(0, 60)).toBe(400)
    }
    expect((await raw(JSON.stringify({ v: 1, visit: good, events: [event('page_viewed')], padding: 'x'.repeat(20_000) }))).status).toBe(413)
    expect((await server.api('/api/analytics/events')).status).toBe(405)
    expect(count(server, 'analytics_visits')).toBe(0)
  })

  it('leaves out a browser that asks not to be tracked and anyone signed in, as an administrator or as a customer', async () => {
    server = await on()
    const admin = await server.signIn('admin')
    const refusals: Array<Record<string, string>> = [{ 'Sec-GPC': '1' }, { DNT: '1' }, { Cookie: admin.cookie }, { Cookie: 'cc_client=some-value' }]
    for (const headers of refusals) {
      const reply = await send(server, visit(), [event('page_viewed')], headers)
      expect(reply.status, JSON.stringify(headers)).toBe(204)
    }
    expect(count(server, 'analytics_events')).toBe(0)
    expect((await send(server, visit(), [event('page_viewed')], { DNT: '0', Cookie: 'theme=dark' })).status).toBe(202)
  })

  it('refuses another website’s page, and answers the allowed one with its CORS header', async () => {
    server = await on()
    expect((await send(server, visit(), [event('page_viewed')], { Origin: 'https://elsewhere.test' })).status).toBe(403)
    const allowed = await send(server, visit(), [event('page_viewed')], { Origin: 'https://site.test' })
    expect(allowed.status).toBe(202)
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://site.test')
    expect(count(server, 'analytics_events')).toBe(1)
  })
})

describe('bounded', () => {
  it('limits the requests of one address', async () => {
    server = await on({ RATE_LIMITS: 'true' })
    const who = visit()
    let limited = 0
    for (let i = 0; i < 125; i += 1) {
      const reply = await send(server, who, [event('page_viewed')])
      if (reply.status === 429) limited += 1
      else expect(reply.status).toBe(202)
    }
    expect(limited).toBe(5)
  })

  it('accepts at most the configured number of events a day, and again the next day', async () => {
    server = await on({ ANALYTICS_DAILY_EVENT_LIMIT: '100' })
    for (let batch = 0; batch < 6; batch += 1) await send(server, visit(), Array.from({ length: 20 }, () => event('page_viewed')))
    expect(count(server, 'analytics_events')).toBe(100)
    server.clock.advance(DAY_MS)
    await send(server, visit(), [event('page_viewed')])
    expect(count(server, 'analytics_events')).toBe(101)
  })

  it('keeps at most 200 events of one visit', async () => {
    server = await on()
    const who = visit()
    for (let batch = 0; batch < 11; batch += 1) await send(server, who, Array.from({ length: 20 }, () => event('page_viewed')))
    expect(count(server, 'analytics_events')).toBe(200)
    expect(rows(server, 'SELECT event_count FROM analytics_visits')).toEqual([{ event_count: 200 }])
  })
})

describe('retention', () => {
  it('deletes what is older than the period: by the maintenance task, with how many', async () => {
    server = await on({ ANALYTICS_RETENTION_DAYS: '7' })
    await send(server, visit(), [event('page_viewed'), event('shop_opened')])
    server.clock.advance(8 * DAY_MS)
    const result = runMaintenance(server.app.context)
    expect(result.analytics).toEqual({ visits: 1, events: 2, attributions: 0 })
    expect([count(server, 'analytics_visits'), count(server, 'analytics_events')]).toEqual([0, 0])
  })

  it('also once a day while events arrive, so a server that is often restarted forgets too; what is young stays', async () => {
    server = await on({ ANALYTICS_RETENTION_DAYS: '7' })
    const old = visit()
    await send(server, old, [event('page_viewed')])
    server.clock.advance(5 * DAY_MS)
    const young = visit()
    await send(server, young, [event('page_viewed')])
    server.clock.advance(3 * DAY_MS)
    await send(server, visit(), [event('page_viewed')])
    expect(rows<{ id: string }>(server, 'SELECT id FROM analytics_visits').map((row) => row.id)).toContain(young.id)
    expect(rows<{ id: string }>(server, 'SELECT id FROM analytics_visits').map((row) => row.id)).not.toContain(old.id)
    expect(count(server, 'analytics_events')).toBe(2)
  })

  it('refuses a retention or a limit outside its bounds at start-up', async () => {
    const { loadConfig } = await import('../src/config.ts')
    for (const env of [{ ANALYTICS_RETENTION_DAYS: '3' }, { ANALYTICS_RETENTION_DAYS: '800' }, { ANALYTICS_DAILY_EVENT_LIMIT: '5' }, { ANALYTICS_COLLECTION: 'maybe' }]) {
      expect(() => loadConfig({ APP_ENV: 'test', ...env }), JSON.stringify(env)).toThrow(/ANALYTICS_/)
    }
    server = await on()
    expect(hex(8)).toHaveLength(8)
  })
})
