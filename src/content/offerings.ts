/**
 * The areas shown in "What I build", in this order. Remove an entry to hide its block; the
 * words live in the dictionaries under `home.build.items.<id>`. An area is a description of
 * what is offered, not a claim of proven experience in it.
 */

import type { ServiceId } from './services/ids'

export type OfferingId = 'websites' | 'webapps' | 'mobile' | 'integrations'

export interface Offering {
  id: OfferingId
  /** The service whose page the block opens (PROMPT 40); `null` where no service page covers it (there is no mobile app service). */
  service: ServiceId | null
}

export const offerings: readonly Offering[] = [
  { id: 'websites', service: 'website' },
  { id: 'webapps', service: 'webapp' },
  { id: 'mobile', service: null },
  { id: 'integrations', service: 'integrations' },
]
