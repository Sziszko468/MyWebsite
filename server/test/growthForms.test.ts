import { afterEach, describe, expect, it } from 'vitest'
import { eraseByEmail } from '../src/modules/system/maintenance.ts'
import { makeKit, SLOT_10, SLOT_9, type Kit } from './bookingKit.ts'
import { count, rows, touch, visit } from './growthKit.ts'
import { contact, quote, startServer, type TestServer } from './helpers.ts'

/**
 * PROMPT 39: the forms and the measurement of them. A stored form is counted once, from the server, with how its sender arrived kept beside the record and never
 * linked to the visit's activity; the form itself is exactly as before whatever happens to the measurement, including when the measurement's tables are broken.
 */

let server: TestServer | undefined
let kit: Kit | undefined
afterEach(async () => {
  await server?.close()
  await kit?.close()
  server = undefined
  kit = undefined
})

const on = () => startServer({ env: { ANALYTICS_COLLECTION: 'true' } })
const campaign = touch({ source: 'newsletter', medium: 'email', campaign: 'spring', referrer: 'mail.example.org' })
const measurement = (over: Record<string, unknown> = {}) => ({ v: 1, visit: visit({ touch: campaign, landing: '/services', ...over }) })

const fullExperience = (over: Record<string, unknown> = {}) => ({ form: 'full_experience', version: 1, language: 'en', preferredLanguage: 'en', answers: { type: ['web-app'], stage: ['idea'] }, description: 'A complete web application for a small team, described at length.', name: 'Anna Kovács', email: 'anna@example.com', consent: true, ...over })

describe('a stored form is counted, once, beside its record', () => {
  it('counts a contact message, a quote request and a Full Experience request, with the arrival on each record', async () => {
    server = await on()
    const sent = [measurement(), measurement(), measurement()]
    expect((await server.api('/api/contact', { body: contact({ measurement: sent[0] }) })).status).toBe(201)
    expect((await server.api('/api/quote-requests', { body: quote({ measurement: sent[1] }) })).status).toBe(201)
    const full = await server.api('/api/quote-requests', { body: fullExperience({ measurement: sent[2], email: 'bela@example.com' }) })
    expect(full.status, full.text).toBe(201)
    expect(rows(server, 'SELECT name, page, source, props, visit_id FROM analytics_events ORDER BY name, visit_id').map((row: any) => [row.name, row.page, row.source, row.props])).toEqual([
      ['contact_received', '/contact', 'server', '{}'],
      ['quote_received', '/configure', 'server', '{}'],
      ['quote_received', '/configure', 'server', '{}'],
    ])
    const attribution = rows<Record<string, unknown>>(server, 'SELECT * FROM lead_attribution')
    expect(attribution).toHaveLength(3)
    for (const row of attribution) expect(row).toMatchObject({ source: 'newsletter', medium: 'email', campaign: 'spring', referrer_domain: 'mail.example.org', landing_page: '/services', returning_visit: 0 })
    expect(attribution.filter((row) => row.inquiry_id !== null)).toHaveLength(1)
    expect(attribution.filter((row) => row.quote_request_id !== null)).toHaveLength(2)
    // The record's arrival holds no visit id, and the visit's events hold no record: the two cannot be joined by a key.
    const everything = JSON.stringify(attribution)
    for (const one of sent) expect(everything).not.toContain(one.visit.id)
    const records = rows<{ id: string; reference: string }>(server, 'SELECT id, reference FROM quote_requests UNION ALL SELECT id, reference FROM inquiries')
    const events = JSON.stringify([rows(server, 'SELECT * FROM analytics_events'), rows(server, 'SELECT * FROM analytics_visits')])
    for (const record of records) {
      expect(events).not.toContain(record.id)
      expect(events).not.toContain(record.reference)
    }
    expect(events).not.toMatch(/anna|bela|bakery/i)
  })

  it('does not count a repeat of the same submission again', async () => {
    server = await on()
    const body = quote({ measurement: measurement() })
    expect((await server.api('/api/quote-requests', { body })).status).toBe(201)
    expect((await server.api('/api/quote-requests', { body })).status).toBe(200)
    expect([count(server, 'analytics_events'), count(server, 'lead_attribution')]).toEqual([1, 1])
  })

  it('counts a booking, and a replay of its submission key not again', async () => {
    kit = await makeKit({ env: { ANALYTICS_COLLECTION: 'true' } })
    const body = { idempotencyKey: 'k'.repeat(32), email: 'guest@example.com', start: SLOT_9, measurement: measurement() }
    const first = await kit.book(body)
    expect(first.status, first.text).toBe(201)
    const again = await kit.book(body)
    expect(again.status).toBe(200)
    expect(rows(kit.server, 'SELECT name FROM analytics_events')).toEqual([{ name: 'booking_received' }])
    expect(rows<{ booking_id: string | null }>(kit.server, 'SELECT booking_id FROM lead_attribution')).toEqual([{ booking_id: kit.server.db.get<{ id: string }>('SELECT id FROM bookings')!.id }])
  })
})

