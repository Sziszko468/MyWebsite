import { LANGUAGES, type Language } from '../../config.ts'
import { isRecord } from '../../lib/text.ts'

/**
 * What a visit may report (PROMPT 39), checked on the server whatever the page sends: a closed list of events, the exact values each may carry (ids from a pattern,
 * values from a list, small whole numbers, yes/no; never free text), a page without its query or fragment, and how the visit arrived. The website's own list is
 * `src/analytics/events.ts`; `server/test/growthContract.test.ts` fails when the two differ. Pure: no database, no request.
 */

type Check = (value: unknown) => boolean

const SLUG = /^[a-z0-9][a-z0-9-]{0,59}$/
const slug: Check = (value) => typeof value === 'string' && SLUG.test(value)
const oneOf =
  (...allowed: readonly string[]): Check =>
  (value) =>
    typeof value === 'string' && allowed.includes(value)
const count: Check = (value) => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 999
const yesNo: Check = (value) => typeof value === 'boolean'

/** The calls to action the website marks (`data-cta`): a closed list, so a click can name only one of these. */
export const CTA_IDS = ['header-start', 'hero-projects', 'hero-contact', 'shop-services', 'service-quote', 'package-quote', 'full-experience-start', 'project-contact', 'project-demo', 'final-contact', 'consultation-book',
  // PROMPT 40: the starting points, the closing bands and the links between projects, services and packages.
  'solution-primary', 'solution-alternative', 'next-quote', 'next-full-experience', 'next-consultation', 'next-contact', 'starting-point', 'package-link', 'project-service', 'lab-experiences', 'build-service'] as const
export const CONTACT_CHANNELS = ['email', 'phone', 'github', 'linkedin', 'website', 'other'] as const
export const FORMS = ['quote', 'full-experience', 'contact', 'booking'] as const
const FLOWS = ['builder', 'full-experience'] as const

/** Every event a page may send, with the values it must carry (all of them, and nothing else). */
export const BROWSER_EVENTS: Readonly<Record<string, Readonly<Record<string, Check>>>> = {
  page_viewed: {},
  language_selected: { language: oneOf(...LANGUAGES) },
  shop_opened: {},
  service_viewed: { service: slug },
  package_viewed: { plan: slug },
  comparison_viewed: {},
  comparison_used: { plan: slug },
  package_selected: { need: slug, plan: slug },
  addon_selected: { need: slug, extra: slug },
  recommendation_viewed: { plan: slug },
  configurator_started: { flow: oneOf(...FLOWS) },
  configurator_completed: { needs: count },
  summary_viewed: { flow: oneOf(...FLOWS) },
  form_started: { form: oneOf(...FORMS) },
  quote_request_submitted: { form: oneOf('inquiry', 'contact', 'full-experience'), items: count },
  project_opened: { project: slug },
  lab_experience_opened: { experiment: slug },
  lab_interaction: { experiment: slug },
  cta_clicked: { cta: oneOf(...CTA_IDS) },
  contact_link_clicked: { channel: oneOf(...CONTACT_CHANNELS) },
  consultation_type_viewed: { type: slug },
  booking_started: {},
  booking_slot_selected: { type: slug },
  booking_submitted: { type: slug },
  booking_confirmed: { type: slug, confirmed: yesNo },
  booking_cancel_requested: {},
  booking_reschedule_requested: {},
}

/** Recorded by the server only, when it has stored what was sent: the proof of a submission. A page cannot send them. */
export const SERVER_EVENTS = ['quote_received', 'booking_received', 'contact_received'] as const
export type ServerEvent = (typeof SERVER_EVENTS)[number]

// ---- pages ---------------------------------------------------------------------------------------------------------------------------------

/** The first segment of every public page of the website (src/routes/pages.ts; the contract test compares). Anything else is stored as `/other`, so no free text is kept as a page. */
export const PAGE_ROOTS = ['', 'about', 'archive', 'cart', 'command-center', 'configure', 'consultation', 'contact', 'control-room', 'full-experience', 'lab', 'privacy', 'services', 'work'] as const

/** Pages that are somebody's own (a secret link, the client portal, a draft preview): nothing that happens there is stored. */
const PRIVATE_PAGE = /^\/(quote|request|client-portal|consultation\/booking|work\/preview)(\/|$)/
const PAGE_SHAPE = /^\/(?:[a-z0-9-]{1,60}(?:\/[a-z0-9-]{1,60}){0,3}\/?)?$/

/** The page as it is stored: `null` for a private page (the event is dropped), `/other` for anything that is not one of the website's pages. */
export function storedPage(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 250) return '/other'
  if (PRIVATE_PAGE.test(value)) return null
  if (!PAGE_SHAPE.test(value)) return '/other'
  const trimmed = value.length > 1 ? value.replace(/\/+$/, '') : value
  const root = trimmed.split('/')[1] ?? ''
  return (PAGE_ROOTS as readonly string[]).includes(root) ? trimmed : '/other'
}

// ---- how a visit arrived ------------------------------------------------------------------------------------------------------------------

export interface Touch {
  source: string
  medium: string
  campaign: string | null
  content: string | null
  referrer: string | null
}

