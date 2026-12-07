import type { CtaId } from '../../analytics/events'
import type { SolutionStart } from '../../content/solutions'
import { setPlan } from '../../shop/cart'
import { startStep } from '../../shop/flow'
import { cartActions, cartStore } from '../../shop/cartStore'
import { inquiryActions } from '../../shop/inquiryStore'
import { SHOP_PATHS } from '../../shop/paths'

export interface StartAction {
  /** The language-free page the button opens. */
  to: string
  /** Done before the navigation: for the builder, the need (and the package) go into the visitor's cart, as a service page's "Request a quote" does. */
  onActivate?: () => void
}

/**
 * What a starting point's button does (PROMPT 40). Only the site's existing workflows: the request builder, opened at its next open question with the
 * need already chosen, or the FULL EXPERIENCE form. Nothing is sent by pressing it.
 */
export function startAction(start: SolutionStart): StartAction {
  if (start.kind === 'full-experience') return { to: SHOP_PATHS.fullExperienceStart }
  return {
    to: SHOP_PATHS.configure,
    onActivate: () => {
      cartActions.add(start.need)
      // The package is the page's suggestion, not the visitor's choice: it is set without reporting a package selection (which would count as interest in it).
      if (start.plan) cartStore.update((cart) => setPlan(cart, start.need, start.plan))
      inquiryActions.setStep(startStep(cartStore.get(), 'service'))
    },
  }
}

/** The measurement's name for the closing band's main button, by where it leads. */
export const nextCta = (start: SolutionStart): CtaId => (start.kind === 'full-experience' ? 'next-full-experience' : 'next-quote')
