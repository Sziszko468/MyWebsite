import { ApiError } from '../api/client'
import { AUTOMATION_STATUSES, RUN_STATUSES, TRIGGERS, type OutcomeItem, type ParamSpec, type Schedule } from '../api/automationCenter'
import { humanize, moment } from '../automation/model'
import type { AutomationLanguage } from '../i18n/automation'
import type { CenterText } from '../i18n/automationCenter'

/**
 * What the Automation Center's screens compute from what the server sent (PROMPT 41): how to word a code, a schedule, a duration and a value, which filters live in the address, and
 * which of a run's links may become a link. Never a decision: the server decides what exists, what may run and who may do what.
 */

export { humanize, moment }

export const word = (map: Record<string, string>, code: string | null | undefined): string => (code ? (map[code] ?? humanize(code)) : '—')

export const fill = (template: string, values: Record<string, string | number>): string => template.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match))

export const typeName = (t: CenterText, type: string): string => (t.types as Record<string, { name: string; summary: string }>)[type]?.name ?? humanize(type)
export const typeSummary = (t: CenterText, type: string): string => (t.types as Record<string, { name: string; summary: string }>)[type]?.summary ?? ''

/** A setting's name: the comparison window of the conversion type is a choice of days, unlike the other "days". */
export function paramLabel(t: CenterText, name: string, spec: ParamSpec): string {
  const words = t.params as unknown as Record<string, { label: string; hint: string } | undefined>
  const entry = name === 'days' && spec.kind === 'choice' ? t.params.window : words[name]
  return entry?.label ?? humanize(name)
}

export function paramHint(t: CenterText, name: string, spec: ParamSpec): string {
  const words = t.params as unknown as Record<string, { label: string; hint: string } | undefined>
  if (spec.kind === 'choice') return t.params.window.hint
  return fill(words[name]?.hint ?? '', { min: spec.min, max: spec.max })
}

/** A schedule in words, in the business time zone. */
export function scheduleWords(t: CenterText, schedule: Schedule): string {
  if (schedule.kind === 'none' || schedule.time === null) return t.schedule.none
  if (schedule.kind === 'daily') return fill(t.schedule.daily, { time: schedule.time })
  const weekday = t.weekdays[(schedule.weekday ?? 1) - 1] ?? ''
  return fill(t.schedule.weekly, { time: schedule.time, weekday })
}

const LOCALES: Record<AutomationLanguage, string> = { hu: 'hu-HU', en: 'en-GB', nl: 'nl-NL' }

