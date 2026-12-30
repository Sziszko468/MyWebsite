import { afterEach, describe, expect, it } from 'vitest'
import { FORM_IDS, CTA_IDS } from '../analytics/events'
import { registerProvider, clearProviders } from '../analytics/tracker'
import { consentActions } from '../analytics/consent'
import { pricesAreQuoteOnly, trustFacts } from '../components/conversion/facts'
import { servicesOfProject } from '../components/conversion/relations'
import { startAction, nextCta } from '../components/conversion/start'
import { LANGUAGES } from '../i18n/config'
import { dictionaries } from '../i18n/dictionaries'
import { findPage, PAGES } from '../routes/pages'
import { EMPTY_CART, findLine } from '../shop/cart'
import { cartStore } from '../shop/cartStore'
import { inquiryStore } from '../shop/inquiryStore'
import { PACKAGE_IDS, SERVICE_IDS } from './services/ids'
import { serviceDetails } from './services/detail'
import { SERVICE_PROJECTS } from './services/projectRelations'
import { faq } from './services/faq'
import { experiments, isPlayable } from './lab'
import { getPackage, packages } from './packages'
import { projects } from './projects'
import { shopText } from './shop'
import { shopMeta } from './shop/meta'
import { solutions as words } from './shop/solutions'
import { localize, type Trilingual } from './trilingual'
import { SOLUTION_IDS, STARTING_POINTS, getSolution, solutionPath, solutions, startingPointPath } from './solutions'

/**
 * PROMPT 40: the starting points rest on the shop's real data and on workflows that exist. Every reference is checked here, the words follow the
 * shop's rules (no price, percentage, length of time, guarantee, superlative, testimonial or popularity claim), the project-to-service relation is
 * the services' own one read back, and the buttons do what they say without counting a click as anything more.
 */

const FIGURE = /[€$£]\s*\d|\d\s*(€|eur\b|euro|ft\b|huf\b|forint|usd|\$|£|%)/i
const TIMED = /\d+\s*([-–]\s*\d+\s*)?(days?|weeks?|months?|nap\b|hét\b|hónap|dagen|dag\b|weken|maand)/i
const ABSOLUTE =
  /guarantee|garanci|garantie|unlimited|korlátlan|onbeperkt|most popular|legnépszerűbb|populairst|best[- ]seller|\bsale\b|discount|kedvezmény|korting|\bakció|legjobb|\bbeste\b|100\s?%|certified|tanúsít|gecertificeerd|testimonial|getuigenis|\bvélemény|\breviews\b|klantbeoordeling/i
/** Claims of a result or a speed that nothing on the site measures. */
const RESULT = /\b(more|több|meer)\s+(sales|leads|customers|ügyfél|vevő|klanten|verkoop)|conversion rate|konverzió|conversieratio|\bfaster\b|\bgyorsabb\b|\bsneller\b|\bROI\b|award|díj\b|prijs gewonnen/i

function strings(value: unknown, path: string, out: Array<[string, string]> = []): Array<[string, string]> {
  if (typeof value === 'string') out.push([path, value])
  else if (Array.isArray(value)) value.forEach((item, i) => strings(item, `${path}[${i}]`, out))
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) strings(item, `${path}.${key}`, out)
  return out
}

