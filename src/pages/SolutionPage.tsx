import { useId, useMemo } from 'react'
import { useCatalogGate } from '../content/liveCatalog'
import { experimentPath, experiments } from '../content/lab'
import { getPackage } from '../content/packages'
import { serviceAreas } from '../content/services/areas'
import { serviceDetails } from '../content/services/detail'
import { faq } from '../content/services/faq'
import { processSteps } from '../content/services/process'
import { getSolution, startingPointPath, type SolutionId } from '../content/solutions'
import { Breadcrumbs } from '../components/shop/Breadcrumbs'
import { BuildArt } from '../components/home/BuildArt'
import { Button } from '../components/Button/Button'
import { Container } from '../components/Container/Container'
import { FaqList } from '../components/shop/FaqList'
import { FinalCta } from '../components/home/FinalCta'
import { LocalizedLink } from '../components/LocalizedLink/LocalizedLink'
import { PriceStatus } from '../components/shop/PriceStatus'
import { ProjectRef } from '../components/shop/ProjectRef'
import { Reveal } from '../components/motion/Reveal'
import { ScrollLinked } from '../components/motion/ScrollLinked'
import { Section } from '../components/Section/Section'
import { SectionHeading } from '../components/SectionHeading/SectionHeading'
import { SERVICE_ART } from '../components/shop/ServiceArt'
import { StickyCta } from '../components/shop/StickyCta'
import { usePointerField } from '../components/motion/usePointerField'
import { PackageLinks, ServiceLinks, TalkFirst, TrustFacts } from '../components/conversion/Conversion'
import { POINT_WORDS } from '../components/conversion/facts'
import { nextCta, startAction } from '../components/conversion/start'
import { useI18n } from '../i18n/useI18n'
import { packagePath } from '../shop/packagePaths'
import { SHOP_PATHS, servicePath } from '../shop/paths'
import { useShopText } from '../shop/useShopText'
import { fill, pad } from '../utils/format'
import offer from './ServiceDetailPage.module.scss'
import styles from './SolutionPage.module.scss'

/** The band that hides the phone's bar while it is on screen (a constant: the bar watches the elements again whenever the list changes). */
const STICKY_HIDE_ON: readonly string[] = ['final']

/** Which words each page has in content/shop/solutions.ts. */
const WORDS = { 'digital-experiences': 'digitalExperiences', 'business-platforms': 'businessPlatforms', maintenance: 'maintenance' } as const

/** The drawing beside the title: the service drawing that suits the starting point best. */
const ART = { 'digital-experiences': SERVICE_ART.ui, 'business-platforms': SERVICE_ART.webapp, maintenance: SERVICE_ART.website } as const

/**
 * A starting point's own page (PROMPT 40): one situation, answered from the shop's real data. Top to bottom: what it is and the way on, who it
 * is for (and where to go if it is not you), what you get (each item named by the service or package it comes from, which is linked), how a
 * project runs, the work to look at (portfolio projects or the Lab's experiences, both real and on this site), the services and packages that
 * suit it, what is good to know up front, the questions, and the closing band with the way on and "rather talk first?". A phone keeps the main
 * action in a bar once the first screen is passed. Nothing here is a price, a result, a testimonial or a deadline.
 */
