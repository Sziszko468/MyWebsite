import { randomBytes } from 'node:crypto'
import type { AppContext, RequestCtx } from '../../context.ts'
import { badJson } from '../../http/errors.ts'
import { empty, json, type Reply } from '../../http/reply.ts'
import { isRecord } from '../../lib/text.ts'
import { addMs, DAY, HOUR, iso } from '../../lib/time.ts'
import { sessionCookieName } from '../auth/sessions.ts'
import { clientCookieName } from '../customers/sessions.ts'
import { readEvent, readVisit, STAGE_FLAGS, stageFlags, type ServerEvent, type Visit } from './visitorModel.ts'

/**
 * Storing what visits report (PROMPT 39), and forgetting it again. Nothing is stored unless the owner switched collection on, the browser does not ask not to be
 * tracked, and nobody is signed in on it (an administrator's or a customer's own activity is not visitor activity). Every write is bounded: a request holds at most
 * `MAX_BATCH` events, a visit at most `MAX_EVENTS_PER_VISIT`, a day at most the configured number, and old rows are deleted. Measuring a submitted form can never
 * change what happens to the form: it runs after the record is stored and swallows its own failures.
 */

export const BODY_LIMIT = 16 * 1024
export const MAX_BATCH = 20
export const MAX_EVENTS_PER_VISIT = 200

/** Times are kept to the hour: enough for days in any business time zone, too coarse to pick out one request among the records. */
export const hourOf = (instant: Date): string => iso(new Date(Math.floor(instant.getTime() / HOUR) * HOUR))

export function exclusion(ctx: RequestCtx): 'off' | 'privacy_signal' | 'signed_in' | null {
  if (!ctx.app.config.analytics.collection) return 'off'
  const headers = ctx.req.headers
  if (headers['sec-gpc'] === '1' || headers.dnt === '1') return 'privacy_signal'
  if (ctx.cookies[sessionCookieName(ctx.app)] || ctx.cookies[clientCookieName(ctx.app)]) return 'signed_in'
  return null
}

