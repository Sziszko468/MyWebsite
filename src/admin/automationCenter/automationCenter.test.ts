import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { allowances } from '../../i18n/quality/allowances'
import { checkEntries } from '../../i18n/quality/rules'
import { canOpen } from '../analytics/model'
import { SECTION_NAMES } from '../api/analytics'
import { AUTOMATION_STATUSES, RUN_STATUSES, TRIGGERS, type AutomationSummary, type OutcomeItem, type RunSummary } from '../api/automationCenter'
import { ApiError } from '../api/client'
import { NAVIGATION } from '../components/navigation'
import { AdminTextProvider } from '../i18n'
import { analyticsEn, analyticsText } from '../i18n/analytics'
import { AUTOMATION_LANGUAGES, type AutomationLanguage } from '../i18n/automation'
import { centerEn, centerHu, centerNl, centerText, type CenterText } from '../i18n/automationCenter'
import { en } from '../i18n/en'
import { hu } from '../i18n/hu'
import { AUTOMATION_REFERENCE, DEFAULT_FILTERS, durationWords, errorWords, fieldErrors, readView, safePath, scheduleWords, valueWords, writeView } from './model'
import { AutomationLine, RiskLabel, RunLine, RunPill, StatePill } from './Parts'
import { CenterTextProvider } from './text'

/**
 * PROMPT 41: the Automation Center's screens. Every code the server can send (a type, a state, a run state, a reason, an outcome, a finding, an event, a refusal) has its words in
 * Hungarian, English and Dutch; the three dictionaries have the same shape and pass the platform's language rules; numbers and durations follow the language; the address can only ask
 * for what the server accepts; a stored path becomes a link only inside the administration; and the new section of the business analytics is worded and opened by the same rule.
 */

const ROOT = process.cwd()
const SERVER = join(ROOT, 'server', 'src', 'modules')
const source = (...parts: string[]) => readFileSync(join(SERVER, ...parts), 'utf8')
const LANGUAGES = AUTOMATION_LANGUAGES
const DICTIONARIES: Record<AutomationLanguage, CenterText> = { en: centerEn, hu: centerHu, nl: centerNl }
const plain = (text: string) => text.replace(/[  ]/g, ' ')

/** The members of `export const NAME = [...] as const` in a server file. */
function listOf(text: string, name: string): string[] {
  const match = new RegExp(`export const ${name}\\s*(?::[^=]+)?=\\s*\\[([\\s\\S]*?)\\]\\s*as const`).exec(text)
  if (!match) throw new Error(`${name} not found`)
  return [...match[1]!.matchAll(/'([^']+)'/g)].map((item) => item[1]!)
}
const all = (text: string, pattern: RegExp): string[] => [...new Set([...text.matchAll(pattern)].map((match) => match[1]!))]
const keysOf = (node: unknown): string[] => Object.keys(node as Record<string, unknown>)

const flatten = (node: unknown, prefix = ''): Array<[string, string]> =>
  typeof node === 'string' ? [[prefix, node]] : typeof node === 'object' && node !== null ? Object.entries(node).flatMap(([key, value]) => flatten(value, prefix ? `${prefix}.${key}` : key)) : []

