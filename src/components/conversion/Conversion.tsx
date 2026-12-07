import { useBookingOpen } from '../../booking/hooks'
import { getPackage, type PackageId } from '../../content/packages'
import { serviceAreas } from '../../content/services/areas'
import type { ServiceId } from '../../content/services/ids'
import { STARTING_POINTS, startingPointPath, type StartingPointId } from '../../content/solutions'
import { useI18n } from '../../i18n/useI18n'
import { packagePath } from '../../shop/packagePaths'
import { servicePath } from '../../shop/paths'
import { useShopText } from '../../shop/useShopText'
import { cx } from '../../utils/cx'
import { pad } from '../../utils/format'
import { LocalizedLink } from '../LocalizedLink/LocalizedLink'
import styles from './Conversion.module.scss'
import { POINT_WORDS, trustFacts } from './facts'

/**
 * The parts the conversion bands share (PROMPT 40). Each leads only to a page or a workflow the site has, says nothing the site's data
 * does not support, and is drawn with the page (no late arrival, no pop-up, no timer).
 */

/** "Rather talk first?": the consultation while booking is open (the backend says so), and the contact page always. */
export function TalkFirst({ className }: { className?: string }) {
  const open = useBookingOpen()
  const { solutions: s } = useShopText()
  return (
    <p className={cx(styles.talk, className)}>
      <span className={styles.talkLead}>{s.next.talkLead}</span>
      <LocalizedLink to="/contact" className={styles.inlineLink} data-cta="next-contact">
        {s.next.contact}
      </LocalizedLink>
      {/* Last: the backend says whether booking is open after the page is drawn, and a link that arrives at the end moves nothing. */}
      {open && (
        <LocalizedLink to="/consultation" className={styles.inlineLink} data-cta="next-consultation">
          {s.next.consultation}
        </LocalizedLink>
      )}
    </p>
  )
}

/** The packages that suit a service or a starting point, each a card that opens the package's page. */
export function PackageLinks({ ids }: { ids: readonly PackageId[] }) {
  const { lang } = useI18n()
  const { solutions: s } = useShopText()
  return (
    <ul className={styles.cards}>
      {ids.map((id) => {
        const pkg = getPackage(id)
        return (
          <li key={id}>
            <article className={styles.card}>
              <h3 className={styles.cardTitle}>
                <LocalizedLink to={packagePath(id)} className={styles.cardLink} data-cta="package-link">
                  {pkg.name}
                </LocalizedLink>
              </h3>
              <p className={styles.cardText}>{pkg.tagline[lang]}</p>
              <p className={styles.cardCue} aria-hidden="true">
                {s.labels.openPackage} →
              </p>
            </article>
          </li>
        )
      })}
    </ul>
  )
}

/** Services as cards that open their pages (a starting point's related services). */
export function ServiceLinks({ ids }: { ids: readonly ServiceId[] }) {
  const { lang } = useI18n()
  const { solutions: s } = useShopText()
  return (
    <ul className={styles.cards}>
      {ids.map((id) => {
        const area = serviceAreas.find((candidate) => candidate.id === id)
        if (!area) return null
        return (
          <li key={id}>
            <article className={styles.card}>
              <h3 className={styles.cardTitle}>
                <LocalizedLink to={servicePath(id)} className={styles.cardLink} data-cta="starting-point">
                  {area.name[lang]}
                </LocalizedLink>
              </h3>
              <p className={styles.cardText}>{area.summary[lang]}</p>
              <p className={styles.cardCue} aria-hidden="true">
                {s.labels.openService} →
              </p>
            </article>
          </li>
        )
      })}
    </ul>
  )
}

export function TrustFacts() {
  const { solutions: s } = useShopText()
  return (
    <ul className={styles.facts}>
      {trustFacts().map((id) => (
        <li key={id} className={styles.fact}>
          <p className={styles.factTitle}>{s.trust[id].title}</p>
          <p className={styles.factText}>{s.trust[id].text}</p>
        </li>
      ))}
    </ul>
  )
}

/** The five starting points as cards; `except` leaves out the page the visitor is on. */
export function StartingPoints({ except }: { except?: StartingPointId }) {
  const { solutions: s } = useShopText()
  const shown = STARTING_POINTS.filter((id) => id !== except)
  return (
    <ul className={cx(styles.cards, styles.cardsWide)}>
      {shown.map((id, position) => {
        const words = s.band.items[POINT_WORDS[id]]
        return (
          <li key={id}>
            <article className={styles.card}>
              <span className={styles.cardIndex} aria-hidden="true">
                {pad(position + 1)}
              </span>
              <h3 className={styles.cardTitle}>
                <LocalizedLink to={startingPointPath(id)} className={styles.cardLink} data-cta="starting-point">
                  {words.title}
                </LocalizedLink>
              </h3>
              <p className={styles.cardText}>{words.text}</p>
              <p className={styles.cardCue} aria-hidden="true">
                {s.band.open} →
              </p>
            </article>
          </li>
        )
      })}
    </ul>
  )
}