function storeVisit(app: AppContext, visit: Visit, hour: string): void {
  const { touch, first } = visit
  app.db.run(
    `INSERT OR IGNORE INTO analytics_visits (id, started_hour, language, landing_page, returning_visit, source, medium, campaign, content, referrer_domain, first_source, first_medium, first_campaign, first_content, first_referrer_domain)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [visit.id, hour, visit.language, visit.landing, visit.returning ? 1 : 0, touch.source, touch.medium, touch.campaign, touch.content, touch.referrer, first.source, first.medium, first.campaign, first.content, first.referrer],
  )
}

/** Counts one stored event on its visit and sets what it establishes about the visit (a flag once set stays set). */
function noteOnVisit(app: AppContext, visitId: string, name: string, page: string, props: Readonly<Record<string, unknown>>): void {
  const set = new Set<string>(stageFlags(name, page, props))
  app.db.run(
    `UPDATE analytics_visits SET event_count = event_count + 1, saw_content = MAX(saw_content, ?), saw_offer = MAX(saw_offer, ?), quote_start = MAX(quote_start, ?), quote_done = MAX(quote_done, ?),
            booking_interest = MAX(booking_interest, ?), booking_start = MAX(booking_start, ?), booking_done = MAX(booking_done, ?), contact_done = MAX(contact_done, ?) WHERE id = ?`,
    [...STAGE_FLAGS.map((flag) => (set.has(flag) ? 1 : 0)), visitId],
  )
}

const lastPurge = new WeakMap<AppContext, string>()

/** The daily maintenance also purges; this makes retention hold on a server that is restarted more often than that. */
function purgeOnceADay(app: AppContext): void {
  const today = app.clock.now().toISOString().slice(0, 10)
  if (lastPurge.get(app) === today) return
  lastPurge.set(app, today)
  purgeAnalytics(app)
}

export interface Stored {
  accepted: number
  ignored: number
}

/** The events of one request: the valid, public ones that fit under the limits, once each. */
export function storeEvents(app: AppContext, visit: Visit, events: readonly unknown[]): Stored {
  purgeOnceADay(app)
  const now = app.clock.now()
  const hour = hourOf(now)
  const dayStart = iso(new Date(Math.floor(now.getTime() / DAY) * DAY))
  return app.db.transaction(() => {
    let room = app.config.analytics.dailyEventLimit - (app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM analytics_events WHERE hour >= ?', [dayStart])?.n ?? 0)
    let held: number | null = null
    const result: Stored = { accepted: 0, ignored: 0 }
    for (const raw of events) {
      const event = readEvent(raw)
      if (typeof event === 'string' || room <= 0) {
        result.ignored += 1
        continue
      }
      if (held === null) {
        storeVisit(app, visit, hour)
        held = app.db.get<{ n: number }>('SELECT event_count AS n FROM analytics_visits WHERE id = ?', [visit.id])?.n ?? 0
      }
      const added =
        held < MAX_EVENTS_PER_VISIT
          ? app.db.run('INSERT OR IGNORE INTO analytics_events (visit_id, event_id, name, page, props, source, hour, language) SELECT id, ?, ?, ?, ?, ?, ?, language FROM analytics_visits WHERE id = ?', [event.id, event.name, event.page, JSON.stringify(event.props), 'browser', hour, visit.id]).changes
          : 0
      if (added === 0) result.ignored += 1
      else {
        result.accepted += 1
        held += 1
        room -= 1
        noteOnVisit(app, visit.id, event.name, event.page, event.props)
      }
    }
    return result
  })
}

/**
 * `POST /api/analytics/events`. The body is read as text whatever type it is declared as (a `sendBeacon` cannot send `application/json` to another origin). A request
 * that is not an envelope is a 400; one that is excluded is answered 204 and nothing happens; otherwise 202 says how many events were kept.
 */
export async function receiveEvents(ctx: RequestCtx): Promise<Reply> {
  const buffer = await ctx.body(BODY_LIMIT)
  if (exclusion(ctx) !== null) return empty(204)
  let value: unknown
  try {
    value = JSON.parse(buffer.toString('utf8'))
  } catch {
    throw badJson()
  }
  if (!isRecord(value) || value.v !== 1 || !Array.isArray(value.events) || value.events.length === 0 || value.events.length > MAX_BATCH) throw badJson('Not a measurement request.')
  const visit = readVisit(value.visit)
  if (!visit) throw badJson('Not a measurement request.')
  return json(storeEvents(ctx.app, visit, value.events), { status: 202 })
}

// ---- submissions -------------------------------------------------------------------------------------------------------------------------

type Form = 'quote' | 'booking' | 'contact'

const SUBMISSION: Record<Form, { event: ServerEvent; page: string; find: string; column: 'quote_request_id' | 'booking_id' | 'inquiry_id' }> = {
  quote: { event: 'quote_received', page: '/configure', find: 'SELECT id FROM quote_requests WHERE reference = ?', column: 'quote_request_id' },
  booking: { event: 'booking_received', page: '/consultation', find: 'SELECT id FROM bookings WHERE reference = ?', column: 'booking_id' },
  contact: { event: 'contact_received', page: '/contact', find: 'SELECT id FROM inquiries WHERE reference = ?', column: 'inquiry_id' },
}

/**
 * Records that a form was stored (the only proof of a conversion), and how its sender arrived, when the page sent `measurement` (it does so only with the visitor's
 * consent). Call it after the record is saved. Nothing here can fail the request; a repeat of the same submission is not counted again.
 */
export function recordSubmission(ctx: RequestCtx, form: Form, measurement: unknown, result: { reference: string; duplicate: boolean }): void {
  try {
    if (result.duplicate || exclusion(ctx) !== null || !isRecord(measurement) || measurement.v !== 1) return
    const visit = readVisit(measurement.visit)
    if (!visit) return
    const spec = SUBMISSION[form]
    const { db, clock } = ctx.app
    const hour = hourOf(clock.now())
    db.transaction(() => {
      const record = db.get<{ id: string }>(spec.find, [result.reference])
      if (!record) return
      storeVisit(ctx.app, visit, hour)
      db.run('INSERT INTO analytics_events (visit_id, event_id, name, page, props, source, hour, language) SELECT id, ?, ?, ?, ?, ?, ?, language FROM analytics_visits WHERE id = ?', [randomBytes(12).toString('hex'), spec.event, spec.page, '{}', 'server', hour, visit.id])
      noteOnVisit(ctx.app, visit.id, spec.event, spec.page, {})
      const { touch, first } = visit
      // A column name from the constant table above (named `sql` so the project's static SQL rule sees what it is), never input.
      const sql = { column: spec.column }
      db.run(
        `INSERT OR IGNORE INTO lead_attribution (${sql.column}, returning_visit, landing_page, source, medium, campaign, content, referrer_domain, first_source, first_medium, first_campaign, first_content, first_referrer_domain, recorded_hour)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [record.id, visit.returning ? 1 : 0, visit.landing, touch.source, touch.medium, touch.campaign, touch.content, touch.referrer, first.source, first.medium, first.campaign, first.content, first.referrer, hour],
      )
    })
  } catch (error) {
    ctx.log.warn('the submission was stored but not measured', { form, error: error instanceof Error ? error.name : 'unknown' })
  }
}

// ---- forgetting, and what exists --------------------------------------------------------------------------------------------------------

export interface AnalyticsPurge {
  visits: number
  events: number
  attributions: number
}

/** Deletes everything older than the retention period. Run by the daily maintenance and once a day while events arrive. */
export function purgeAnalytics(app: AppContext): AnalyticsPurge {
  const cutoff = iso(addMs(app.clock.now(), -app.config.analytics.retentionDays * DAY))
  return app.db.transaction(() => {
    const events = app.db.run('DELETE FROM analytics_events WHERE hour < ?', [cutoff]).changes
    // A visit older than the period goes with whatever it still holds (the cascade).
    const visits = app.db.run('DELETE FROM analytics_visits WHERE started_hour < ?', [cutoff]).changes
    const attributions = app.db.run('DELETE FROM lead_attribution WHERE recorded_hour < ?', [cutoff]).changes
    return { visits, events, attributions }
  })
}

export interface CollectionInfo {
  enabled: boolean
  /** The hour of the oldest and of the newest visit stored; `null` while nothing is. */
  firstHour: string | null
  lastHour: string | null
}

export function collectionInfo(app: AppContext): CollectionInfo {
  // Two lookups, each answered from the end of the index: asked for together, SQLite reads every row.
  const row = app.db.get<{ first: string | null; last: string | null }>('SELECT (SELECT MIN(started_hour) FROM analytics_visits) AS first, (SELECT MAX(started_hour) FROM analytics_visits) AS last', [])
  return { enabled: app.config.analytics.collection, firstHour: row?.first ?? null, lastHour: row?.last ?? null }
}
