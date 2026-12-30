import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { ProjectServices } from '../components/conversion/ProjectServices'
import { WhatIBuild } from '../components/home/WhatIBuild'
import { experiments } from '../content/lab'
import { getPackage } from '../content/packages'
import { projects } from '../content/projects'
import { faq } from '../content/services/faq'
import { serviceDetails } from '../content/services/detail'
import { processSteps } from '../content/services/process'
import { shopText } from '../content/shop'
import { SOLUTION_IDS, getSolution, startingPointPath, STARTING_POINTS } from '../content/solutions'
import { localize } from '../content/trilingual'
import { LANGUAGES, type Language } from '../i18n/config'
import { I18nContext } from '../i18n/context'
import { dictionaries } from '../i18n/dictionaries'
import { resolvePage } from '../routes/pages'
import { ThemeContext } from '../theme/context'
import { flattenKinetic } from '../test/markup'
import { ServiceDetailPage } from './ServiceDetailPage'
import { ServicesPage } from './ServicesPage'
import { SolutionPage } from './SolutionPage'
import { WorkPage } from './WorkPage'

/**
 * PROMPT 40: the starting points' pages and the links added to the existing ones, rendered as markup with the real providers in every language. Every
 * link must lead to a page the site registers (in that language), every word must be there, and nothing a page does not have may appear.
 */
function render(element: ReactElement, lang: Language, url: string): string {
  return flattenKinetic(
    renderToStaticMarkup(
      createElement(
        ThemeContext.Provider,
        { value: { theme: 'dark', setTheme: () => undefined, toggleTheme: () => undefined, followSystem: () => undefined } },
        createElement(MemoryRouter, { initialEntries: [`/${lang}${url}`] }, createElement(I18nContext.Provider, { value: { lang, t: dictionaries[lang] } }, element)),
      ),
    ),
  )
}

