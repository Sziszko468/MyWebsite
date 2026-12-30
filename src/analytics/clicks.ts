import { CONTACT_CHANNELS, CTA_IDS, type ContactChannel, type CtaId } from './events'

/** What a click was on, for the measurement (PROMPT 39): a known call to action, or a kind of contact link. */

/** The marked call to action a click was on, if it is one of the known ones. */
export function ctaOf(target: Pick<Element, 'closest'>): CtaId | null {
  const id = target.closest('[data-cta]')?.getAttribute('data-cta')
  return id && (CTA_IDS as readonly string[]).includes(id) ? (id as CtaId) : null
}

/** The kind of contact link a click was on: a mailto or telephone link, or one marked `data-contact`. The address itself is never read beyond its scheme. */
export function channelOf(target: Pick<Element, 'closest'>): ContactChannel | null {
  const link = target.closest('a[href]')
  if (!link) return null
  const marked = link.getAttribute('data-contact')
  if (marked) return (CONTACT_CHANNELS as readonly string[]).includes(marked) ? (marked as ContactChannel) : 'other'
  const href = link.getAttribute('href') ?? ''
  if (href.startsWith('mailto:')) return 'email'
  if (href.startsWith('tel:')) return 'phone'
  return null
}
