import type { LabId } from './lab'
import type { PackageId } from './packages'
import type { ProjectId } from './projects'
import type { NeedId, ServiceId } from './services/ids'

/**
 * The starting points of the offer (PROMPT 40): five common situations a visitor arrives with, each leading to ONE page that answers it.
 * Two of them already had their page and keep it (a website: the website service's page; a fully custom product: FULL EXPERIENCE), so no
 * second page competes with it in search results. The other three get a page of their own under /services, built from the shop's real
 * data: the services' deliverables, the packages, the portfolio's projects and the Lab's experiences that show the work, the shared
 * questions and the existing workflows. Their words are in content/shop/solutions.ts (editable under "Website texts"); this file holds
 * only ids, so every reference is checked by the type system and by content/solutions.test.ts.
 */

/** The pages of their own, at `/services/<id>`. The ids must not be a service's, a package's or one of the shop's pages (a test says so). */
export const SOLUTION_IDS = ['digital-experiences', 'business-platforms', 'maintenance'] as const
export type SolutionId = (typeof SOLUTION_IDS)[number]

export const isSolutionId = (value: unknown): value is SolutionId => SOLUTION_IDS.some((id) => id === value)
export const solutionPath = (id: SolutionId): string => `/services/${id}`

/**
 * Where a landing's buttons lead: the request builder with a need (and, when it suits that need, a package) already chosen, exactly as a
 * service page's "Request a quote" does; or the FULL EXPERIENCE form. Both are workflows the site already has; nothing new is sent anywhere.
 */
export type SolutionStart = { kind: 'builder'; need: NeedId; plan: PackageId | null } | { kind: 'full-experience' }

/** Something whose deliverables the page lists, named so the visitor can open its own page. */
export type DeliverableSource = { kind: 'service'; id: ServiceId } | { kind: 'package'; id: PackageId }

export interface SolutionDef {
  id: SolutionId
  /** The main way on, and a second one for a visitor whose case is the other kind (or `null`). Talking first (the consultation, or the contact page) is always offered beside them. */
  primary: SolutionStart
  alternative: SolutionStart | null
  /** Whose deliverables the "What you get" band lists, in this order. */
  deliverables: readonly DeliverableSource[]
  /** The services the page is about (their pages are linked). */
  services: readonly ServiceId[]
  /** The packages that suit it, in the order offered; each must suit one of the page's needs. */
  packages: readonly PackageId[]
  /** Portfolio projects that show this work: only ones a service page already relates to this work (content/services/detail.ts). */
  projects: readonly ProjectId[]
  /** The Lab's experiences that show it (they run on this site). */
  lab: readonly LabId[]
  /** Shared questions (content/services/faq.ts), by id. */
  faq: readonly string[]
  /** Where the page sends a visitor whose case it is not ("Not quite this?"). */
  otherwise: StartingPointId
}

export const solutions: readonly SolutionDef[] = [
  {
    // Interactive, moving, visual work: the Lab on this site is the evidence. Fully custom, so it starts with the FULL EXPERIENCE form;
    // a visitor who already has a design goes to the builder for "Building from your design".
    id: 'digital-experiences',
    primary: { kind: 'full-experience' },
    alternative: { kind: 'builder', need: 'ui', plan: 'grow' },
    deliverables: [{ kind: 'service', id: 'ui' }],
    services: ['ui'],
    packages: ['grow'],
    projects: ['spendly'],
    lab: ['particle-universe', 'liquid-matter', 'type-in-motion'],
    faq: ['custom', 'start', 'cost'],
    otherwise: 'web-development',
  },
  {
    // Software for a business: web applications, internal tools, customer portals, online shops, and the connections between tools.
    // A web application starts in the builder with Build; an online shop or a portal is a custom project, so FULL EXPERIENCE is offered beside it.
    id: 'business-platforms',
    primary: { kind: 'builder', need: 'webapp', plan: 'build' },
    alternative: { kind: 'full-experience' },
    deliverables: [
      { kind: 'service', id: 'webapp' },
      { kind: 'service', id: 'integrations' },
    ],
    services: ['webapp', 'integrations'],
    packages: ['build', 'care'],
    projects: ['bookinghub', 'logistics', 'spendly'],
    lab: [],
    faq: ['custom', 'cost', 'time'],
    otherwise: 'maintenance',
  },
  {
    // An existing website or application: looking after it (Care), or developing it further ("improve", which Grow and Care suit).
    id: 'maintenance',
    primary: { kind: 'builder', need: 'improve', plan: 'care' },
    alternative: null,
    deliverables: [{ kind: 'package', id: 'care' }],
    services: ['website', 'webapp'],
    packages: ['care', 'grow'],
    projects: [],
    lab: [],
    faq: ['existing', 'handover', 'cost'],
    otherwise: 'web-development',
  },
]

export const getSolution = (id: SolutionId): SolutionDef => solutions.find((solution) => solution.id === id) as SolutionDef

/**
 * The five starting points, in the order offered: the page each one leads to. `web-development` and `full-experience` are the pages that
 * already existed.
 */
export const STARTING_POINTS = ['web-development', 'digital-experiences', 'business-platforms', 'full-experience', 'maintenance'] as const
export type StartingPointId = (typeof STARTING_POINTS)[number]

export const startingPointPath = (id: StartingPointId): string =>
  id === 'web-development' ? '/services/website' : id === 'full-experience' ? '/services/full-experience' : solutionPath(id)
