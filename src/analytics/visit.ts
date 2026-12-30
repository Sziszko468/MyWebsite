import type { Language } from '../i18n/config'
import type { Touch } from './attribution'

/**
 * What the first-party measurement keeps in the browser (PROMPT 39), only after the visitor agreed, and removes when they take the agreement back:
 *
 *   - `cc-visit-v1` (sessionStorage, this tab only): a random id for this visit, the page and the campaign it arrived with, and whether this browser visited before.
 *   - `cc-measure-v1` (localStorage): the first day this browser agreed and visited, the last one, and how it first arrived (kept for the first-touch window).
 *
 * No cookie, no identifier that outlives the tab, no name or address. With storage blocked the visit lives in memory until the page is closed.
 */

export const VISIT_KEY = 'cc-visit-v1'
export const MEASURE_KEY = 'cc-measure-v1'
/** How long the first arrival is remembered for first-touch attribution; after that the next visit's arrival takes its place. */
export const FIRST_TOUCH_DAYS = 90

export interface Visit {
  id: string
  language: Language
  landing: string
  returning: boolean
  touch: Touch
  first: Touch
}

/** What was read from the first address of this page load, held in memory only until a visit may be made. */
export interface Arrival {
  landing: string
  touch: Touch
}

interface Remembered {
  v: 1
  firstDay: string
  lastDay: string
  first: Touch
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null

const browserStore = (kind: 'localStorage' | 'sessionStorage'): Store => {
  try {
    return typeof window === 'undefined' ? null : window[kind]
  } catch {
    return null
  }
}

export interface Stores {
  session: Store
  local: Store
}

export const browserStores = (): Stores => ({ session: browserStore('sessionStorage'), local: browserStore('localStorage') })

function read(store: Store, key: string): unknown {
  try {
    const raw = store?.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function write(store: Store, key: string, value: unknown): void {
  try {
    store?.setItem(key, JSON.stringify(value))
  } catch {
    // Kept in memory for this page only.
  }
}

const isTouch = (value: unknown): value is Touch => typeof value === 'object' && value !== null && typeof (value as Touch).source === 'string' && typeof (value as Touch).medium === 'string'
const isVisit = (value: unknown): value is Visit & { v: 1 } => {
  const v = value as (Visit & { v: 1 }) | null
  return typeof v === 'object' && v !== null && v.v === 1 && typeof v.id === 'string' && /^[0-9a-f]{32}$/.test(v.id) && typeof v.landing === 'string' && typeof v.returning === 'boolean' && isTouch(v.touch) && isTouch(v.first)
}
const isRemembered = (value: unknown): value is Remembered => {
  const r = value as Remembered | null
  return typeof r === 'object' && r !== null && r.v === 1 && /^\d{4}-\d{2}-\d{2}$/.test(r.firstDay) && /^\d{4}-\d{2}-\d{2}$/.test(r.lastDay) && isTouch(r.first)
}

/** Random bytes as hex: the visit's id and each event's. */
export function randomHex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((value) => value.toString(16).padStart(2, '0')).join('')
}

const dayOf = (now: Date): string => now.toISOString().slice(0, 10)
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)

/**
 * The visit of this tab: the one it already has, or a new one made from the arrival. A new visit looks at what the browser remembers (returning = it visited on an
 * earlier day; the first touch is the remembered one while the window lasts) and records today.
 */
export function visitFor(arrival: Arrival, language: Language, now: Date, stores: Stores, held: Visit | null): Visit {
  const stored = read(stores.session, VISIT_KEY)
  if (isVisit(stored)) {
    return { id: stored.id, language: stored.language, landing: stored.landing, returning: stored.returning, touch: stored.touch, first: stored.first }
  }
  if (held) return held
  const today = dayOf(now)
  const remembered = read(stores.local, MEASURE_KEY)
  const known = isRemembered(remembered) && daysBetween(remembered.firstDay, today) >= 0 ? remembered : null
  const current = known !== null && daysBetween(known.firstDay, today) < FIRST_TOUCH_DAYS ? known : null
  const visit: Visit = {
    id: randomHex(16),
    language,
    landing: arrival.landing,
    returning: known !== null && known.lastDay < today,
    touch: arrival.touch,
    first: current?.first ?? arrival.touch,
  }
  write(stores.session, VISIT_KEY, { v: 1, ...visit })
  write(stores.local, MEASURE_KEY, { v: 1, firstDay: current?.firstDay ?? today, lastDay: today, first: visit.first } satisfies Remembered)
  return visit
}

/** Removes what the measurement keeps: called when the visitor takes the agreement back. */
export function forgetVisit(stores: Stores): void {
  for (const [store, key] of [
    [stores.session, VISIT_KEY],
    [stores.local, MEASURE_KEY],
  ] as const) {
    try {
      store?.removeItem(key)
    } catch {
      // Nothing to remove.
    }
  }
}
