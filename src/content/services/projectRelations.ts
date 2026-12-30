import type { ProjectId } from '../projects'
import type { ServiceId } from './ids'

/**
 * Which portfolio projects each service's page names as its work (content/services/detail.ts, `projects`), kept here as ids only so a project page
 * can link back to the matching services without loading every service's texts (PROMPT 40). It is the same relation, not a new one:
 * content/solutions.test.ts fails when it differs from detail.ts.
 */
export const SERVICE_PROJECTS: Readonly<Record<ServiceId, readonly ProjectId[]>> = {
  website: ['bookinghub'],
  webapp: ['spendly', 'logistics', 'bookinghub'],
  ui: ['spendly'],
  integrations: ['spendly', 'logistics'],
}
