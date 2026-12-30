import { randomBytes } from 'node:crypto'
import type { TestServer } from './helpers.ts'

/** What the visitor-analytics tests share (PROMPT 39): a visit, events and the request the website's collector sends. */

export const hex = (characters: number): string => randomBytes(characters / 2).toString('hex')

export const touch = (over: Record<string, unknown> = {}) => ({ source: 'direct', medium: 'none', campaign: null, content: null, referrer: null, ...over })

export const visit = (over: Record<string, unknown> = {}) => {
  const arrived = (over.touch as Record<string, unknown> | undefined) ?? touch()
  return { id: hex(32), language: 'en', landing: '/', returning: false, touch: arrived, first: arrived, ...over }
}

export const event = (name: string, props: Record<string, unknown> = {}, page = '/') => ({ id: hex(24), name, props, page })

export const send = (server: TestServer, who: ReturnType<typeof visit>, events: unknown[], headers: Record<string, string> = {}) =>
  server.api('/api/analytics/events', { method: 'POST', raw: JSON.stringify({ v: 1, visit: who, events }), headers: { 'Content-Type': 'text/plain;charset=UTF-8', ...headers } })

export const rows = <T = Record<string, unknown>>(server: TestServer, sql: string, params: Array<string | number | null> = []): T[] => server.db.all<T & Record<string, unknown>>(sql, params)

export const count = (server: TestServer, table: 'analytics_visits' | 'analytics_events' | 'lead_attribution'): number => {
  const sql = { analytics_visits: 'SELECT COUNT(*) AS n FROM analytics_visits', analytics_events: 'SELECT COUNT(*) AS n FROM analytics_events', lead_attribution: 'SELECT COUNT(*) AS n FROM lead_attribution' }[table]
  return server.db.get<{ n: number }>(sql)!.n
}

export const HOUR_MS = 3_600_000
export const DAY_MS = 86_400_000

/** Moves the server's clock forward to an instant. */
export function at(server: TestServer, instant: string): void {
  const ahead = Date.parse(instant) - server.clock.now().getTime()
  if (ahead < 0) throw new Error(`the test clock cannot go back to ${instant}`)
  server.clock.advance(ahead)
}