const unescape = (text: string) => text.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
const plain = (html: string) => unescape(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '))
/** Every internal link of the markup, with the call to action it is marked as. */
const links = (html: string) => [...html.matchAll(/<a [^>]*href="(\/[^"#]*)(#[^"]*)?"[^>]*>/g)].map((match) => ({ href: match[1]!, cta: /data-cta="([^"]+)"/.exec(match[0])?.[1] ?? null }))

/** Every internal link leads to a page the site has, in the page's language. */
function expectRealDestinations(html: string, lang: Language, where: string) {
  for (const { href } of links(html)) {
    expect(href.startsWith(`/${lang}/`) || href === `/${lang}`, `${where}: ${href} keeps the language`).toBe(true)
    // A query string (`?plan=launch`) chooses something on the page; the page is the address before it.
    const page = resolvePage(href.split('?')[0]!.slice(lang.length + 1) || '/')
    expect(page, `${where}: ${href} is a page of the site`).toBeDefined()
    expect(page!.languages, `${where}: ${href}`).toContain(lang)
  }
}

describe.each(LANGUAGES)('a starting point’s page in %s', (lang) => {
  const words = localize(shopText.solutions, lang)
  const pageWords = { 'digital-experiences': words.pages.digitalExperiences, 'business-platforms': words.pages.businessPlatforms, maintenance: words.pages.maintenance } as const

  it.each(SOLUTION_IDS)('%s: its title, situations, deliverables from the real data, the process, the work, the packages, the facts, the questions and the ways on', (id) => {
    const def = getSolution(id)
    const html = render(createElement(SolutionPage, { solutionId: id }), lang, `/services/${id}`)
    const text = plain(html)
    const own = pageWords[id]
    expect(html).toContain(`<h1 id="solution-title"`)
    expect(text).toContain(own.title)
    for (const line of own.fit) expect(text).toContain(line)
    expect(text).toContain(own.notFit)
    // What you get: the listed services' and packages' own deliverables.
    for (const source of def.deliverables) {
      const items = source.kind === 'service' ? serviceDetails.find((detail) => detail.id === source.id)!.deliverables : getPackage(source.id).deliverables
      for (const item of items) expect(text, `${id} deliverable`).toContain(item[lang])
    }
    for (const step of processSteps) expect(text).toContain(step.title[lang])
    for (const project of def.projects) expect(text).toContain(projects.find((candidate) => candidate.id === project)!.name)
    for (const lab of def.lab) expect(text).toContain(experiments.find((experiment) => experiment.id === lab)!.name)
    if (def.projects.length === 0 && def.lab.length === 0) expect(html).not.toContain('id="work"')
    for (const pkg of def.packages) expect(html).toContain(`href="/${lang}/services/packages/${pkg}"`)
    for (const question of def.faq) expect(text).toContain(faq.find((item) => item.id === question)!.question[lang])
    expect(text).toContain(words.trust.notOrder.title)
    expect(text).toContain(words.trust.realWork.title)
    // The ways on: the main one in the hero, the closing band and the phone's bar, and the contact page; never a price.
    const marked = links(html)
    expect(marked.filter((link) => link.cta === 'solution-primary').map((link) => link.href)).toEqual(expect.arrayContaining([def.primary.kind === 'full-experience' ? `/${lang}/services/full-experience/start` : `/${lang}/services/configure`]))
    expect(marked.some((link) => link.cta === (def.primary.kind === 'full-experience' ? 'next-full-experience' : 'next-quote'))).toBe(true)
    expect(marked.some((link) => link.cta === 'next-contact' && link.href === `/${lang}/contact`)).toBe(true)
    // No backend has said that booking is open: the consultation is not offered (a link to a page that says "not available" is worse than none).
    expect(marked.some((link) => link.cta === 'next-consultation')).toBe(false)
    if (def.alternative) expect(marked.some((link) => link.cta === 'solution-alternative')).toBe(true)
    expect(text).not.toMatch(/[€$]\s*\d|\d\s*(€|Ft|EUR|HUF)\b/)
    expect(text).not.toMatch(/undefined|\[object|\{[a-z]+\}|NaN/)
    expectRealDestinations(html, lang, id)
  })

  it('business platforms: says that no online shop is in the portfolio yet', () => {
    expect(plain(render(createElement(SolutionPage, { solutionId: 'business-platforms' }), lang, '/services/business-platforms'))).toContain(words.pages.businessPlatforms.shopNote)
  })
})

describe.each(LANGUAGES)('the links added to the existing pages in %s', (lang) => {
  const t = dictionaries[lang]

  it('the services page lists the five starting points, each leading to its one page', () => {
    const html = render(createElement(ServicesPage), lang, '/services')
    const points = links(html).filter((link) => link.cta === 'starting-point').map((link) => link.href)
    expect(points).toEqual(STARTING_POINTS.map((id) => `/${lang}${startingPointPath(id)}`))
    expectRealDestinations(html, lang, 'services')
  })

  it('a service page links the packages it suits to their own pages, and offers to talk first', () => {
    const html = render(createElement(ServiceDetailPage, { serviceId: 'webapp' }), lang, '/services/webapp')
    const packages = links(html).filter((link) => link.cta === 'package-link').map((link) => link.href)
    expect(packages).toEqual(serviceDetails.find((detail) => detail.id === 'webapp')!.packages.map((id) => `/${lang}/services/packages/${id}`))
    expect(links(html).some((link) => link.cta === 'next-contact')).toBe(true)
    expectRealDestinations(html, lang, 'webapp')
  })

  it('a project page names the services it shows (and only those), with links to them', () => {
    const html = render(createElement(ProjectServices, { slug: 'logistics-platform' }), lang, '/work/logistics-platform')
    expect(html).toContain(t.cta.projectShows)
    expect(links(html).map((link) => link.href)).toEqual([`/${lang}/services/webapp`, `/${lang}/services/integrations`])
    expect(render(createElement(ProjectServices, { slug: 'a-project-published-later' }), lang, '/work/a-project-published-later')).toBe('')
  })

  it('the home page’s blocks open their service’s page; the one without a service page is not a link', () => {
    const html = render(createElement(WhatIBuild), lang, '/')
    expect(links(html).filter((link) => link.cta === 'build-service').map((link) => link.href)).toEqual([`/${lang}/services/website`, `/${lang}/services/webapp`, `/${lang}/services/integrations`])
    expect(plain(html)).toContain(t.home.build.items.mobile.title)
  })

  it('the work page ends with the way to the services and to a message', () => {
    const html = render(createElement(WorkPage), lang, '/work')
    const marked = links(html)
    expect(marked.some((link) => link.cta === 'starting-point' && link.href === `/${lang}/services`)).toBe(true)
    expect(marked.some((link) => link.cta === 'next-contact' && link.href === `/${lang}/contact`)).toBe(true)
    expect(plain(html)).toContain(t.cta.similarTitle)
  })
})
