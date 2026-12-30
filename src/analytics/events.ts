import type { LabId } from '../content/lab'
import type { ExtraId } from '../content/services/addons'
import type { NeedId, PlanId, ServiceId } from '../content/services/ids'
import type { Language } from '../i18n/config'

/**
 * Every event the site can report, and the only things an event may carry: the id of something the
 * visitor looked at (a service, a package, a project, an experiment), a yes/no, or a count. There is no
 * free-text property on purpose: a project description, a name, an e-mail address or anything typed
 * into a form has no place in this list, and `sanitize` (tracker.ts) drops whatever does not fit as
 * well, so a mistake at a call site cannot leak text.
 */
export interface AnalyticsEvents {
  /** A service's page was opened. */
  service_viewed: { service: ServiceId }
  /** A package (or "custom") was chosen for a need, on a service page, in the builder or in the cart. */
  package_selected: { need: NeedId; plan: PlanId }
  /** The request builder reached its last step. `needs` is how many services are in the request. */
  configurator_completed: { needs: number }
  /** A request or message was sent and the receiving end said it arrived. `full-experience`: the custom project request (no cart lines). */
  quote_request_submitted: { form: 'inquiry' | 'contact' | 'full-experience'; items: number }
  /** The Shop's front page was opened (PROMPT 20). */
  shop_opened: Record<string, never>
  /** A package's own page was opened. */
  package_viewed: { plan: PlanId }
  /** The package comparison came into view (once per visit to the front page). */
  comparison_viewed: Record<string, never>
  /** An add-on was put on a line of the cart: which service and which add-on (ids), never anything typed. */
  addon_selected: { need: NeedId; extra: ExtraId }
  /** The request builder or the FULL EXPERIENCE configurator was opened. */
  configurator_started: { flow: 'builder' | 'full-experience' }
  /** The package finder showed a suggestion: which package (an id). */
  recommendation_viewed: { plan: PlanId }
  /** The review of a request was on the screen before it was sent. */
  summary_viewed: { flow: 'builder' | 'full-experience' }
  /** A project's page was opened. The project is its address (a slug: lowercase letters, digits and hyphens, chosen by the owner). */
  project_opened: { project: string }
  /** A Lab experience was opened. */
  lab_experience_opened: { experiment: LabId }
  /** A consultation type was chosen (PROMPT 24): its code, which the owner chose (lowercase letters, digits and hyphens). Nothing typed. */
  consultation_type_viewed: { type: string }
  /** The booking page was opened with booking available. */
  booking_started: Record<string, never>
  /** A free time was chosen. */
  booking_slot_selected: { type: string }
  /** The booking was sent (before the server answered). */
  booking_submitted: { type: string }
  /** The server made the booking: `confirmed` is false when it waits for the owner. No name, address, reference or text. */
  booking_confirmed: { type: string; confirmed: boolean }
  /** A customer asked to cancel (or cancelled, when no approval is needed) on their booking page. */
  booking_cancel_requested: Record<string, never>
  /** A customer asked to move (or moved) their booking on their booking page. */
  booking_reschedule_requested: Record<string, never>
  /** A page of the website was shown (PROMPT 39). Which page is the event's `page`. */
  page_viewed: Record<string, never>
  /** The visitor chose another language with the language switcher. */
  language_selected: { language: Language }
  /** A package was chosen in the tier comparison (looking, not yet asking). */
  comparison_used: { plan: PlanId }
  /** The first thing typed or chosen in a form, once per form on the screen. Which form, never what. */
  form_started: { form: FormId }
  /** The first touch of an experiment's stage or controls. */
  lab_interaction: { experiment: LabId }
  /** One of the marked calls to action was used (`data-cta`): which one. */
  cta_clicked: { cta: CtaId }
  /** A link that starts a contact was used: the kind of channel only, never the address. */
  contact_link_clicked: { channel: ContactChannel }
}

/** The forms whose start is reported (the server's list, server/src/modules/analytics/visitorModel.ts, is the same). */
export const FORM_IDS = ['quote', 'full-experience', 'contact', 'booking'] as const
export type FormId = (typeof FORM_IDS)[number]

/** The calls to action that can be reported. An element is marked with `data-cta="<id>"`; any other value is ignored. */
export const CTA_IDS = ['header-start', 'hero-projects', 'hero-contact', 'shop-services', 'service-quote', 'package-quote', 'full-experience-start', 'project-contact', 'project-demo', 'final-contact', 'consultation-book',
  // PROMPT 40: the starting points, the closing bands and the links between projects, services and packages.
  'solution-primary', 'solution-alternative', 'next-quote', 'next-full-experience', 'next-consultation', 'next-contact', 'starting-point', 'package-link', 'project-service', 'lab-experiences', 'build-service'] as const
export type CtaId = (typeof CTA_IDS)[number]

export const CONTACT_CHANNELS = ['email', 'phone', 'github', 'linkedin', 'website', 'other'] as const
export type ContactChannel = (typeof CONTACT_CHANNELS)[number]

export type EventName = keyof AnalyticsEvents

/** What a provider receives. `page` is the path only (no query, no fragment). */
export interface AnalyticsEvent {
  name: EventName
  props: Record<string, string | number | boolean>
  page: string
  lang: string
  /** Milliseconds since 1970, set when the event happened. */
  time: number
}

/** A destination for events. The site knows nothing about any vendor: a provider is anything with this shape. */
export interface AnalyticsProvider {
  id: string
  send(event: AnalyticsEvent): void
}

export const EVENT_NAMES: readonly EventName[] = [
  'service_viewed',
  'package_selected',
  'configurator_completed',
  'quote_request_submitted',
  'shop_opened',
  'package_viewed',
  'comparison_viewed',
  'addon_selected',
  'configurator_started',
  'recommendation_viewed',
  'summary_viewed',
  'project_opened',
  'lab_experience_opened',
  'consultation_type_viewed',
  'booking_started',
  'booking_slot_selected',
  'booking_submitted',
  'booking_confirmed',
  'booking_cancel_requested',
  'booking_reschedule_requested',
  'page_viewed',
  'language_selected',
  'comparison_used',
  'form_started',
  'lab_interaction',
  'cta_clicked',
  'contact_link_clicked',
]