function render(node: ReactElement, language: AutomationLanguage): string {
  // The screen's language is the one remembered in the browser (shared with the PROMPT 33 screen); the test remembers it the same way.
  vi.stubGlobal('window', { localStorage: { getItem: () => language, setItem: () => undefined } })
  return plain(renderToStaticMarkup(h(MemoryRouter, null, h(AdminTextProvider, { language: language === 'hu' ? 'hu' : 'en', children: h(CenterTextProvider, null, node) }))))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

// ---- what the server can send ---------------------------------------------------------------------------------------------------------

const registry = source('automation', 'registry.ts')
const store = source('automation', 'store.ts')
const engine = source('automation', 'engine.ts')
const lifecycle = source('automation', 'lifecycle.ts')
const checks = source('automation', 'checks.ts')
const redact = source('automation', 'redact.ts')
const routes = source('automation', 'routes.ts')
const insights = source('analytics', 'insights.ts')
const analyticsSection = source('analytics', 'automation.ts')

const TYPE_IDS = all(registry.slice(registry.indexOf('export const TYPES'), registry.indexOf('export const TYPE_IDS')), /\bid: '([a-z_]+)'/g)
const TYPE_PERMISSIONS = all(registry.slice(registry.indexOf('export const TYPES'), registry.indexOf('export const TYPE_IDS')), /permission: '([a-z]+:[a-z]+)'/g)
const EVENT_KINDS =[...all(lifecycle, /kind: '([a-z_]+)'/g), ...all(lifecycle, /kind = '([a-z_]+)'/g)]
const ITEM_KINDS = [
  ...all(checks, /kind: '([a-z_]+)'/g),
  ...all(checks, /'(conversion_(?:rose|fell))'/g),
  ...all(insights, /^ {2}([a-z_]+): \{ minimum/gm),
  // The business alerts of the analytics (PROMPT 32) become findings under their own reason codes.
  ...keysOf(analyticsEn.alerts.reasons),
]
const OUTCOMES = all(/export type Outcome = ([^\n]+)/.exec(redact)![1]!, /'([a-z_]+)'/g)
const RUN_REASONS = [
  ...all(engine, /skip\(app, row, request, '([a-z_]+)'/g),
  ...all(engine, /refused: '([a-z_]+)'/g),
  ...all(engine, /'(time_limit|internal_error)'/g),
  ...all(engine, /reason = '([a-z_]+)'/g),
  ...all(checks, /(?:unavailable|insufficient)\('([a-z_]+)'/g),
  ...all(/\[('collection_off'[^\]]*)\]/.exec(checks)![1]!, /'([a-z_]+)'/g),
]
const REFUSALS = [...all(lifecycle, /changed\('([a-z_]+)'/g), ...all(engine, /reason: '([a-z_]+)'/g), ...all(routes, /reason: '([a-z_]+)'/g)]
const FIELD_CODES = [
  ...new Set(['registry.ts', 'lifecycle.ts', 'routes.ts'].flatMap((file) => [...all(source('automation', file), /validationFailed\(\{ \w+: '([a-z_]+)'/g), ...all(source('automation', file), /errors(?:\.\w+|\[[^\]]+\]) = '([a-z_]+)'/g)])),
]
const PAUSE_REASONS = all(/pause_reason: ([^\n]+)/.exec(store)![1]!, /'([a-z_]+)'/g)

describe('PROMPT 41: what the server can send, read from its source', () => {
  it('finds every list it reads (so a renamed list fails here instead of passing with nothing to check)', () => {
    expect(TYPE_IDS).toHaveLength(14)
    expect(TYPE_PERMISSIONS.sort()).toEqual(['clients:read', 'requests:read', 'requests:write', 'system:read'])
    expect(listOf(registry, 'UNSUPPORTED').length).toBeGreaterThanOrEqual(10)
    expect(EVENT_KINDS).toEqual(expect.arrayContaining(['created', 'edited', 'approval_invalidated', 'approved', 'paused', 'resumed', 'disabled', 'cancelled', 'auto_paused']))
    expect(ITEM_KINDS).toEqual(expect.arrayContaining(['would_propose_triage', 'proposal_created', 'conversion_rose', 'services_few_quote_starts', 'request_new_for_two_days']))
    expect(OUTCOMES).toEqual(['findings', 'nothing_found', 'insufficient_data', 'unavailable', 'proposals_created', 'would_propose'])
    expect(RUN_REASONS).toEqual(expect.arrayContaining(['nested_run', 'owner_missing', 'permission_lost', 'time_limit', 'internal_error', 'interrupted', 'ai_automation_off', 'sample_too_small', 'collection_off']))
    expect(REFUSALS).toEqual(expect.arrayContaining(['version_changed', 'configuration_changed', 'already_running', 'already_evaluating', 'not_active']))
    expect(FIELD_CODES).toEqual(expect.arrayContaining(['invalid', 'unknown', 'required']))
    expect(PAUSE_REASONS).toEqual(['by_admin', 'repeated_failures'])
  })

  it('keeps the screen\'s lists equal to the server\'s', () => {
    expect([...AUTOMATION_STATUSES]).toEqual(listOf(store, 'STATUSES'))
    expect([...RUN_STATUSES]).toEqual(listOf(store, 'RUN_STATUSES'))
    expect([...TRIGGERS]).toEqual(all(/trigger: ([^\n]+)/.exec(engine)![1]!, /'([a-z_]+)'/g))
  })
})

describe('PROMPT 41: every code has its words in Hungarian, English and Dutch', () => {
  for (const language of LANGUAGES) {
    const t = DICTIONARIES[language]
    const has = (group: unknown, codes: string[], what: string) => {
      const map = group as Record<string, unknown>
      expect(codes.filter((code) => typeof map[code] === 'undefined' || map[code] === ''), `${language} ${what}`).toEqual([])
    }

    it(`${language}: types, their risk class, categories, the unsupported list`, () => {
      for (const id of TYPE_IDS) {
        const entry = (t.types as Record<string, { name: string; summary: string }>)[id]
        expect(entry?.name, `${language} ${id}`).toBeTruthy()
        expect(entry?.summary, `${language} ${id}`).toMatch(/[.!]$/)
      }
      // The permission a type needs is shown in words, never as its code.
      has(t.permissions, TYPE_PERMISSIONS, 'permissions')
      has(t.unsupported, listOf(registry, 'UNSUPPORTED'), 'unsupported')
      has(t.categories, listOf(registry, 'CATEGORIES'), 'categories')
      for (const executionClass of listOf(registry, 'EXECUTION_CLASSES')) {
        const entry = (t.classes as Record<string, { name: string; risk: string }>)[executionClass]
        expect(entry?.name && entry.risk, `${language} ${executionClass}`).toBeTruthy()
      }
    })

    it(`${language}: states, run states, triggers, pause reasons`, () => {
      has(t.status, listOf(store, 'STATUSES'), 'status')
      has(t.runStatus, listOf(store, 'RUN_STATUSES'), 'runStatus')
      has(t.trigger, [...TRIGGERS], 'trigger')
      has(t.pauseReason, PAUSE_REASONS, 'pauseReason')
    })

    it(`${language}: reasons, outcomes, findings, history events`, () => {
      has(t.reasons, RUN_REASONS, 'reasons')
      has(t.outcomes, OUTCOMES, 'outcomes')
      has(t.items, ITEM_KINDS, 'items')
      has(t.events, EVENT_KINDS, 'events')
    })

    it(`${language}: every refusal and every field error`, () => {
      has(t.errors, REFUSALS, 'errors')
      has(t.errors.fields, FIELD_CODES, 'fields')
    })
  }
})

describe('PROMPT 41: the three dictionaries', () => {
  const english = new Map(flatten(centerEn))
  const hungarian = new Map(flatten(centerHu))
  const dutch = new Map(flatten(centerNl))

  it('have exactly the same keys, no empty text, and the same placeholders in every language', () => {
    expect([...hungarian.keys()].sort()).toEqual([...english.keys()].sort())
    expect([...dutch.keys()].sort()).toEqual([...english.keys()].sort())
    const holes = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
    for (const [key, text] of english) {
      expect(text, key).not.toBe('')
      expect(holes(hungarian.get(key)!), `hu ${key}`).toEqual(holes(text))
      expect(holes(dutch.get(key)!), `nl ${key}`).toEqual(holes(text))
    }
    expect(english.size).toBeGreaterThan(300)
  })

  it('pass the platform\'s own language rules (placeholders, numbers, whitespace, quotation marks, brackets, register, untranslated text)', () => {
    const entries = [...english.keys()].map((id) => ({ id: `admin/i18n/automationCenter.ts#${id}`, source: 'admin/i18n/automationCenter.ts', area: 'automation-center', texts: { hu: hungarian.get(id), en: english.get(id), nl: dutch.get(id) } }))
    const findings = checkEntries(entries, allowances).filter((finding) => finding.rule !== 'glossary')
    expect(findings.map((finding) => `[${finding.rule}] ${finding.id} ${finding.lang ?? ''}: ${finding.message}`)).toEqual([])
  })

  it('give seven weekdays in both forms, Monday first', () => {
    for (const language of LANGUAGES) {
      expect(DICTIONARIES[language].weekdays, language).toHaveLength(7)
      expect(DICTIONARIES[language].weekdayNames, language).toHaveLength(7)
    }
    expect(centerHu.weekdays[0]).toBe('hétfőn')
    expect(centerHu.weekdayNames[0]).toBe('hétfő')
  })
})

describe('PROMPT 41: what the screen computes', () => {
  it('words a schedule in each language, and says when there is none', () => {
    for (const language of LANGUAGES) {
      const t = centerText(language)
      expect(scheduleWords(t, { kind: 'none', time: null, weekday: null })).toBe(t.schedule.none)
      const daily = scheduleWords(t, { kind: 'daily', time: '07:30', weekday: null })
      expect(daily, language).toContain('07:30')
      expect(daily).not.toMatch(/[{}]/)
      const weekly = scheduleWords(t, { kind: 'weekly', time: '18:05', weekday: 3 })
      expect(weekly, language).toContain(t.weekdays[2])
      expect(weekly).toContain('18:05')
    }
  })

  it('writes a duration in the number format of the language', () => {
    expect(durationWords(centerEn, null, 'en')).toBe('—')
    expect(durationWords(centerEn, 850, 'en')).toContain('850')
    expect(durationWords(centerEn, 1540, 'en')).toContain('1.5')
    expect(durationWords(centerHu, 1540, 'hu')).toContain('1,5')
    expect(durationWords(centerNl, 1540, 'nl')).toContain('1,5')
    expect(durationWords(centerHu, 1000, 'hu')).toContain('1,0')
  })

  it('shows a share as a share and a count as a count', () => {
    const item = (kind: string, value: number | null): OutcomeItem => ({ kind, reference: null, date: null, value, severity: null, path: null }) as OutcomeItem
    expect(valueWords(centerEn, 'en', item('conversion_rose', 12.5))).toContain('+12.5')
    expect(valueWords(centerHu, 'hu', item('conversion_fell', -3.25))).toMatch(/[-−]3,3/)
    expect(valueWords(centerEn, 'en', item('task_overdue', null))).toBe('—')
  })

  it('reads from the address only what the server accepts, and writes back only what is set', () => {
    const odd = readView(new URLSearchParams('tab=runs&status=active&type=DROP%20TABLE&trigger=cron&from=2026-13&to=2026-11-30&q=%3Cscript%3E&automation=AUT-1&page=0'))
    expect(odd.tab).toBe('runs')
    // "active" is a state of an automation, not of a run.
    expect(odd.filters).toEqual({ ...DEFAULT_FILTERS, to: '2026-11-30' })
    const good = readView(new URLSearchParams('tab=automations&status=paused&type=overdue_tasks&q=weekly report&automation=AUT-ABCD1234&page=3'))
    expect(good).toEqual({ tab: 'automations', filters: { ...DEFAULT_FILTERS, status: 'paused', type: 'overdue_tasks', q: 'weekly report', automation: 'AUT-ABCD1234', page: 3 } })
    expect(writeView(good.tab, good.filters).toString()).toBe('tab=automations&status=paused&type=overdue_tasks&q=weekly+report&automation=AUT-ABCD1234&page=3')
    expect(writeView('overview', DEFAULT_FILTERS).toString()).toBe('')
    expect(readView(new URLSearchParams('tab=elsewhere')).tab).toBe('overview')
    expect(AUTOMATION_REFERENCE.test('AUT-ABCD1234')).toBe(true)
  })

  it('makes a link only of a path inside the administration', () => {
    expect(safePath('/quotes/abc-123')).toBe('/quotes/abc-123')
    expect(safePath('/automation-center?tab=approvals')).toBe('/automation-center?tab=approvals')
    for (const path of ['https://example.com/', '//example.com', '/quotes/../../x', 'javascript:alert(1)', '/a?next=https://x', null]) expect(safePath(path), String(path)).toBeNull()
  })

  it('words a refusal by its reason, never by the server\'s technical message', () => {
    const refusal = new ApiError(409, 'conflict', 'technical words', {}, null, { reason: 'configuration_changed' })
    for (const language of LANGUAGES) {
      const t = centerText(language)
      expect(errorWords(t, refusal)).toBe(t.errors.configuration_changed)
      expect(errorWords(t, new ApiError(403, 'forbidden', 'technical words'))).toBe(t.errors.forbidden)
      expect(errorWords(t, new Error('boom'))).toBe(t.errors.generic)
    }
    const invalid = new ApiError(422, 'validation_failed', 'technical words', { 'params.days': 'invalid', 'schedule.time': 'odd_code' })
    expect(fieldErrors(centerHu, invalid)).toEqual({ 'params.days': centerHu.errors.fields.invalid, 'schedule.time': centerHu.errors.fields.invalid })
  })
})

describe('PROMPT 41: the shared parts, as an administrator meets them', () => {
  const automation: AutomationSummary = {
    reference: 'AUT-ABCD1234',
    type: 'overdue_tasks',
    label: '<b>Weekly</b> check',
    status: 'paused',
    pauseReason: 'repeated_failures',
    consecutiveFailures: 3,
    schedule: { kind: 'weekly', time: '08:00', weekday: 1 },
    nextDue: null,
    updatedAt: '2026-11-03T10:00:00.000Z',
  } as unknown as AutomationSummary
  const run: RunSummary = {
    reference: 'RUN-ABCD1234',
    type: 'stale_request_triage',
    status: 'skipped',
    reason: 'ai_automation_off',
    simulated: true,
    durationMs: 1540,
    startedAt: '2026-11-03T10:00:00.000Z',
    automation: { reference: 'AUT-ABCD1234', label: null },
  } as unknown as RunSummary

  for (const language of LANGUAGES) {
    const t = centerText(language)
    it(`${language}: states, risk, a paused automation and a skipped preview run speak the language`, () => {
      for (const status of AUTOMATION_STATUSES) expect(render(h(StatePill, { status }), language)).toContain(t.status[status])
      for (const status of RUN_STATUSES) expect(render(h(RunPill, { status, simulated: false }), language)).toContain(t.runStatus[status])
      const risk = render(h(RiskLabel, { executionClass: 'proposal' }), language)
      expect(risk).toContain('data-class="proposal"')
      expect(risk).toContain(t.classes.proposal.name)
      const line = render(h('ul', null, h(AutomationLine, { item: automation, show: 'failures' })), language)
      expect(line).toContain(t.status.paused)
      expect(line).toContain(t.weekdays[0])
      // A name an administrator typed is text, never markup.
      expect(line).toContain('&lt;b&gt;Weekly&lt;/b&gt; check')
      expect(line).not.toContain('<b>')
      const runLine = render(h('ul', null, h(RunLine, { run })), language)
      expect(runLine).toContain(t.reasons.ai_automation_off)
      expect(runLine).toContain(t.previewTag)
      expect(runLine).toContain(t.types.stale_request_triage.name)
      expect(runLine).toContain('href="/automation-center/runs/RUN-ABCD1234"')
    })
  }
})

describe('PROMPT 41: the screens hold no words of their own', () => {
  const files = [
    join(ROOT, 'src', 'admin', 'automationCenter', 'Parts.tsx'),
    ...readdirSync(join(ROOT, 'src', 'admin', 'pages'))
      .filter((name) => /^Automation(Center|Edit|Run)\w*Page\.tsx$/.test(name))
      .map((name) => join(ROOT, 'src', 'admin', 'pages', name)),
  ]

  it('finds the four pages', () => {
    expect(files).toHaveLength(5)
  })

  it('has no text between tags: everything shown is the dictionary\'s or the server\'s', () => {
    for (const file of files) {
      const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      expect(text.match(/>[ \t]*[A-Za-zÀ-ž][^<>{}\n]*</g) ?? [], file).toEqual([])
    }
  })
})

describe('PROMPT 41: the place in the administration', () => {
  it('has a navigation item with a route, named in both interface languages', () => {
    const item = NAVIGATION.find((entry) => entry.id === 'automationCenter')
    expect(item?.path).toBe('/automation-center')
    const app = readFileSync(join(ROOT, 'src', 'admin', 'AdminApp.tsx'), 'utf8')
    for (const path of ['automation-center', 'automation-center/new', 'automation-center/runs/:reference', 'automation-center/:reference', 'automation-center/:reference/edit']) expect(app).toContain(`path="${path}"`)
    expect(en.nav.automationCenter).toBe('Automation Center')
    expect(hu.nav.automationCenter).toBe('Automatizálási központ')
  })
})

describe('PROMPT 41: the automation section of the business analytics', () => {
  const metrics = listOf(analyticsSection.replace('const METRICS = [', 'export const METRICS = [').replace(/(export const METRICS = \[[^\]]*\])/, '$1 as const'), 'METRICS')

  it('opens for whoever may read the Automation Center, and only for them', () => {
    expect(SECTION_NAMES).toContain('automation')
    const can = (...permissions: string[]) => (permission: string) => permissions.includes(permission)
    expect(canOpen('automation', can('system:read') as never)).toBe(true)
    expect(canOpen('automation', can('requests:read', 'clients:read') as never)).toBe(false)
  })

  it('words every figure, series, distribution, table, column, type, reason and limitation in the three languages', () => {
    expect(metrics).toHaveLength(8)
    const reasons = all(analyticsSection, /'(no_automations_yet|before_first_automation|no_runs)'/g)
    const limitations = [...reasons.filter((code) => code !== 'no_runs'), ...all(analyticsSection, /limitations\.push\(([^)]*)\)/g).flatMap((list) => all(list, /'([a-z_]+)'/g))]
    const columns = all(/columns: \[([^\]]+)\]/.exec(analyticsSection)![1]!, /'([A-Za-z]+)'/g)
    for (const language of LANGUAGES) {
      const t = analyticsText(language)
      for (const id of metrics) expect((t.metrics as Record<string, { label: string; help: string }>)[id]?.help, `${language} ${id}`).toBeTruthy()
      expect((t.series as Record<string, unknown>).automationRunsSeries, language).toBeTruthy()
      expect((t.distributions as Record<string, unknown>).automationRunsByType, language).toBeTruthy()
      expect((t.tables as Record<string, unknown>).automationTypeActivity, language).toBeTruthy()
      expect((t.sections as Record<string, unknown>).automation, language).toBeTruthy()
      for (const column of columns) expect((t.columns as Record<string, string>)[column], `${language} ${column}`).toBeTruthy()
      for (const id of TYPE_IDS) expect((t.keys as Record<string, string>)[id], `${language} ${id}`).toBe(centerText(language).types[id as keyof CenterText['types']].name)
      for (const code of reasons) expect((t.reasons as Record<string, string>)[code], `${language} ${code}`).toBeTruthy()
      for (const code of limitations) expect((t.limitations as Record<string, string>)[code], `${language} ${code}`).toBeTruthy()
    }
    expect(reasons).toHaveLength(3)
    expect(limitations.length).toBeGreaterThanOrEqual(6)
  })
})
