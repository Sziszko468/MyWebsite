import { API_BASE, apiEndpoint } from '../config/api'
import { isLanguage } from '../i18n/config'
import { splitLanguage } from '../i18n/paths'
import { readTouch } from './attribution'
import { consentStore, mayMeasure } from './consent'
import type { AnalyticsEvent, AnalyticsProvider } from './events'
import { publicPage } from './tracker'
import { browserStores, forgetVisit, randomHex, visitFor, type Arrival, type Stores, type Visit } from './visit'

/**
 * The site's own collector (PROMPT 39): used when the build says `VITE_ANALYTICS_ENDPOINT=first-party` and a backend is configured. Events (only after consent: the
 * tracker sends nothing otherwise) are gathered for a moment and posted in one small request to this site's own server, with the visit they belong to; events on
 * somebody's own pages are never sent. Failures are ignored: nothing is retried, queued for later or allowed to affect the page. When the server answers that it does
 * not measure this browser (switched off, a privacy signal, a signed-in customer or administrator), forms carry no measurement either.
 */

export const FIRST_PARTY = 'first-party'
export const EVENTS_PATH = '/api/analytics/events'
const BATCH = 20
const WAIT_MS = 800
const REPEAT_MS = 1000
const PRIVATE = /^\/(quote|request|client-portal|consultation\/booking|work\/preview)(\/|$)/

export interface FirstPartyDeps {
  fetch?: typeof fetch
  beacon?: (url: string, body: Blob) => boolean
  now?: () => number
  later?: (run: () => void, ms: number) => unknown
  stores?: Stores
}

interface Queued {
  id: string
  name: string
  props: AnalyticsEvent['props']
  page: string
}

export interface FirstPartyProvider extends AnalyticsProvider {
  flush(): void
  /** The page is going away: what is waiting goes with `sendBeacon`, which survives it. */
  leaving(): void
  /** The visit forms may describe, or `null` when nothing may be measured (no consent, or the server declined). */
  visit(): Visit | null
  /** Drops what is waiting and everything stored: consent was taken back. */
  forget(): void
}

export function firstPartyProvider(endpoint: string, arrival: Arrival, deps: FirstPartyDeps = {}): FirstPartyProvider {
  const send = deps.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args))
  const now = deps.now ?? (() => Date.now())
  const later = deps.later ?? ((run: () => void, ms: number) => setTimeout(run, ms))
  const stores = () => deps.stores ?? browserStores()
  let queue: Queued[] = []
  let scheduled = false
  let held: Visit | null = null
  let language = 'hu'
  /** The server answered 204: it does not measure this browser. */
  let declined = false
  const recent = new Map<string, number>()

  const visitNow = (): Visit => (held = visitFor(arrival, isLanguage(language) ? language : 'hu', new Date(now()), stores(), held))

  const body = (events: Queued[]) => JSON.stringify({ v: 1, visit: visitNow(), events })

  const flush = () => {
    scheduled = false
    while (queue.length > 0 && mayMeasure()) {
      const events = queue.splice(0, BATCH)
      void send(endpoint, {
        method: 'POST',
        body: body(events),
        keepalive: true,
        // The cookies of this site go along so the server can leave signed-in people out of the visitor figures.
        credentials: 'same-origin',
        referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      })
        .then((response) => {
          if (response.status === 204) declined = true
          else if (response.ok) declined = false
        })
        .catch(() => undefined)
    }
  }

  return {
    id: FIRST_PARTY,
    send(event) {
      if (PRIVATE.test(event.page)) return
      const key = `${event.name} ${event.page} ${JSON.stringify(event.props)}`
      const at = now()
      // The same thing reported twice at once (a double click, a re-render) is one event.
      if (at - (recent.get(key) ?? -REPEAT_MS) < REPEAT_MS) return
      recent.set(key, at)
      if (recent.size > 200) recent.clear()
      language = event.lang
      queue.push({ id: randomHex(12), name: event.name, props: event.props, page: event.page })
      if (queue.length >= BATCH) flush()
      else if (!scheduled) {
        scheduled = true
        later(flush, WAIT_MS)
      }
    },
    flush,
    leaving() {
      if (queue.length === 0 || !mayMeasure()) return
      const beacon = deps.beacon ?? (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function' ? (url: string, data: Blob) => navigator.sendBeacon(url, data) : null)
      if (!beacon) return flush()
      while (queue.length > 0) {
        const events = queue.splice(0, BATCH)
        beacon(endpoint, new Blob([body(events)], { type: 'text/plain;charset=UTF-8' }))
      }
    },
    visit: () => (declined || !mayMeasure() ? null : visitNow()),
    forget() {
      queue = []
      held = null
      recent.clear()
      forgetVisit(stores())
    },
  }
}

let active: FirstPartyProvider | null = null

/**
 * Creates the collector, remembers it for the forms, and ties it to the page: what is waiting leaves with the page, and taking consent back drops it and what
 * the browser keeps. Called once, from analytics/setup.ts.
 */
export function startFirstParty(endpoint: string, deps: FirstPartyDeps = {}): FirstPartyProvider {
  const here = typeof window === 'undefined' ? null : window.location
  const referrer = typeof document === 'undefined' ? '' : document.referrer
  const arrival: Arrival = { landing: here ? publicPage(splitLanguage(here.pathname).rest) : '/', touch: readTouch(here?.search ?? '', referrer, here?.hostname ?? '') }
  const provider = firstPartyProvider(endpoint, arrival, deps)
  active = provider
  if (typeof window !== 'undefined') window.addEventListener('pagehide', () => provider.leaving())
  consentStore.subscribe(() => {
    if (consentStore.get() !== 'granted') provider.forget()
  })
  // A choice made before this page load that is not a yes: nothing may stay from an earlier visit.
  if (consentStore.get() === 'denied') provider.forget()
  return provider
}

/**
 * What a form sends beside its answers so the server can count the submission and how the sender arrived: only to this site's own backend, only with consent, and
 * only while the server measures this browser. Otherwise nothing is added. The events waiting are sent first, so the visit exists.
 */
export function measurementFor(endpoint: string | null): { measurement?: { v: 1; visit: Visit } } {
  if (!active || API_BASE === null || !endpoint || !endpoint.startsWith(`${API_BASE}/api/`)) return {}
  const visit = active.visit()
  if (!visit) return {}
  active.flush()
  return { measurement: { v: 1, visit } }
}

export const firstPartyEndpoint = (value: unknown): string | null => (typeof value === 'string' && value.trim() === FIRST_PARTY ? apiEndpoint(EVENTS_PATH) : null)
