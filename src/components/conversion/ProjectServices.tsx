import { serviceAreas } from '../../content/services/areas'
import { useI18n } from '../../i18n/useI18n'
import { servicePath } from '../../shop/paths'
import { Container } from '../Container/Container'
import { LocalizedLink } from '../LocalizedLink/LocalizedLink'
import styles from './Conversion.module.scss'
import { servicesOfProject } from './relations'

/**
 * A project page's strip (PROMPT 40): "This project shows work like: [services]", each a link to the service's page. The relation is the services'
 * own (content/services/detail.ts names the projects that show their work), read the other way; a project none of them names has no strip. It sits
 * under the project's first screen, so the way from a case study to the matching offer is not at the end of a long page. Its words are the main
 * dictionary's, so a project page does not load the shop's texts.
 */
export function ProjectServices({ slug }: { slug: string }) {
  const { lang, t } = useI18n()
  const ids = servicesOfProject(slug)
  if (ids.length === 0) return null
  return (
    <aside className={styles.strip} aria-label={t.cta.projectShows}>
      <Container size="wide" className={styles.stripInner}>
        <p className={styles.stripLabel}>{t.cta.projectShows}</p>
        <ul className={styles.stripList}>
          {ids.map((id) => (
            <li key={id}>
              <LocalizedLink to={servicePath(id)} className={styles.inlineLink} data-cta="project-service">
                {serviceAreas.find((area) => area.id === id)?.name[lang]}
              </LocalizedLink>
            </li>
          ))}
        </ul>
      </Container>
    </aside>
  )
}