describe('the starting points (data)', () => {
  it('are five, and the three with a page of their own live under /services without taking a service, package or shop page’s address', () => {
    expect(STARTING_POINTS).toEqual(['web-development', 'digital-experiences', 'business-platforms', 'full-experience', 'maintenance'])
    expect(SOLUTION_IDS.map(solutionPath)).toEqual(['/services/digital-experiences', '/services/business-platforms', '/services/maintenance'])
    for (const id of SOLUTION_IDS) {
      expect([...SERVICE_IDS, ...PACKAGE_IDS, 'configure', 'cart', 'full-experience', 'packages'], id).not.toContain(id)
      const page = findPage(solutionPath(id))
      expect(page, id).toMatchObject({ id: `solution-${id}`, indexable: true, languages: LANGUAGES })
    }
  })

  it('send the two that already had a page to that page, so no second page competes with it', () => {
    expect(startingPointPath('web-development')).toBe('/services/website')
    expect(startingPointPath('full-experience')).toBe('/services/full-experience')
    for (const id of STARTING_POINTS) expect(findPage(startingPointPath(id))?.indexable, id).toBe(true)
    // Exactly one registered page per starting point: none of the three is a second address of an existing one.
    expect(new Set(STARTING_POINTS.map(startingPointPath)).size).toBe(5)
  })

  it('refer only to things that exist: services, packages that suit one of the page’s needs, shared questions, playable Lab experiences', () => {
    for (const solution of solutions) {
      for (const id of solution.services) expect(SERVICE_IDS, `${solution.id} service`).toContain(id)
      const needs = new Set<string>([...solution.services, ...(solution.primary.kind === 'builder' ? [solution.primary.need] : []), ...(solution.alternative?.kind === 'builder' ? [solution.alternative.need] : [])])
      for (const id of solution.packages) expect(getPackage(id).needs.some((need) => needs.has(need)), `${solution.id}: ${id} suits none of its needs`).toBe(true)
      for (const start of [solution.primary, solution.alternative]) {
        if (start?.kind === 'builder' && start.plan) expect(getPackage(start.plan).needs, `${solution.id}: ${start.plan} must suit ${start.need}`).toContain(start.need)
      }
      for (const id of solution.faq) expect(faq.map((item) => item.id), `${solution.id} question`).toContain(id)
      for (const id of solution.lab) expect(isPlayable(experiments.find((experiment) => experiment.id === id)!), `${solution.id} lab ${id}`).toBe(true)
      expect(solution.otherwise, solution.id).not.toBe(solution.id)
    }
  })

  it('show a portfolio project only where a service of the page already names it as its work', () => {
    for (const solution of solutions) {
      const named = new Set(serviceDetails.filter((detail) => solution.services.includes(detail.id)).flatMap((detail) => detail.projects.map((item) => item.project)))
      for (const id of solution.projects) expect(named.has(id), `${solution.id}: ${id}`).toBe(true)
    }
  })

  it('keep the project-to-service table equal to the services’ own relation, read the other way, and link a project page only to those', () => {
    for (const detail of serviceDetails) expect([...SERVICE_PROJECTS[detail.id]].sort(), detail.id).toEqual(detail.projects.map((item) => item.project).sort())
    for (const project of projects.filter((candidate) => candidate.detailPath)) {
      const slug = project.detailPath!.split('/').pop()!
      expect(servicesOfProject(slug), slug).toEqual(serviceDetails.filter((detail) => detail.projects.some((item) => item.project === project.id)).map((detail) => detail.id))
    }
    expect(servicesOfProject('a-project-published-later')).toEqual([])
  })
})

describe('the starting points (words)', () => {
  const texts = (lang: (typeof LANGUAGES)[number]) => [
    ...strings(localize(words, lang), 'solutions'),
    ...['digitalExperiences', 'businessPlatforms', 'maintenance'].flatMap((key) => strings(localize(shopMeta[key as keyof typeof shopMeta], lang), `meta.${key}`)),
    ...strings({ cta: dictionaries[lang].cta, build: dictionaries[lang].home.build.open }, 'dict'),
  ]

  it.each(LANGUAGES)('quote no price or percentage, promise no length of time, no guarantee, superlative, testimonial, result or speed in %s', (lang) => {
    for (const [where, text] of texts(lang)) {
      expect(text, `${lang} ${where}`).not.toMatch(FIGURE)
      expect(text, `${lang} ${where}`).not.toMatch(TIMED)
      expect(text, `${lang} ${where}`).not.toMatch(ABSOLUTE)
      expect(text, `${lang} ${where}`).not.toMatch(RESULT)
    }
  })

  it('have every text in every language, with the same placeholders', () => {
    const tokens = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
    const byLang = LANGUAGES.map(texts)
    byLang[0]!.forEach(([where, text], index) => {
      for (const list of byLang) {
        expect(list[index]![1].trim(), `${where}`).not.toBe('')
        expect(tokens(list[index]![1]), where).toEqual(tokens(text))
      }
    })
  })

  it('say plainly that no online shop is in the portfolio, and that a shop starts with FULL EXPERIENCE', () => {
    expect(words.pages.businessPlatforms.shopNote.en).toMatch(/No online shop is in the portfolio yet/)
    expect(getSolution('business-platforms').alternative).toEqual({ kind: 'full-experience' })
    expect(getSolution('business-platforms').projects).not.toContain('hollandia')
  })

  it('are part of the shop’s words, so the administration can edit them under “Website texts”', () => {
    expect(shopText.solutions).toBe(words)
  })
})