const PARAM = /^[a-z0-9][a-z0-9._~-]{0,39}$/
/** Long unbroken runs look like identifiers, tokens or telephone numbers, not like campaign words. */
const LOOKS_LIKE_ID = /[0-9]{9,}|[a-z0-9]{24,}/
const DOMAIN = /^(?=.{4,100}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/

/** A campaign word as stored, or `null`: lower case, a short safe alphabet, nothing that looks like an address, a number or a token. */
export const campaignWord = (value: unknown): string | null => (typeof value === 'string' && PARAM.test(value) && !LOOKS_LIKE_ID.test(value) ? value : null)
export const referrerDomain = (value: unknown): string | null => (typeof value === 'string' && DOMAIN.test(value) ? value : null)

/** The source of a visit: a campaign word, a referring host, or `direct`. */
const sourceOf = (value: unknown): string => (value === 'direct' ? 'direct' : (referrerDomain(value) ?? campaignWord(value) ?? 'unknown'))

export function readTouch(value: unknown): Touch | null {
  if (!isRecord(value) || typeof value.source !== 'string' || typeof value.medium !== 'string') return null
  return {
    source: sourceOf(value.source),
    medium: campaignWord(value.medium) ?? 'none',
    campaign: campaignWord(value.campaign),
    content: campaignWord(value.content),
    referrer: referrerDomain(value.referrer),
  }
}

// ---- a visit and its events ---------------------------------------------------------------------------------------------------------------

export interface Visit {
  id: string
  language: Language
  landing: string
  returning: boolean
  touch: Touch
  first: Touch
}

const VISIT_ID = /^[0-9a-f]{32}$/
const EVENT_ID = /^[0-9a-f]{16,32}$/

/** The visit as sent, or `null` when it is not one (then nothing of the request is stored). A private landing page counts as `/other`. */
export function readVisit(value: unknown): Visit | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !VISIT_ID.test(value.id)) return null
  if (typeof value.language !== 'string' || !(LANGUAGES as readonly string[]).includes(value.language) || typeof value.returning !== 'boolean') return null
  const touch = readTouch(value.touch)
  const first = readTouch(value.first)
  if (!touch || !first) return null
  return { id: value.id, language: value.language as Language, landing: storedPage(value.landing) ?? '/other', returning: value.returning, touch, first }
}

export interface BrowserEvent {
  id: string
  name: string
  page: string
  props: Record<string, string | number | boolean>
}

// ---- what an event says about its visit -------------------------------------------------------------------------------------------------

export const STAGE_FLAGS = ['saw_content', 'saw_offer', 'quote_start', 'quote_done', 'booking_interest', 'booking_start', 'booking_done', 'contact_done'] as const
export type StageFlag = (typeof STAGE_FLAGS)[number]

const CONTENT_EVENTS = new Set(['project_opened', 'lab_experience_opened', 'service_viewed', 'shop_opened', 'package_viewed'])
const CONTENT_PAGES = new Set(['/work', '/about', '/lab', '/command-center', '/archive'])
const OFFER_EVENTS = new Set(['service_viewed', 'package_viewed', 'comparison_viewed', 'comparison_used', 'package_selected', 'addon_selected', 'recommendation_viewed'])

/**
 * The funnel facts one event establishes about its visit: the one definition of each stage (docs/analytics-growth/METRIC_DEFINITIONS.md). The server sets them on the
 * visit's row as the event is stored.
 */
export function stageFlags(name: string, page: string, props: Readonly<Record<string, unknown>>): StageFlag[] {
  const flags: StageFlag[] = []
  if (CONTENT_EVENTS.has(name) || (name === 'page_viewed' && (CONTENT_PAGES.has(page) || page.startsWith('/work/') || page.startsWith('/lab/')))) flags.push('saw_content')
  if (OFFER_EVENTS.has(name)) flags.push('saw_offer')
  if ((name === 'form_started' && (props.form === 'quote' || props.form === 'full-experience')) || name === 'summary_viewed' || name === 'configurator_completed') flags.push('quote_start')
  if (name === 'quote_received') flags.push('quote_done')
  if (name === 'booking_started' || name === 'consultation_type_viewed' || (name === 'page_viewed' && page === '/consultation')) flags.push('booking_interest')
  if (name === 'booking_slot_selected' || (name === 'form_started' && props.form === 'booking')) flags.push('booking_start')
  if (name === 'booking_received') flags.push('booking_done')
  if (name === 'contact_received') flags.push('contact_done')
  return flags
}

/** One event as sent, or why it is not stored: `invalid` (not on the list, a wrong or extra value) or `private` (it happened on somebody's own page). */
export function readEvent(value: unknown): BrowserEvent | 'invalid' | 'private' {
  if (!isRecord(value) || typeof value.id !== 'string' || !EVENT_ID.test(value.id) || typeof value.name !== 'string') return 'invalid'
  if (!Object.prototype.hasOwnProperty.call(BROWSER_EVENTS, value.name)) return 'invalid'
  const schema = BROWSER_EVENTS[value.name]
  const given = value.props === undefined ? {} : value.props
  if (!isRecord(given)) return 'invalid'
  const keys = Object.keys(given)
  if (keys.length !== Object.keys(schema).length || keys.some((key) => !Object.prototype.hasOwnProperty.call(schema, key) || !schema[key](given[key]))) return 'invalid'
  const page = storedPage(value.page)
  if (page === null) return 'private'
  return { id: value.id, name: value.name, page, props: given as Record<string, string | number | boolean> }
}
