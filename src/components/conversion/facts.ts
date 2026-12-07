import { API_BASE } from '../../config/api'
import { packages } from '../../content/packages'
import { addons } from '../../content/services/addons'
import type { StartingPointId } from '../../content/solutions'

/** The rules behind the conversion bands (PROMPT 40), kept apart from the components so they can be tested on their own. */

/** Whether every price the shop shows is "in the quote" (the catalogue may publish a price one day; then the fact is no longer said). */
export const pricesAreQuoteOnly = (): boolean => packages.every((pkg) => pkg.price.kind === 'quote') && addons.every((addon) => addon.price.kind === 'quote')

export type FactId = 'quoteOnly' | 'notOrder' | 'decide' | 'realWork'

/**
 * What is good to know up front: only what the site's own code and data make true at the moment of drawing. "Prices come in a quote" only while
 * no price is published; "You decide on the quote" only when a backend exists (the quotation and its link live there).
 */
export function trustFacts(backend: string | null = API_BASE): FactId[] {
  const facts: FactId[] = []
  if (pricesAreQuoteOnly()) facts.push('quoteOnly')
  facts.push('notOrder')
  if (backend !== null) facts.push('decide')
  facts.push('realWork')
  return facts
}

/** The key of a starting point's words in content/shop/solutions.ts. */
export const POINT_WORDS: Record<StartingPointId, 'webDevelopment' | 'digitalExperiences' | 'businessPlatforms' | 'fullExperience' | 'maintenance'> = {
  'web-development': 'webDevelopment',
  'digital-experiences': 'digitalExperiences',
  'business-platforms': 'businessPlatforms',
  'full-experience': 'fullExperience',
  maintenance: 'maintenance',
}
