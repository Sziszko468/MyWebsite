import { useRef, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { automationCenter, newRunKey, type AutomationDetail, type LifecycleStep, type RunDetail } from '../api/automationCenter'
import { ApiError } from '../api/client'
import { AdminButton } from '../components/AdminButton'
import { useConfirm } from '../components/Confirm'
import { CheckField } from '../components/form'
import { PageHeader } from '../components/layout'
import { EmptyState, LoadingState } from '../components/states'
import { useResource } from '../hooks/useResource'
import { Notice } from '../automation/Parts'
import { AUTOMATION_REFERENCE, errorWords, fill, moment, paramLabel, scheduleWords, typeName, typeSummary, word } from '../automationCenter/model'
import { RiskLabel, RunLine, StatePill } from '../automationCenter/Parts'
import { CenterTextProvider, LanguagePicker, useCenterLanguage, useCenterText } from '../automationCenter/text'
import styles from '../styles/automation.module.scss'
import own from '../styles/automationCenter.module.scss'

/**
 * `/admin/automation-center/:reference` (PROMPT 41): one automation, read in full before anything is decided: what it may do, its exact configuration and the fingerprint an approval
 * is bound to, the approval (an explicit confirmation of this version), the switches the server allows now, "Run now" and "Preview", its latest runs and its whole history. The
 * buttons only offer what the server says is possible; the server checks the role, the version and the configuration again at every press.
 */

export function AutomationCenterDetailPage() {
  return (
    <CenterTextProvider>
      <Screen />
    </CenterTextProvider>
  )
}

function Screen() {
  const t = useCenterText()
  const { reference = '' } = useParams()
  const valid = AUTOMATION_REFERENCE.test(reference)
  return (
    <>
      <PageHeader title={valid ? reference : t.title} back={{ to: '/automation-center?tab=automations', label: t.detail.back }} actions={<LanguagePicker />} />
      {valid ? <Detail reference={reference} /> : <EmptyState icon="alert" title={t.detail.notFound} />}
    </>
  )
}

function Detail({ reference }: { reference: string }) {
  const t = useCenterText()
  const language = useCenterLanguage()
  const location = useLocation()
  const resource = useResource((signal) => automationCenter.detail(reference, signal), [reference])
  const config = useResource((signal) => automationCenter.config(signal), [])
  const [message, setMessage] = useState<string | null>(typeof (location.state as { message?: unknown } | null)?.message === 'string' ? (location.state as { message: string }).message : null)
  const item = resource.data

  if (resource.loading) return <LoadingState label={t.loading} />
  if (!item) {
    const missing = resource.error instanceof ApiError && resource.error.status === 404
    return (
      <EmptyState icon="alert" title={missing ? t.detail.notFound : t.errors.generic} action={missing ? undefined : <AdminButton variant="secondary" type="button" onClick={resource.reload}>{t.errors.retry}</AdminButton>}>
        {missing ? undefined : errorWords(t, resource.error)}
      </EmptyState>
    )
  }
  const typeEntry = config.data?.types.find((type) => type.id === item.type)
  const changed = (next: AutomationDetail | null, sentence: string | null) => {
    setMessage(sentence)
    if (next) resource.set(next)
    else resource.reload()
  }
  return (
    <div className={styles.detail}>
      <header className={styles.detailHead}>
        <h2 className={styles.detailTitle}>{item.label ?? typeName(t, item.type)}</h2>
        <StatePill status={item.status} />
        <RiskLabel executionClass={item.executionClass} />
      </header>
      <p className={styles.muted}>{typeSummary(t, item.type)}</p>
      {message && <Notice tone="info">{message}</Notice>}
      <Notice tone={item.pauseReason === 'repeated_failures' ? 'alert' : 'info'}>
        {(t.statusLine as Record<string, string>)[item.status]}
        {item.pauseReason ? ` ${fill(t.pauseReason[item.pauseReason], { count: item.consecutiveFailures })}` : ''}
      </Notice>
      {!item.supported && <Notice tone="alert">{t.errors.unsupported_type}</Notice>}

      <dl className={styles.facts}>
        <div>
          <dt>{t.detail.facts.type}</dt>
          <dd>{typeName(t, item.type)}</dd>
        </div>
        <div>
          <dt>{t.detail.facts.category}</dt>
          <dd>{item.category ? t.categories[item.category] : '—'}</dd>
        </div>
        <div>
          <dt>{t.detail.facts.risk}</dt>
          <dd>{item.executionClass ? t.classes[item.executionClass].risk : '—'}</dd>
        </div>
        <div>
          <dt>{t.detail.facts.permission}</dt>
          <dd>{word(t.permissions, item.permission)}</dd>
        </div>
        <div>
          <dt>{t.detail.facts.requires}</dt>
          <dd>{t.requires[item.requires ?? 'none']}</dd>
        </div>
        <div>
          <dt>{t.detail.facts.nextDue}</dt>
          <dd>{item.nextDue ? moment(item.nextDue, language) : '—'}</dd>
        </div>
        <div>
          <dt>{t.detail.facts.owner}</dt>
          <dd>{item.owner?.email ?? t.detail.ownerNone}</dd>
        </div>
        <div>
          <dt>{t.detail.facts.lastRun}</dt>
          <dd>{item.lastRunAt ? moment(item.lastRunAt, language) : t.detail.neverRun}</dd>
        </div>
        <div>
          <dt>{t.detail.facts.lastSuccess}</dt>
          <dd>{item.lastSuccessAt ? moment(item.lastSuccessAt, language) : t.detail.neverRun}</dd>
        </div>
        <div>
          <dt>{t.detail.facts.failures}</dt>
          <dd>{item.consecutiveFailures}</dd>
        </div>
        <div>
          <dt>{t.detail.facts.created}</dt>
          <dd>
            {moment(item.createdAt, language)}
            {item.createdBy?.email ? ` · ${item.createdBy.email}` : ''}
          </dd>
        </div>
        <div>
          <dt>{t.detail.facts.activeSince}</dt>
          <dd>{item.activeSince ? moment(item.activeSince, language) : '—'}</dd>
        </div>
      </dl>

      <section className={styles.block} aria-labelledby="config-title">
        <h3 id="config-title" className={styles.blockTitle}>
          {t.detail.configTitle}
        </h3>
        <p className={styles.muted}>{t.detail.configLead}</p>
        <dl className={styles.facts}>
          <div>
            <dt>{t.detail.facts.version}</dt>
            <dd>{item.version}</dd>
          </div>
          <div>
            <dt>{t.detail.facts.schedule}</dt>
            <dd>
              {scheduleWords(t, item.schedule)}
              {item.schedule.kind !== 'none' && config.data ? ` (${config.data.zone})` : ''}
            </dd>
          </div>
          {Object.entries(item.params).map(([name, value]) => {
            const spec = typeEntry?.params[name]
            return (
              <div key={name}>
                <dt>{spec ? paramLabel(t, name, spec) : name}</dt>
                <dd>{spec?.kind === 'choice' ? fill(t.params.choice, { value }) : String(value)}</dd>
              </div>
            )
          })}
          <div>
            <dt>{t.detail.fingerprint}</dt>
            <dd>
              <code className={own.code}>{item.configHash.slice(0, 16)}…</code>
            </dd>
          </div>
        </dl>
      </section>

      {item.needsApproval && <ApprovalPanel item={item} onChanged={changed} />}
      <Controls item={item} onChanged={changed} />
      <RunPanel item={item} onRan={() => resource.reload()} />

      <section className={styles.block} aria-labelledby="runs-title">
        <h2 id="runs-title" className={styles.panelTitle}>
          {t.detail.runsTitle}
        </h2>
        {item.runs.length === 0 ? (
          <p className={styles.muted}>{t.detail.runsEmpty}</p>
        ) : (
          <>
            <ul className={own.lines}>
              {item.runs.map((run) => (
                <RunLine key={run.reference} run={run} />
              ))}
            </ul>
            <p>
              <Link to={`/automation-center?tab=runs&automation=${item.reference}`}>{t.detail.allRuns}</Link>
            </p>
          </>
        )}
      </section>

      <section className={styles.block} aria-labelledby="history-title">
        <h2 id="history-title" className={styles.panelTitle}>
          {t.detail.historyTitle}
        </h2>
        <p className={styles.muted}>{t.detail.historyLead}</p>
        <ol className={styles.timeline}>
          {item.history.map((event, index) => (
            <li key={`${event.at}-${index}`} className={styles.timelineItem} data-actor={event.actorType}>
              <div className={styles.timelineHead}>
                <strong>{word(t.events, event.kind)}</strong>
                <span className={styles.actor}>
                  {word(t.actors, event.actorType)}
                  {event.actorType === 'admin' && event.actor?.email ? ` · ${event.actor.email}` : ''}
                </span>
              </div>
              <p className={styles.muted}>
                <time dateTime={event.at}>{moment(event.at, language)}</time>
                {event.from && event.to && event.from !== event.to ? ` · ${word(t.status, event.from)} → ${word(t.status, event.to)}` : ''}
                {` · v${event.version}`}
                {event.detail ? ` · ${word(t.eventDetail, event.detail)}` : ''}
              </p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}

/** The approval of exactly what is on the screen: its version and its configuration fingerprint, with an explicit confirmation. */
function ApprovalPanel({ item, onChanged }: { item: AutomationDetail; onChanged: (next: AutomationDetail | null, message: string | null) => void }) {
  const t = useCenterText()
  const language = useCenterLanguage()
  const [confirmed, setConfirmed] = useState(false)
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const approve = async () => {
    setWorking(true)
    setProblem(null)
    try {
      onChanged(await automationCenter.approve(item.reference, { version: item.version, configHash: item.configHash }), t.detail.messages.approve)
    } catch (error) {
      setProblem(errorWords(t, error))
      onChanged(null, null)
    } finally {
      setWorking(false)
      setConfirmed(false)
    }
  }
  return (
    <section className={own.approval} aria-labelledby="approval-title">
      <h2 id="approval-title" className={styles.panelTitle}>
        {t.detail.approvalTitle}
      </h2>
      <p>{t.detail.approvalLead}</p>
      <p className={styles.muted} role="status">
        {item.approval === null
          ? t.detail.approvalNone
          : item.approval.valid
            ? fill(t.detail.approvalValid, { who: item.approval.by?.email ?? '—', when: moment(item.approval.at, language), version: item.approval.version })
            : fill(t.detail.approvalInvalid, { version: item.approval.version })}
      </p>
      {problem && (
        <p className={styles.problem} role="alert">
          {problem}
        </p>
      )}
      {item.abilities.approve && (
        <>
          <CheckField label={fill(t.detail.approveConfirm, { version: item.version })} checked={confirmed} onChange={setConfirmed} />
          <div className={styles.buttons}>
            <AdminButton variant="primary" type="button" loading={working} loadingLabel={t.form.saving} disabled={!confirmed || working} onClick={() => void approve()}>
              {t.detail.approve}
            </AdminButton>
          </div>
        </>
      )}
    </section>
  )
}

/** The switches the server allows now; the ones that stop or end something ask first. */
function Controls({ item, onChanged }: { item: AutomationDetail; onChanged: (next: AutomationDetail | null, message: string | null) => void }) {
  const t = useCenterText()
  const confirm = useConfirm()
  const [working, setWorking] = useState<LifecycleStep | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const a = item.abilities
  const activateWord: keyof typeof t.detail.steps = item.needsApproval ? 'request' : item.status === 'disabled' ? 'enable' : 'activate'
  const questions: Partial<Record<LifecycleStep, { title: string; body: string; confirm: string; danger?: boolean }>> = {
    pause: t.confirm.pause,
    disable: { ...t.confirm.disable, danger: true },
    cancel: { ...t.confirm.cancel, danger: true },
    withdraw: t.confirm.withdraw,
  }
  const step = async (name: LifecycleStep) => {
    const question = questions[name]
    if (question && !(await confirm({ title: question.title, body: question.body, confirmLabel: question.confirm, cancelLabel: t.confirm.back, danger: question.danger }))) return
    setWorking(name)
    setProblem(null)
    try {
      const next = await automationCenter.step(item.reference, name, item.version)
      const key = name === 'activate' ? (next.status === 'awaiting_approval' ? 'request' : item.status === 'disabled' ? 'enable' : 'activate') : name
      onChanged(next, t.detail.messages[key as keyof typeof t.detail.messages])
    } catch (error) {
      setProblem(errorWords(t, error))
      onChanged(null, null)
    } finally {
      setWorking(null)
    }
  }
  const button = (name: LifecycleStep, label: string, variant: 'primary' | 'secondary' = 'secondary', danger = false) => (
    <AdminButton key={name} variant={variant} danger={danger} type="button" loading={working === name} loadingLabel={t.form.saving} disabled={working !== null} onClick={() => void step(name)}>
      {label}
    </AdminButton>
  )
  if (!Object.values(a).some(Boolean)) return null
  return (
    <section className={own.controls} aria-labelledby="steps-title">
      <h2 id="steps-title" className={styles.panelTitle}>
        {t.detail.stepsTitle}
      </h2>
      <p className={styles.muted}>{t.detail.stepsLead}</p>
      {problem && (
        <p className={styles.problem} role="alert">
          {problem}
        </p>
      )}
      <div className={styles.buttons}>
        {a.activate && button('activate', t.detail.steps[activateWord], 'primary')}
        {a.resume && button('resume', t.detail.steps.resume, 'primary')}
        {a.pause && button('pause', t.detail.steps.pause)}
        {a.withdraw && button('withdraw', t.detail.steps.withdraw)}
        {a.edit && (
          <AdminButton variant="secondary" to={`/automation-center/${item.reference}/edit`}>
            {t.detail.steps.edit}
          </AdminButton>
        )}
        {a.disable && button('disable', t.detail.steps.disable, 'secondary', true)}
        {a.cancel && button('cancel', t.detail.steps.cancel, 'secondary', true)}
      </div>
    </section>
  )
}

/** "Run now" and "Preview". A press has its own key: a double click or a retried request is the same run. */
function RunPanel({ item, onRan }: { item: AutomationDetail; onRan: () => void }) {
  const t = useCenterText()
  const confirm = useConfirm()
  const key = useRef(newRunKey())
  const [working, setWorking] = useState<'run' | 'preview' | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [last, setLast] = useState<RunDetail | null>(null)
  if (!item.abilities.run && !item.abilities.preview) return null
  const start = async (simulated: boolean) => {
    if (!simulated) {
      const question = item.executionClass === 'proposal' ? { ...t.confirm.runProposal, body: fill(t.confirm.runProposal.body, { count: Number(item.params.maxProposals ?? 0) }) } : { ...t.confirm.run, body: fill(t.confirm.run.body, { version: item.version }) }
      if (!(await confirm({ title: question.title, body: question.body, confirmLabel: question.confirm, cancelLabel: t.confirm.back }))) return
    }
    setWorking(simulated ? 'preview' : 'run')
    setProblem(null)
    try {
      const run = await automationCenter.run(item.reference, { idempotencyKey: key.current, simulated })
      key.current = newRunKey()
      setLast(run)
      onRan()
    } catch (error) {
      setProblem(errorWords(t, error))
      // A conflict is an answer (it is running, it was switched off): the next press is a new one.
      if (error instanceof ApiError && error.status === 409) key.current = newRunKey()
    } finally {
      setWorking(null)
    }
  }
  return (
    <section className={own.controls} aria-labelledby="run-title">
      <h2 id="run-title" className={styles.panelTitle}>
        {t.detail.runTitle}
      </h2>
      <p className={styles.muted}>{t.detail.runLead}</p>
      {problem && (
        <p className={styles.problem} role="alert">
          {problem}
        </p>
      )}
      <div className={styles.buttons}>
        {item.abilities.run && (
          <AdminButton variant="primary" type="button" loading={working === 'run'} loadingLabel={t.detail.running} disabled={working !== null} onClick={() => void start(false)}>
            {t.detail.runNow}
          </AdminButton>
        )}
        {item.abilities.preview && (
          <AdminButton variant="secondary" type="button" loading={working === 'preview'} loadingLabel={t.detail.running} disabled={working !== null} onClick={() => void start(true)}>
            {t.detail.preview}
          </AdminButton>
        )}
      </div>
      {last && (
        <p role="status">
          {fill(t.detail.runDone, { reference: last.reference, status: word(t.runStatus, last.status) })}
          {last.simulated ? ` (${t.previewTag})` : ''} <Link to={`/automation-center/runs/${last.reference}`}>{t.detail.runOpen}</Link>
        </p>
      )}
    </section>
  )
}