describe('nothing is counted without the right to', () => {
  it('stores the form and nothing else when the page sends no measurement, a broken one, or the server does not measure this browser', async () => {
    server = await on()
    const admin = await server.signIn('admin')
    const cases: Array<[string, Record<string, unknown>, Record<string, string>]> = [
      ['no measurement', {}, {}],
      ['wrong version', { measurement: { v: 2, visit: visit() } }, {}],
      ['not an object', { measurement: 'yes' }, {}],
      ['bad visit', { measurement: { v: 1, visit: { id: 'nope' } } }, {}],
      ['privacy signal', { measurement: measurement() }, { 'Sec-GPC': '1' }],
      ['signed in', { measurement: measurement() }, { Cookie: admin.cookie }],
    ]
    for (const [index, [what, extra, headers]] of cases.entries()) {
      const reply = await server.api('/api/contact', { body: contact({ subject: `Question ${index}`, ...extra }), headers })
      expect(reply.status, `${what}: ${reply.text}`).toBe(201)
    }
    expect(server.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM inquiries')!.n).toBe(cases.length)
    expect([count(server, 'analytics_visits'), count(server, 'analytics_events'), count(server, 'lead_attribution')]).toEqual([0, 0, 0])
  })

  it('stores nothing about it while collection is off', async () => {
    server = await startServer()
    expect((await server.api('/api/quote-requests', { body: quote({ measurement: measurement() }) })).status).toBe(201)
    expect([count(server, 'analytics_events'), count(server, 'lead_attribution')]).toEqual([0, 0])
  })

  it('answers every form exactly as before when the measurement cannot be written at all', async () => {
    kit = await makeKit({ env: { ANALYTICS_COLLECTION: 'true' } })
    const s = kit.server
    s.db.exec('DROP TABLE lead_attribution; DROP TABLE analytics_events; DROP TABLE analytics_visits;')
    const message = await s.api('/api/contact', { body: contact({ measurement: measurement() }) })
    const request = await s.api('/api/quote-requests', { body: quote({ measurement: measurement() }) })
    const booking = await kit.book({ start: SLOT_10, measurement: measurement(), email: 'outage@example.com' })
    expect([message.status, request.status, booking.status], `${message.text}\n${request.text}\n${booking.text}`).toEqual([201, 201, 201])
    expect(request.json.data.reference).toBeTruthy()
    expect(s.db.get<{ n: number }>('SELECT (SELECT COUNT(*) FROM inquiries) + (SELECT COUNT(*) FROM quote_requests) + (SELECT COUNT(*) FROM bookings) AS n')!.n).toBe(3)
    const warnings = s.logs.filter((line) => line.includes('stored but not measured'))
    expect(warnings).toHaveLength(3)
    expect(warnings.join('\n')).not.toMatch(/example\.com|Anna|bakery/)
  })
})

describe('forgetting a person', () => {
  it('erasing an address removes the arrival kept with their records; the anonymous events stay', async () => {
    server = await on()
    await server.api('/api/quote-requests', { body: quote({ measurement: measurement() }) })
    await server.api('/api/contact', { body: contact({ measurement: measurement() }) })
    expect(count(server, 'lead_attribution')).toBe(2)
    eraseByEmail(server.app.context, 'anna@example.com')
    expect(count(server, 'lead_attribution')).toBe(0)
    expect(count(server, 'analytics_events')).toBe(2)
  })
})