/** A run's time: milliseconds under a second, else seconds with one decimal in the language's own number format. */
export function durationWords(t: CenterText, ms: number | null, language: AutomationLanguage): string {
  if (ms === null) return '—'
  if (ms < 1000) return fill(t.duration.ms, { value: new Intl.NumberFormat(LOCALES[language]).format(ms) })
  return fill(t.duration.s, { value: new Intl.NumberFormat(LOCALES[language], { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.round(ms / 100) / 10) })
}

/** The kinds whose value is a share, in per cent; the others' is a count. */
const PERCENT_KINDS = new Set(['conversion_rose', 'conversion_fell', 'services_few_quote_starts', 'quote_starts_few_submissions', 'booking_starts_few_submissions', 'campaign_low_engagement', 'project_low_action'])

export function valueWords(t: CenterText, language: AutomationLanguage, item: OutcomeItem): string {
  if (item.value === null) return '—'
  const number = new Intl.NumberFormat(LOCALES[language], { maximumFractionDigits: 1, signDisplay: PERCENT_KINDS.has(item.kind) && item.kind.startsWith('conversion_') ? 'exceptZero' : 'auto' }).format(item.value)
  return fill(PERCENT_KINDS.has(item.kind) ? t.values.percent : t.values.count, { value: number })
}

/** A date the server sent: a whole day is shown as a day, an instant with the time. */
export function dateWords(value: string | null, language: AutomationLanguage): string {
  if (value === null) return '—'
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T12:00:00Z`)
    return new Intl.DateTimeFormat(LOCALES[language], { dateStyle: 'medium', timeZone: 'UTC' }).format(date)
  }
  return moment(value, language)
}

/**
 * A page of the administration a finding points to. The server keeps only paths of this shape (modules/automation/redact.ts); the screen checks again before making a link, so a stored
 * value can never become a link elsewhere.
 */
export const ADMIN_PATH = /^\/[a-z0-9-]+(\/[A-Za-z0-9-]+){0,4}(\?[a-z]+=[a-z0-9_-]+)?$/
export const safePath = (path: string | null): string | null => (path !== null && ADMIN_PATH.test(path) ? path : null)

export const AUTOMATION_REFERENCE = /^AUT-[A-Z0-9]{8}$/
export const RUN_REFERENCE = /^RUN-[A-Z0-9]{8}$/

/** What a failed request means for the person, in the screen's language: the server's reason code if it has a sentence, else the kind of failure. Never a technical message. */
export function errorWords(t: CenterText, error: unknown): string {
  if (!(error instanceof ApiError)) return t.errors.generic
  const reason = typeof error.details.reason === 'string' ? error.details.reason : null
  if (reason !== null && reason in t.errors) return (t.errors as unknown as Record<string, string>)[reason]!
  if (error.status === 403) return t.errors.forbidden
  if (error.status === 404) return t.errors.notFound
  return t.errors.generic
}

/** The field errors of a refused configuration, worded, by field name (`params.days`, `schedule.time`, `label`, …). */
export function fieldErrors(t: CenterText, error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {}
  const fields = t.errors.fields as Record<string, string>
  return Object.fromEntries(Object.entries(error.fields).map(([field, code]) => [field, fields[code] ?? t.errors.fields.invalid]))
}

// ---- the views and their filters, in the address ----------------------------------------------------------------------------------------

export const TABS = ['overview', 'automations', 'runs', 'approvals', 'catalog'] as const
export type Tab = (typeof TABS)[number]

export interface Filters {
  status: string
  type: string
  trigger: string
  from: string
  to: string
  q: string
  automation: string
  page: number
}

export const DEFAULT_FILTERS: Filters = { status: '', type: '', trigger: '', from: '', to: '', q: '', automation: '', page: 1 }

const DAY = /^\d{4}-\d{2}-\d{2}$/
const TYPE = /^[a-z][a-z_]{2,59}$/
const SEARCH = /^[\p{L}\p{N} ._-]{1,60}$/u

/** The view and its filters from an address: each value only if the server would accept it (a hand-edited address cannot ask for anything odd). */
export function readView(params: URLSearchParams): { tab: Tab; filters: Filters } {
  const tab = TABS.find((candidate) => candidate === params.get('tab')) ?? 'overview'
  const status = params.get('status') ?? ''
  const statuses: readonly string[] = tab === 'runs' ? RUN_STATUSES : AUTOMATION_STATUSES
  const page = Number(params.get('page') ?? '1')
  const q = (params.get('q') ?? '').trim()
  return {
    tab,
    filters: {
      status: statuses.includes(status) ? status : '',
      type: TYPE.test(params.get('type') ?? '') ? (params.get('type') as string) : '',
      trigger: (TRIGGERS as readonly string[]).includes(params.get('trigger') ?? '') ? (params.get('trigger') as string) : '',
      from: DAY.test(params.get('from') ?? '') ? (params.get('from') as string) : '',
      to: DAY.test(params.get('to') ?? '') ? (params.get('to') as string) : '',
      q: SEARCH.test(q) ? q : '',
      automation: AUTOMATION_REFERENCE.test(params.get('automation') ?? '') ? (params.get('automation') as string) : '',
      page: Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1,
    },
  }
}

export function writeView(tab: Tab, filters: Filters): URLSearchParams {
  const params = new URLSearchParams()
  if (tab !== 'overview') params.set('tab', tab)
  for (const key of ['status', 'type', 'trigger', 'from', 'to', 'q', 'automation'] as const) if (filters[key] !== '') params.set(key, filters[key])
  if (filters.page > 1) params.set('page', String(filters.page))
  return params
}
