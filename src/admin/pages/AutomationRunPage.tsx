import { Link, useParams } from 'react-router'
import { automationCenter, type RunDetail } from '../api/automationCenter'
import { ApiError } from '../api/client'
import { AdminButton } from '../components/AdminButton'
import { PageHeader } from '../components/layout'
import { EmptyState, LoadingState } from '../components/states'
import { useResource } from '../hooks/useResource'
import { Notice } from '../automation/Parts'
import { dateWords, durationWords, errorWords, fill, moment, RUN_REFERENCE, safePath, typeName, valueWords, word } from '../automationCenter/model'
import { RunPill } from '../automationCenter/Parts'
import { CenterTextProvider, LanguagePicker, useCenterLanguage, useCenterText } from '../automationCenter/text'
import styles from '../styles/automation.module.scss'
import own from '../styles/automationCenter.module.scss'

/**
 * `/admin/automation-center/runs/:reference` (PROMPT 41): one run. Why it ran or did not, how long it took, and what it found: codes, counts, references and dates, each worded in the
 * screen's language, with a link to the record where the administration has a page for it. The counts and thresholds the rule used, and the technical details (the version, the
 * configuration fingerprint, the scheduled time, the attempt), are folded away.
 */

export function AutomationRunPage() {
  return (
    <CenterTextProvider>
      <Screen />
    </CenterTextProvider>
  )
}

function Screen() {
  const t = useCenterText()
  const { reference = '' } = useParams()
  const valid = RUN_REFERENCE.test(reference)
  return (
    <>
      <PageHeader title={valid ? fill(t.run.title, { reference }) : t.title} back={{ to: '/automation-center?tab=runs', label: t.run.back }} actions={<LanguagePicker />} />
      {valid ? <Detail reference={reference} /> : <EmptyState icon="alert" title={t.run.notFound} />}
    </>
  )
}

function Detail({ reference }: { reference: string }) {
  const t = useCenterText()
  const language = useCenterLanguage()
  const resource = useResource((signal) => automationCenter.runDetail(reference, signal), [reference])
  const run = resource.data
  if (resource.loading) return <LoadingState label={t.loading} />
  if (!run) {
    const missing = resource.error instanceof ApiError && resource.error.status === 404
    return (
      <EmptyState icon="alert" title={missing ? t.run.notFound : t.errors.generic} action={missing ? undefined : <AdminButton variant="secondary" type="button" onClick={resource.reload}>{t.errors.retry}</AdminButton>}>
        {missing ? undefined : errorWords(t, resource.error)}
      </EmptyState>
    )
  }
  return (
    <div className={styles.detail}>
      <header className={styles.detailHead}>
        <h2 className={styles.detailTitle}>{run.automation?.label ?? typeName(t, run.type)}</h2>
        <RunPill status={run.status} simulated={run.simulated} />
      </header>
      {run.simulated && <Notice tone="info">{t.run.previewNote}</Notice>}
      {run.reason && <Notice tone={run.status === 'failed' ? 'alert' : 'info'}>{word(t.reasons, run.reason)}</Notice>}
      <dl className={styles.facts}>
        <div>
          <dt>{t.run.facts.automation}</dt>
          <dd>{run.automation ? <Link to={`/automation-center/${run.automation.reference}`}>{run.automation.label ?? run.automation.reference}</Link> : '—'}</dd>
        </div>
        <div>
          <dt>{t.run.facts.type}</dt>
          <dd>{typeName(t, run.type)}</dd>
        </div>
        <div>
          <dt>{t.run.facts.trigger}</dt>
          <dd>{word(t.trigger, run.trigger)}</dd>
        </div>
        <div>
          <dt>{t.run.facts.started}</dt>
          <dd>{moment(run.startedAt, language)}</dd>
        </div>
        <div>
          <dt>{t.run.facts.finished}</dt>
          <dd>{moment(run.finishedAt, language)}</dd>
        </div>
        <div>
          <dt>{t.run.facts.duration}</dt>
          <dd>{durationWords(t, run.durationMs, language)}</dd>
        </div>
        <div>
          <dt>{t.run.facts.requestedBy}</dt>
          <dd>{run.requestedBy?.email ?? (run.trigger === 'schedule' ? word(t.trigger, 'schedule') : '—')}</dd>
        </div>
      </dl>
      <Outcome run={run} />
      <details className={own.details}>
        <summary>{t.run.diagnosticsTitle}</summary>
        <dl className={styles.facts}>
          <div>
            <dt>{t.run.diagnostics.version}</dt>
            <dd>{run.diagnostics.version}</dd>
          </div>
          <div>
            <dt>{t.run.diagnostics.versionNow}</dt>
            <dd>{run.diagnostics.automationVersionNow ?? '—'}</dd>
          </div>
          <div>
            <dt>{t.run.diagnostics.configHash}</dt>
            <dd>
              <code className={own.code}>{run.diagnostics.configHash}</code>
            </dd>
          </div>
          <div>
            <dt>{t.run.diagnostics.slot}</dt>
            <dd>{run.diagnostics.slot ? moment(run.diagnostics.slot, language) : '—'}</dd>
          </div>
          <div>
            <dt>{t.run.diagnostics.attempt}</dt>
            <dd>{run.diagnostics.attempt}</dd>
          </div>
          <div>
            <dt>{t.run.diagnostics.idempotencyKey}</dt>
            <dd>{run.diagnostics.idempotencyKey === 'manual' ? t.run.manualKey : <code className={own.code}>{run.diagnostics.idempotencyKey}</code>}</dd>
          </div>
          <div>
            <dt>{t.run.diagnostics.actedAs}</dt>
            <dd>{run.diagnostics.actedAs?.email ?? '—'}</dd>
          </div>
        </dl>
      </details>
    </div>
  )
}

