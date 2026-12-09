import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { automationCenter, AUTOMATION_STATUSES, RUN_STATUSES, TRIGGERS, type CenterConfig, type Evaluation } from '../api/automationCenter'
import { AdminButton } from '../components/AdminButton'
import { SelectField, TextField } from '../components/form'
import { DashboardStatCard, PageHeader, TabPanel, Tabs } from '../components/layout'
import { EmptyState, LoadingState } from '../components/states'
import { Pagination } from '../components/Pagination'
import { useResource } from '../hooks/useResource'
import { Notice } from '../automation/Parts'
import { DEFAULT_FILTERS, durationWords, errorWords, fill, moment, paramLabel, readView, scheduleWords, typeName, typeSummary, word, writeView, type Filters, type Tab } from '../automationCenter/model'
import { AutomationLine, Failure, RiskLabel, RunLine, RunPill, StatePill } from '../automationCenter/Parts'
import { CenterTextProvider, LanguagePicker, useCenterLanguage, useCenterText } from '../automationCenter/text'
import styles from '../styles/automation.module.scss'
import own from '../styles/automationCenter.module.scss'

/**
 * `/admin/automation-center` (PROMPT 41): the automations the server runs for the administrator, from a fixed list of types. The overview says how scheduled ones really run (when the
 * server is asked, not by a scheduler of their own), what is active, paused, failing or waiting for an approval, and what failed lately. The view, its filters and its page live in
 * the address, so a view can be shared and the back button works. The screen speaks the language picked for it (Hungarian, English or Dutch).
 */

export function AutomationCenterPage() {
  return (
    <CenterTextProvider>
      <Screen />
    </CenterTextProvider>
  )
}

const TAB_LIST: readonly Tab[] = ['overview', 'automations', 'runs', 'approvals', 'catalog']

function Screen() {
  const t = useCenterText()
  const [params, setParams] = useSearchParams()
  const { tab, filters } = useMemo(() => readView(params), [params])
  const config = useResource((signal) => automationCenter.config(signal), [])
  const open = (next: Tab, patch: Partial<Filters> = {}) => setParams(writeView(next, { ...DEFAULT_FILTERS, ...patch }))
  const change = (patch: Partial<Filters>) => setParams(writeView(tab, { ...filters, page: 1, ...patch }), { replace: true })

  return (
    <>
      <PageHeader title={t.title} lead={t.lead} actions={<LanguagePicker />} />
      {config.loading && <LoadingState label={t.loading} />}
      {config.error !== null && !config.data && <Failure error={config.error} onRetry={config.reload} />}
      {config.data && (
        <>
          <Tabs tabs={TAB_LIST.map((id) => ({ id, label: t.tabs[id] }))} value={tab} onChange={(id) => open(id as Tab)} label={t.tabs.label} idBase="automation-center" />
          {TAB_LIST.map((id) => (
            <TabPanel key={id} id={id} idBase="automation-center" active={id === tab}>
              {id === 'overview' && <OverviewTab config={config.data!} onOpen={open} onEvaluated={config.reload} />}
              {id === 'automations' && <AutomationsTab config={config.data!} filters={filters} onChange={change} onReset={() => setParams(writeView(tab, DEFAULT_FILTERS), { replace: true })} />}
              {id === 'runs' && <RunsTab config={config.data!} filters={filters} onChange={change} onReset={() => setParams(writeView(tab, DEFAULT_FILTERS), { replace: true })} />}
              {id === 'approvals' && <ApprovalsTab />}
              {id === 'catalog' && <CatalogTab config={config.data!} />}
            </TabPanel>
          ))}
        </>
      )}
    </>
  )
}

// ---- the overview ------------------------------------------------------------------------------------------------------------------------

