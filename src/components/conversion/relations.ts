import { projects } from '../../content/projects'
import { SERVICE_IDS, type ServiceId } from '../../content/services/ids'
import { SERVICE_PROJECTS } from '../../content/services/projectRelations'

/**
 * The services a portfolio project shows: the ones whose page already names it as its work, so the link back is the same relation read the other way,
 * never a new claim. A project the website's own content does not know (one published later in the administration) has none.
 */
export function servicesOfProject(slug: string): ServiceId[] {
  const project = projects.find((candidate) => candidate.detailPath === `/work/${slug}`)
  if (!project) return []
  return SERVICE_IDS.filter((id) => SERVICE_PROJECTS[id].includes(project.id))
}