function Outcome({ run }: { run: RunDetail }) {
  const t = useCenterText()
  const language = useCenterLanguage()
  if (run.hidden) return <Notice tone="info">{t.run.hidden}</Notice>
  const outcome = run.outcome
  return (
    <section className={styles.block} aria-labelledby="outcome-title">
      <h2 id="outcome-title" className={styles.panelTitle}>
        {t.run.outcomeTitle}
      </h2>
      {outcome === null ? (
        <p className={styles.muted}>{t.run.nothingKept}</p>
      ) : (
        <>
          <p>
            <strong>{fill(word(t.outcomes, outcome.outcome), { count: outcome.items.length })}</strong>
            {outcome.reason ? ` · ${word(t.reasons, outcome.reason)}` : ''}
          </p>
          {outcome.items.length > 0 && (
            <div className={styles.tableScroll} tabIndex={0} role="group" aria-label={t.run.itemsCaption}>
              <table>
                <caption className={styles.srOnly}>{t.run.itemsCaption}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t.run.columns.what}</th>
                    <th scope="col">{t.run.columns.record}</th>
                    <th scope="col">{t.run.columns.date}</th>
                    <th scope="col">{t.run.columns.severity}</th>
                    <th scope="col">{t.run.columns.value}</th>
                  </tr>
                </thead>
                <tbody>
                  {outcome.items.map((entry, index) => {
                    const path = safePath(entry.path)
                    const label = entry.reference ?? entry.page
                    return (
                      <tr key={`${entry.kind}-${entry.reference ?? index}`}>
                        <th scope="row">{word(t.items, entry.kind)}</th>
                        <td>
                          {label && path ? (
                            <Link to={path} aria-label={fill(t.run.open, { reference: label })}>
                              {label}
                            </Link>
                          ) : label ? (
                            <code className={own.code}>{label}</code>
                          ) : path ? (
                            <Link to={path}>{t.run.openPage}</Link>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>{dateWords(entry.date, language)}</td>
                        <td>{entry.severity ? word(t.severity, entry.severity) : '—'}</td>
                        <td>{valueWords(t, language, entry)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          {outcome.items.length >= 50 && <p className={styles.muted}>{fill(t.run.more, { count: outcome.items.length })}</p>}
          {Object.keys(outcome.facts).length > 0 && (
            <details className={own.details}>
              <summary>{t.run.factsTitle}</summary>
              <dl className={styles.facts}>
                {Object.entries(outcome.facts).map(([name, value]) => (
                  <div key={name}>
                    <dt>{word(t.facts, name)}</dt>
                    <dd>{value === null ? '—' : typeof value === 'boolean' ? (value ? t.yes : t.no) : typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? dateWords(value, language) : typeof value === 'string' ? word(t.reasons, value) : value.toLocaleString(language === 'hu' ? 'hu-HU' : language === 'nl' ? 'nl-NL' : 'en-GB')}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
        </>
      )}
    </section>
  )
}