function SchedulingPanel({ config, lastEvaluation, waiting, onEvaluated }: { config: CenterConfig; lastEvaluation: string | null; waiting: number; onEvaluated: () => void }) {
  const t = useCenterText()
  const language = useCenterLanguage()
  const [working, setWorking] = useState(false)
  const [result, setResult] = useState<Evaluation | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const evaluate = async () => {
    setWorking(true)
    setProblem(null)
    try {
      setResult(await automationCenter.evaluate())
      onEvaluated()
    } catch (error) {
      setProblem(errorWords(t, error))
    } finally {
      setWorking(false)
    }
  }
  return (
    <section className={own.panel} aria-labelledby="scheduling-title">
      <h2 id="scheduling-title" className={styles.panelTitle}>
        {t.scheduling.title}
      </h2>
      <p>{t.scheduling.body}</p>
      <p className={styles.muted}>
        {fill(t.scheduling.zone, { zone: config.zone })} {lastEvaluation ? fill(t.scheduling.last, { when: moment(lastEvaluation, language) }) : t.scheduling.never}
      </p>
      {waiting > 0 && <p>{fill(t.scheduling.waiting, { count: waiting })}</p>}
      {config.canManage && (
        <div className={own.toolbar}>
          <AdminButton variant="secondary" type="button" loading={working} loadingLabel={t.scheduling.evaluating} disabled={working} onClick={() => void evaluate()}>
            {t.scheduling.evaluate}
          </AdminButton>
        </div>
      )}
      {problem && (
        <p className={styles.problem} role="alert">
          {problem}
        </p>
      )}
      {result && (
        <p role="status">
          {fill(t.scheduling.result, { scheduled: result.scheduled, ran: result.ran, skipped: result.skipped, failed: result.failed, notDue: result.notDue })}
          {result.missedSlots > 0 ? ` ${fill(t.scheduling.missed, { missed: result.missedSlots })}` : ''}
          {result.deferred > 0 ? ` ${fill(t.scheduling.deferred, { count: result.deferred })}` : ''}
          {result.resumed > 0 ? ` ${fill(t.scheduling.resumed, { count: result.resumed })}` : ''}
          {result.interrupted > 0 ? ` ${fill(t.scheduling.interrupted, { count: result.interrupted })}` : ''}
          {result.limited ? ` ${t.scheduling.limited}` : ''}
          {result.lockLost ? ` ${t.scheduling.lockLost}` : ''}
        </p>
      )}
    </section>
  )
}

