import { privacySignal } from './consent'
import { FIRST_PARTY } from './firstParty'
import { hasProvider, hasProviders } from './tracker'

/** Whether the visitor can be asked about measurement at all: a destination for events exists and the browser has not asked not to be tracked. */
export function measurementIsOffered(): boolean {
  return hasProviders() && !privacySignal()
}

/** Whether the destination is this site's own collector (the notice then describes what it keeps). */
export const measurementIsFirstParty = (): boolean => measurementIsOffered() && hasProvider(FIRST_PARTY)