describe('what the buttons do', () => {
  afterEach(() => {
    cartStore.update(() => EMPTY_CART)
    clearProviders()
    consentActions.reset()
  })

  it('open an existing workflow: the request builder with the need (and the suggested package) in the cart, or the FULL EXPERIENCE form', () => {
    cartStore.update(() => EMPTY_CART)
    const business = startAction(getSolution('business-platforms').primary)
    expect(business.to).toBe('/services/configure')
    business.onActivate!()
    expect(findLine(cartStore.get(), 'webapp')).toMatchObject({ need: 'webapp', plan: 'build' })
    expect(inquiryStore.get().step).toBe('extras')
    const care = startAction(getSolution('maintenance').primary)
    care.onActivate!()
    expect(findLine(cartStore.get(), 'improve')).toMatchObject({ plan: 'care' })
    const custom = startAction(getSolution('digital-experiences').primary)
    expect(custom).toEqual({ to: '/services/full-experience/start' })
    for (const solution of solutions) for (const start of [solution.primary, solution.alternative]) if (start) expect(findPage(startAction(start).to), solution.id).toBeDefined()
    expect(nextCta({ kind: 'full-experience' })).toBe('next-full-experience')
    expect(nextCta({ kind: 'builder', need: 'webapp', plan: null })).toBe('next-quote')
  })

  it('do not report the suggested package as the visitor’s own choice (it would count as interest in it)', () => {
    const sent: string[] = []
    registerProvider({ id: 'test', send: (event) => sent.push(event.name) })
    consentActions.grant()
    startAction(getSolution('business-platforms').primary).onActivate!()
    expect(sent).not.toContain('package_selected')
    expect(findLine(cartStore.get(), 'webapp')?.plan).toBe('build')
  })

  it('are reported only by names the measurement knows, and a form start only for a form it knows', () => {
    for (const id of ['solution-primary', 'solution-alternative', 'next-quote', 'next-full-experience', 'next-consultation', 'next-contact', 'starting-point', 'package-link', 'project-service', 'lab-experiences', 'build-service'] as const) expect(CTA_IDS).toContain(id)
    expect(FORM_IDS).toEqual(['quote', 'full-experience', 'contact', 'booking'])
  })
})

describe('what is good to know up front', () => {
  it('is said only while the site makes it true: no price list while every price is in the quote, and the quote link only with a backend', () => {
    expect(pricesAreQuoteOnly()).toBe(packages.every((pkg) => pkg.price.kind === 'quote'))
    expect(trustFacts('https://api.example.test')).toEqual(['quoteOnly', 'notOrder', 'decide', 'realWork'])
    expect(trustFacts(null)).toEqual(['quoteOnly', 'notOrder', 'realWork'])
    const launch = packages.find((pkg) => pkg.id === 'launch') as { price: unknown }
    const before = launch.price
    try {
      launch.price = { kind: 'from', amount: 100, currency: 'EUR' }
      expect(trustFacts(null)).toEqual(['notOrder', 'realWork'])
    } finally {
      launch.price = before
    }
  })

  it('names only a page that exists, in every language', () => {
    for (const lang of LANGUAGES) for (const id of STARTING_POINTS) expect(PAGES.some((page) => page.path === startingPointPath(id) && page.languages.includes(lang)), `${lang} ${id}`).toBe(true)
    const trust = localize(words.trust, 'en') as Record<string, { title: string; text: string }>
    expect(Object.keys(trust)).toEqual(['quoteOnly', 'notOrder', 'decide', 'realWork'])
    expect((words.trust.realWork.text as Trilingual).en).toMatch(/invented sample data/)
  })
})