export function SolutionPage({ solutionId }: { solutionId: SolutionId }) {
  useCatalogGate()
  const { lang, t } = useI18n()
  const { solutions: s, landing, detail } = useShopText()
  const def = getSolution(solutionId)
  const words = s.pages[WORDS[solutionId]]
  const heroRef = usePointerField<HTMLElement>()
  const primary = startAction(def.primary)
  const alternative = def.alternative ? startAction(def.alternative) : null
  const primaryLabel = def.primary.kind === 'full-experience' ? s.next.fullExperience : s.next.builder
  const ids = { fit: useId(), get: useId(), how: useId(), work: useId(), suits: useId(), trust: useId(), faq: useId() }

  const questions = useMemo(() => def.faq.flatMap((id) => faq.filter((item) => item.id === id)), [def])
  const otherwise = s.band.items[POINT_WORDS[def.otherwise]]
  const lab = def.lab.flatMap((id) => experiments.filter((experiment) => experiment.id === id))
  const relatedNote = (projectId: string) =>
    serviceDetails.flatMap((detail) => (def.services.includes(detail.id) ? detail.projects : [])).find((item) => item.project === projectId)?.note[lang]

  // The bands that have something to show, numbered in order and alternating between the page's theme and its opposite (evaluated top to bottom).
  let band = 0
  const next = () => pad(++band)
  let shade = 0
  const tone = () => (shade++ % 2 === 0 ? 'inverse' : 'base')

  return (
    <>
      <section ref={heroRef} id="hero" className={offer.hero} aria-labelledby="solution-title">
        <Container size="wide" className={offer.heroInner}>
          <div className={offer.heroCopy}>
            <Breadcrumbs items={[{ label: t.nav.services, to: SHOP_PATHS.home }, { label: words.title }]} />
            <p className={offer.eyebrow}>{s.eyebrow}</p>
            <h1 id="solution-title" className={offer.title}>
              {words.title}
            </h1>
            <p className={offer.lead}>{words.lead}</p>
            <ul className={offer.glance}>
              <li>
                <PriceStatus price={{ kind: 'quote' }} />
              </li>
            </ul>
            <div className={offer.actions}>
              <Button to={primary.to} size="lg" arrow onClick={primary.onActivate} data-cta="solution-primary">
                {primaryLabel}
              </Button>
              {alternative && 'alternative' in words && (
                <Button to={alternative.to} size="lg" variant="secondary" onClick={alternative.onActivate} data-cta="solution-alternative">
                  {words.alternative}
                </Button>
              )}
            </div>
            <p className={styles.note}>{landing.hero.note}</p>
          </div>
          <ScrollLinked range="-18px">
            <div className={offer.heroArt} aria-hidden="true">
              <BuildArt kind={ART[solutionId]} />
            </div>
          </ScrollLinked>
        </Container>
      </section>

      <Section id="fit" tone={tone()} slant labelledBy={ids.fit} className={offer.tight}>
        <Container size="wide">
          <Reveal>
            <SectionHeading id={ids.fit} index={next()} title={s.sections.fit} />
          </Reveal>
          <div className={offer.twoCol}>
            <ul className={offer.slashes}>
              {words.fit.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <div className={styles.aside}>
              <h3 className={offer.subhead}>{s.labels.notFitTitle}</h3>
              <p className={styles.asideText}>{words.notFit}</p>
              <LocalizedLink to={startingPointPath(def.otherwise)} className={styles.asideLink} data-cta="starting-point">
                {otherwise.title} →
              </LocalizedLink>
            </div>
          </div>
        </Container>
      </Section>

      <Section id="get" tone={tone()} slant labelledBy={ids.get} className={offer.tight}>
        <Container size="wide">
          <Reveal>
            <SectionHeading id={ids.get} index={next()} title={s.sections.get} description={s.sections.getIntro} />
          </Reveal>
          {def.deliverables.map((source) => {
            const items = source.kind === 'service' ? serviceDetails.find((detail) => detail.id === source.id)?.deliverables ?? [] : getPackage(source.id).deliverables
            const name = source.kind === 'service' ? serviceAreas.find((area) => area.id === source.id)?.name[lang] ?? '' : getPackage(source.id).name
            const to = source.kind === 'service' ? servicePath(source.id) : packagePath(source.id)
            return (
              <div key={`${source.kind}-${source.id}`} className={styles.source}>
                <h3 className={offer.subhead}>
                  <LocalizedLink to={to} className={styles.sourceLink}>
                    {fill(source.kind === 'service' ? s.labels.fromService : s.labels.fromPackage, { name })}
                  </LocalizedLink>
                </h3>
                <ul className={offer.checks}>
                  {items.map((item) => (
                    <li key={item.hu}>
                      <span className={offer.tick} aria-hidden="true">
                        ✓
                      </span>
                      {item[lang]}
                    </li>
                  ))}
                </ul>
              </div>
            )
          })}
          {'shopNote' in words && <p className={styles.honest}>{words.shopNote}</p>}
        </Container>
      </Section>

      <Section id="how" tone={tone()} slant labelledBy={ids.how} className={offer.tight}>
        <Container size="wide">
          <Reveal>
            <SectionHeading id={ids.how} index={next()} title={s.sections.how} description={s.sections.howIntro} />
          </Reveal>
          <ol className={offer.steps}>
            {processSteps.map((step, position) => (
              <li key={step.title.hu}>
                <span className={offer.number} aria-hidden="true">
                  {pad(position + 1)}
                </span>
                <h3>{step.title[lang]}</h3>
                <p>{step.text[lang]}</p>
              </li>
            ))}
          </ol>
        </Container>
      </Section>

      {(def.projects.length > 0 || lab.length > 0) && (
        <Section id="work" tone={tone()} slant labelledBy={ids.work} className={offer.tight}>
          <Container size="wide">
            <Reveal>
              <SectionHeading id={ids.work} index={next()} title={s.sections.work} description={'workIntro' in words ? words.workIntro : undefined} />
            </Reveal>
            <ul className={offer.work}>
              {def.projects.map((projectId) => (
                <li key={projectId}>
                  <ProjectRef projectId={projectId} note={relatedNote(projectId)} noteLabel={detail.work.look} linkLabel={detail.work.open} />
                </li>
              ))}
              {lab.map((experiment) => (
                <li key={experiment.id}>
                  <article className={styles.labCard}>
                    <p className={styles.labTag}>{s.labels.labTag}</p>
                    <h3 className={styles.labName}>
                      <LocalizedLink to={experimentPath(experiment.id)} className={styles.labLink}>
                        {experiment.name}
                      </LocalizedLink>
                    </h3>
                    <p className={styles.labText}>{experiment.tagline[lang]}</p>
                    <p className={styles.labCue} aria-hidden="true">
                      {s.labels.openLab} →
                    </p>
                  </article>
                </li>
              ))}
            </ul>
          </Container>
        </Section>
      )}

      <Section id="suits" tone={tone()} slant labelledBy={ids.suits} className={offer.tight}>
        <Container size="wide">
          <Reveal>
            <SectionHeading id={ids.suits} index={next()} title={s.sections.packages} description={s.sections.packagesIntro} />
          </Reveal>
          <PackageLinks ids={def.packages} />
          <h3 className={styles.related}>{s.labels.suitsTitle}</h3>
          <ServiceLinks ids={def.services} />
        </Container>
      </Section>

      <Section id="trust" tone={tone()} slant labelledBy={ids.trust} className={offer.tight}>
        <Container size="wide">
          <Reveal>
            <SectionHeading id={ids.trust} index={next()} title={s.sections.trust} />
          </Reveal>
          <TrustFacts />
        </Container>
      </Section>

      <Section id="faq" tone={tone()} slant labelledBy={ids.faq} className={offer.tight}>
        <Container size="wide">
          <div className={offer.faq}>
            <Reveal className={offer.faqLead}>
              <SectionHeading id={ids.faq} index={next()} title={s.sections.faq} description={s.sections.faqIntro} size="stacked" />
            </Reveal>
            <FaqList items={questions} />
          </div>
        </Container>
      </Section>

      <FinalCta
        id="final"
        tone="dark"
        copy={{ title: words.final.title, text: words.final.text, cta: primaryLabel }}
        action={{ to: primary.to }}
        cta={nextCta(def.primary)}
        onActivate={primary.onActivate}
        more={
          <>
            {alternative && def.alternative && 'alternative' in words && (
              <Button to={alternative.to} variant="secondary" onClick={alternative.onActivate} data-cta={nextCta(def.alternative)}>
                {words.alternative}
              </Button>
            )}
            <TalkFirst />
          </>
        }
      />

      <StickyCta
        label={words.title}
        action={def.primary.kind === 'full-experience' ? s.sticky.fullExperience : s.sticky.builder}
        to={primary.to}
        onActivate={primary.onActivate}
        cta="solution-primary"
        after="hero"
        hideOn={STICKY_HIDE_ON}
      />
    </>
  )
}
