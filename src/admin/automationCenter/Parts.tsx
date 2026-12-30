import { Link } from 'react-router'
import type { AutomationStatus, AutomationSummary, ExecutionClass, RunStatus, RunSummary } from '../api/automationCenter'
import { AdminButton } from '../components/AdminButton'
import { EmptyState } from '../components/states'
import styles from '../styles/automation.module.scss'
import own from '../styles/automationCenter.module.scss'
import { durationWords, errorWords, fill, moment, scheduleWords, typeName, word } from './model'
import { useCenterLanguage, useCenterText } from './text'

/** The small parts the Automation Center's pages share (PROMPT 41). Every word is the dictionary's; names an administrator typed are shown as text. */

export function StatePill({ status }: { status: AutomationStatus }) {
  const t = useCenterText()
  return (
    <span className={own.state} data-state={status}>
      {word(t.status, status)}
    </span>
  )
}

export function RunPill({ status, simulated }: { status: RunStatus; simulated: boolean }) {
  const t = useCenterText()
  return (
    <>
      <span className={own.state} data-state={status}>
        {word(t.runStatus, status)}
      </span>
      {simulated && <span className={styles.tag}>{t.previewTag}</span>}
    </>
  )
}

export function RiskLabel({ executionClass }: { executionClass: ExecutionClass | null }) {
  const t = useCenterText()
  if (!executionClass) return null
  return (
    <span className={own.risk} data-class={executionClass}>
      {t.classes[executionClass].name}
    </span>
  )
}

export function Failure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const t = useCenterText()
  return (
    <EmptyState icon="alert" title={t.errors.generic} action={<AdminButton variant="secondary" type="button" onClick={onRetry}>{t.errors.retry}</AdminButton>}>
      {errorWords(t, error)}
    </EmptyState>
  )
}

/** An automation in a short list (the overview, the approvals). */
export function AutomationLine({ item, show }: { item: AutomationSummary; show: 'next' | 'failures' | 'updated' }) {
  const t = useCenterText()
  const language = useCenterLanguage()
  return (
    <li>
      <span className={own.lineHead}>
        <Link to={`/automation-center/${item.reference}`}>{item.label ?? typeName(t, item.type)}</Link>
        <StatePill status={item.status} />
      </span>
      <span className={styles.muted}>
        {item.reference} · {typeName(t, item.type)} · {scheduleWords(t, item.schedule)}
      </span>
      {show === 'next' && item.nextDue && <span>{moment(item.nextDue, language)}</span>}
      {show === 'failures' && (
        <span>
          {item.pauseReason === 'repeated_failures' ? fill(t.pauseReason.repeated_failures, { count: item.consecutiveFailures }) : fill(t.overview.failures, { count: item.consecutiveFailures })}
        </span>
      )}
      {show === 'updated' && <span>{moment(item.updatedAt, language)}</span>}
    </li>
  )
}

/** A run in a short list. */
export function RunLine({ run }: { run: RunSummary }) {
  const t = useCenterText()
  const language = useCenterLanguage()
  return (
    <li>
      <span className={own.lineHead}>
        <Link to={`/automation-center/runs/${run.reference}`} aria-label={fill(t.runsList.open, { reference: run.reference })}>
          {run.reference}
        </Link>
        <RunPill status={run.status} simulated={run.simulated} />
      </span>
      <span className={styles.muted}>
        {run.automation ? `${run.automation.label ?? run.automation.reference} · ` : ''}
        {typeName(t, run.type)} · {moment(run.startedAt, language)} · {durationWords(t, run.durationMs, language)}
      </span>
      {run.reason && <span>{word(t.reasons, run.reason)}</span>}
    </li>
  )
}