function OverviewTab({ config, onOpen, onEvaluated }: { config: CenterConfig; onOpen: (tab: Tab, patch?: Partial<Filters>) => void; onEvaluated: () => void }) {
  const t = useCenterText()
  const overview = useResource((signal) => automationCenter.overview(signal), [])
  const data = overview.data
  const href = (tab: Tab, patch: Partial<Filters> = {}) => `/automation-center?${writeView(tab, { ...DEFAULT_FILTERS, ...patch }).toString()}`
  return (
    <div className={styles.results}>
      {!config.switches.aiAutomation && <Notice tone="info">{t.switches.aiOff}</Notice>}
      {!config.switches.analyticsCollection && <Notice tone="info">{t.switches.analyticsOff}</Notice>}
      <SchedulingPanel
        config={config}
        lastEvaluation={data?.lastEvaluation ?? config.lastEvaluation}
        waiting={data?.waitingSlots ?? 0}
        onEvaluated={() => {
          overview.reload()
          onEvaluated()
        }}
      />
      {overview.loading && <LoadingState label={t.loading} />}
      {overview.error !== null && !data && <Failure error={overview.error} onRetry={overview.reload} />}
      {data && (
        <>
          <section aria-label={t.tabs.overview} className={own.stats}>
            <DashboardStatCard label={t.overview.stats.active} value={String(data.counts.active ?? 0)} to={href('automations', { status: 'active' })} tone="success" />
            <DashboardStatCard label={t.overview.stats.awaiting} value={String(data.counts.awaiting_approval ?? 0)} to={href('approvals')} tone="warning" />
            <DashboardStatCard label={t.overview.stats.paused} value={String(data.counts.paused ?? 0)} to={href('automations', { status: 'paused' })} />
            <DashboardStatCard label={t.overview.stats.failing} value={String(data.failing)} note={t.overview.notes.failing} to={href('runs', { status: 'failed' })} tone={data.failing > 0 ? 'accent' : undefined} />
            <DashboardStatCard label={t.overview.stats.drafts} value={String(data.counts.draft ?? 0)} to={href('automations', { status: 'draft' })} />
            <DashboardStatCard label={t.overview.stats.proposals} value={String(data.pendingApprovals.proposals)} note={t.overview.notes.proposals} to="/automation" tone="info" />
          </section>
          <div className={own.columns}>
            <section className={own.panel} aria-labelledby="upcoming-title">
              <h2 id="upcoming-title" className={styles.panelTitle}>
                {t.overview.upcomingTitle}
              </h2>
              {data.upcoming.length === 0 ? (
                <p className={styles.muted}>{t.overview.upcomingEmpty}</p>
              ) : (
                <ul className={own.lines}>
                  {data.upcoming.map((item) => (
                    <AutomationLine key={item.reference} item={item} show="next" />
                  ))}
                </ul>
              )}
            </section>
            <section className={own.panel} aria-labelledby="attention-title">
              <h2 id="attention-title" className={styles.panelTitle}>
                {t.overview.attentionTitle}
              </h2>
              {data.attention.length === 0 ? (
                <p className={styles.muted}>{t.overview.attentionEmpty}</p>
              ) : (
                <ul className={own.lines}>
                  {data.attention.map((item) => (
                    <AutomationLine key={item.reference} item={item} show="failures" />
                  ))}
                </ul>
              )}
            </section>
          </div>
          <section className={own.panel} aria-labelledby="failed-title">
            <h2 id="failed-title" className={styles.panelTitle}>
              {t.overview.failedTitle}
            </h2>
            {data.recentFailedRuns.length === 0 ? (
              <p className={styles.muted}>{t.overview.failedEmpty}</p>
            ) : (
              <>
                <ul className={own.lines}>
                  {data.recentFailedRuns.map((run) => (
                    <RunLine key={run.reference} run={run} />
                  ))}
                </ul>
                <p>
                  <AdminButton variant="text" type="button" onClick={() => onOpen('runs', { status: 'failed' })}>
                    {t.tabs.runs}
                  </AdminButton>
                </p>
              </>
            )}
          </section>
        </>
      )}
    </div>
  )
}

// ---- the automations ---------------------------------------------------------------------------------------------------------------------

