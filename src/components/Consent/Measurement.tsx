import { useEffect, useSyncExternalStore } from 'react'
import { channelOf, ctaOf } from '../../analytics/clicks'
import { consentStore } from '../../analytics/consent'
import { measurementIsOffered } from '../../analytics/offer'
import { track } from '../../analytics/tracker'

/** Clicks inside a preview or a demonstration are the visitor playing with it, not using the site. */
const PRACTICE = '[data-playground-stage], [data-demo-stage]'

/**
 * The page frame's part of the measurement (PROMPT 39): each page that is shown, and the marked calls to action and contact links that are used. One delegated
 * listener, added only when measurement is offered; everything goes through `track`, which sends nothing without consent. Renders nothing.
 */
export function Measurement({ page }: { page: string }) {
  const consent = useSyncExternalStore(consentStore.subscribe, consentStore.get, () => 'unknown' as const)

  // Also when the visitor agrees on a page: that page is the one on screen.
  useEffect(() => {
    if (consent === 'granted') track('page_viewed', {})
  }, [page, consent])

  useEffect(() => {
    if (!measurementIsOffered()) return
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (!target || target.closest(PRACTICE)) return
      const cta = ctaOf(target)
      if (cta) track('cta_clicked', { cta })
      const channel = channelOf(target)
      if (channel) track('contact_link_clicked', { channel })
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [])

  return null
}