function AutomationsTab({ config, filters, onChange, onReset }: { config: CenterConfig; filters: Filters; onChange: (patch: Partial<Filters>) => void; onReset: () => void }) {
  const t = useCenterText()
  const language = useCenterLanguage()
  const query = { status: filters.status, type: filters.type, q: filters.q, page: filters.page }
  const list = useResource((signal) => automationCenter.list(query, signal), [JSON.stringify(query)])
  const dirty = filters.status !== '' || filters.type !== '' || filters.q !== ''
  const any = { value: '', label: t.filters.any }
  return (
    <div className={styles.results}>
      <section className={styles.filters} aria-label={t.filters.title}>
        <div className={own.toolbar}>
          <h2 className={styles.panelTitle}>{t.filters.title}</h2>
          {config.canManage && (
            <AdminButton variant="primary" to="/automation-center/new">
              {t.list.create}
            </AdminButton>
          )}
        </div>
        <div className={styles.filterGrid}>
          <SelectField label={t.filters.status} value={filters.status} onChange={(event) => onChange({ status: event.target.value })} options={[any, ...AUTOMATION_STATUSES.map((status) => ({ value: status, label: word(t.status, status) }))]} />
          <SelectField label={t.filters.type} value={filters.type} onChange={(event) => onChange({ type: event.target.value })} options={[any, ...config.types.map((type) => ({ value: type.id, label: typeName(t, type.id) }))]} />
          <TextField label={t.filters.search} hint={t.filters.searchHint} value={filters.q} onChange={(event) => onChange({ q: event.target.value })} maxLength={60} autoComplete="off" type="search" />
        </div>
        {dirty && (
          <div className={styles.filterFoot}>
            <AdminButton variant="text" type="button" onClick={onReset}>
              {t.filters.reset}
            </AdminButton>
          </div>
        )}
      </section>
      {list.loading && <LoadingState label={t.loading} />}
      {list.error !== null && !list.data && <Failure error={list.error} onRetry={list.reload} />}
      {list.data && (
        <>
          <p className={styles.muted} role="status">
            {fill(t.list.count, { count: list.data.total })}
          </p>
          {list.data.items.length === 0 ? (
            <EmptyState icon="info" title={dirty ? t.list.empty : t.list.emptyAll} />
          ) : (
            <div className={styles.tableScroll} tabIndex={0} role="group" aria-label={t.list.caption}>
              <table>
                <caption className={styles.srOnly}>{t.list.caption}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t.list.columns.automation}</th>
                    <th scope="col">{t.list.columns.status}</th>
                    <th scope="col">{t.list.columns.schedule}</th>
                    <th scope="col">{t.list.columns.nextDue}</th>
                    <th scope="col">{t.list.columns.lastRun}</th>
                    <th scope="col">{t.list.columns.owner}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((item) => (
                    <tr key={item.reference}>
                      <th scope="row">
                        <Link to={`/automation-center/${item.reference}`} aria-label={fill(t.list.open, { reference: item.reference })}>
                          {item.reference}
                        </Link>
                        <br />
                        <strong>{item.label ?? typeName(t, item.type)}</strong>
                        {item.label && (
                          <>
                            <br />
                            <span className={styles.muted}>{typeName(t, item.type)}</span>
                          </>
                        )}
                        {!item.supported && <span className={styles.tag}>{t.list.unsupported}</span>}
                      </th>
                      <td>
                        <StatePill status={item.status} />
                        <br />
                        <RiskLabel executionClass={item.executionClass} />
                      </td>
                      <td>{scheduleWords(t, item.schedule)}</td>
                      <td>{item.nextDue ? moment(item.nextDue, language) : '—'}</td>
                      <td>{item.lastRun ? <RunPill status={item.lastRun.status} simulated={item.lastRun.simulated} /> : t.detail.neverRun}
                        {item.lastRun && (
                          <>
                            <br />
                            <span className={styles.muted}>{moment(item.lastRun.startedAt, language)}</span>
                          </>
                        )}
                      </td>
                      <td>{item.owner?.email ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(page) => onChange({ page })} />
        </>
      )}
    </div>
  )
}

// ---- the runs ------------------------------------------------------------------------------------------------------------------------------

function RunsTab({ config, filters, onChange, onReset }: { config: CenterConfig; filters: Filters; onChange: (patch: Partial<Filters>) => void; onReset: () => void }) {
  const t = useCenterText()
  const language = useCenterLanguage()
  const reference = /^(RUN|AUT)-[A-Z0-9-]{0,8}$/i.test(filters.q) ? filters.q.toUpperCase() : ''
  const query = { status: filters.status, type: filters.type, trigger: filters.trigger, from: filters.from, to: filters.to, automation: filters.automation, q: reference, page: filters.page }
  const list = useResource((signal) => automationCenter.runs(query, signal), [JSON.stringify(query)])
  const dirty = JSON.stringify({ ...filters, page: 1 }) !== JSON.stringify(DEFAULT_FILTERS)
  const any = { value: '', label: t.filters.any }
  return (
    <div className={styles.results}>
      <section className={styles.filters} aria-label={t.filters.title}>
        <h2 className={styles.panelTitle}>{t.filters.title}</h2>
        <div className={styles.filterGrid}>
          <SelectField label={t.filters.status} value={filters.status} onChange={(event) => onChange({ status: event.target.value })} options={[any, ...RUN_STATUSES.map((status) => ({ value: status, label: word(t.runStatus, status) }))]} />
          <SelectField label={t.filters.type} value={filters.type} onChange={(event) => onChange({ type: event.target.value })} options={[any, ...config.types.map((type) => ({ value: type.id, label: typeName(t, type.id) }))]} />
          <SelectField label={t.filters.trigger} value={filters.trigger} onChange={(event) => onChange({ trigger: event.target.value })} options={[any, ...TRIGGERS.map((trigger) => ({ value: trigger, label: word(t.trigger, trigger) }))]} />
          <TextField label={t.filters.from} type="date" value={filters.from} onChange={(event) => onChange({ from: event.target.value })} />
          <TextField label={t.filters.to} type="date" value={filters.to} onChange={(event) => onChange({ to: event.target.value })} />
          <TextField label={t.filters.runSearch} hint={t.filters.runSearchHint} value={filters.q} onChange={(event) => onChange({ q: event.target.value })} maxLength={12} autoComplete="off" type="search" />
        </div>
        {dirty && (
          <div className={styles.filterFoot}>
            {filters.automation && <span className={styles.tag}>{filters.automation}</span>}
            <AdminButton variant="text" type="button" onClick={onReset}>
              {t.filters.reset}
            </AdminButton>
          </div>
        )}
      </section>
      {list.loading && <LoadingState label={t.loading} />}
      {list.error !== null && !list.data && <Failure error={list.error} onRetry={list.reload} />}
      {list.data && (
        <>
          <p className={styles.muted} role="status">
            {fill(t.runsList.count, { count: list.data.total })}
          </p>
          {list.data.items.length === 0 ? (
            <EmptyState icon="info" title={t.runsList.empty} />
          ) : (
            <div className={styles.tableScroll} tabIndex={0} role="group" aria-label={t.runsList.caption}>
              <table>
                <caption className={styles.srOnly}>{t.runsList.caption}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t.runsList.columns.run}</th>
                    <th scope="col">{t.runsList.columns.automation}</th>
                    <th scope="col">{t.runsList.columns.status}</th>
                    <th scope="col">{t.runsList.columns.trigger}</th>
                    <th scope="col">{t.runsList.columns.started}</th>
                    <th scope="col">{t.runsList.columns.duration}</th>
                    <th scope="col">{t.runsList.columns.findings}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((run) => (
                    <tr key={run.reference}>
                      <th scope="row">
                        <Link to={`/automation-center/runs/${run.reference}`} aria-label={fill(t.runsList.open, { reference: run.reference })}>
                          {run.reference}
                        </Link>
                      </th>
                      <td>
                        {run.automation ? <Link to={`/automation-center/${run.automation.reference}`}>{run.automation.label ?? run.automation.reference}</Link> : '—'}
                        <br />
                        <span className={styles.muted}>{typeName(t, run.type)}</span>
                      </td>
                      <td>
                        <RunPill status={run.status} simulated={run.simulated} />
                        {run.reason && (
                          <>
                            <br />
                            <span className={styles.muted}>{word(t.reasons, run.reason)}</span>
                          </>
                        )}
                      </td>
                      <td>{word(t.trigger, run.trigger)}</td>
                      <td>{moment(run.startedAt, language)}</td>
                      <td>{durationWords(t, run.durationMs, language)}</td>
                      <td>{run.findings ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(page) => onChange({ page })} />
        </>
      )}
    </div>
  )
}

// ---- what waits for an approval -------------------------------------------------------------------------------------------------------------

function ApprovalsTab() {
  const t = useCenterText()
  const waiting = useResource((signal) => automationCenter.list({ status: 'awaiting_approval' }, signal), [])
  const overview = useResource((signal) => automationCenter.overview(signal), [])
  return (
    <div className={styles.results}>
      <section className={own.panel} aria-labelledby="approvals-automations">
        <h2 id="approvals-automations" className={styles.panelTitle}>
          {t.approvals.automationsTitle}
        </h2>
        <p className={styles.muted}>{t.approvals.automationsLead}</p>
        {waiting.loading && <LoadingState label={t.loading} />}
        {waiting.error !== null && !waiting.data && <Failure error={waiting.error} onRetry={waiting.reload} />}
        {waiting.data &&
          (waiting.data.items.length === 0 ? (
            <p>{t.approvals.automationsEmpty}</p>
          ) : (
            <ul className={own.lines}>
              {waiting.data.items.map((item) => (
                <AutomationLine key={item.reference} item={item} show="updated" />
              ))}
            </ul>
          ))}
      </section>
      <section className={own.panel} aria-labelledby="approvals-proposals">
        <h2 id="approvals-proposals" className={styles.panelTitle}>
          {t.approvals.proposalsTitle}
        </h2>
        <p className={styles.muted}>{t.approvals.proposalsLead}</p>
        {overview.data && <p>{fill(t.approvals.proposals, { count: overview.data.pendingApprovals.proposals })}</p>}
        <p>
          <AdminButton variant="secondary" to="/automation">
            {t.approvals.proposalsOpen}
          </AdminButton>
        </p>
      </section>
    </div>
  )
}

// ---- what it can do ----------------------------------------------------------------------------------------------------------------------

function CatalogTab({ config }: { config: CenterConfig }) {
  const t = useCenterText()
  const groups = ['business', 'analytics', 'reminder', 'proposal'] as const
  return (
    <div className={styles.results}>
      <section aria-labelledby="center-catalog-title">
        <h2 id="center-catalog-title" className={styles.panelTitle}>
          {t.catalog.title}
        </h2>
        <p className={styles.muted}>{t.catalog.lead}</p>
        {groups.map((group) => (
          <section key={group} aria-labelledby={`center-group-${group}`}>
            <h3 id={`center-group-${group}`} className={own.groupTitle}>
              {t.categories[group]}
            </h3>
            <div className={styles.cards}>
              {config.types
                .filter((type) => type.category === group)
                .map((type) => (
                  <article key={type.id} className={styles.card}>
                    <h4 className={styles.cardTitle}>{typeName(t, type.id)}</h4>
                    <p>{typeSummary(t, type.id)}</p>
                    <p>
                      <RiskLabel executionClass={type.executionClass} />
                    </p>
                    <p className={styles.muted}>{t.classes[type.executionClass].risk}</p>
                    <dl className={styles.facts}>
                      <div>
                        <dt>{t.catalog.permission}</dt>
                        <dd>
                          {word(t.permissions, type.permission)}
                        </dd>
                      </div>
                      <div>
                        <dt>{t.catalog.requires}</dt>
                        <dd>{t.requires[type.requires ?? 'none']}</dd>
                      </div>
                      <div>
                        <dt>{t.catalog.params}</dt>
                        <dd>{Object.keys(type.params).length === 0 ? t.catalog.noParams : Object.entries(type.params).map(([name, spec]) => paramLabel(t, name, spec)).join(', ')}</dd>
                      </div>
                    </dl>
                    {config.canManage &&
                      (type.permitted ? (
                        <p>
                          <AdminButton variant="secondary" to={`/automation-center/new?type=${type.id}`} aria-label={`${t.catalog.create}: ${typeName(t, type.id)}`}>
                            {t.catalog.create}
                          </AdminButton>
                        </p>
                      ) : (
                        <p className={styles.muted}>{t.catalog.notPermitted}</p>
                      ))}
                  </article>
                ))}
            </div>
          </section>
        ))}
      </section>
      <section aria-labelledby="center-unsupported-title">
        <h2 id="center-unsupported-title" className={styles.panelTitle}>
          {t.catalog.unsupportedTitle}
        </h2>
        <p className={styles.muted}>{t.catalog.unsupportedLead}</p>
        <ul className={styles.plainList}>
          {config.unsupported.map((code) => (
            <li key={code}>{word(t.unsupported, code)}</li>
          ))}
        </ul>
      </section>
    </div>
  )
}
