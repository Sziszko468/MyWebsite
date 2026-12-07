import { useState, type FormEvent } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { automationCenter, type AutomationDetail, type CenterConfig, type ScheduleKind, type TypeEntry } from '../api/automationCenter'
import { AdminButton } from '../components/AdminButton'
import { Fieldset, SelectField, TextField } from '../components/form'
import { PageHeader } from '../components/layout'
import { EmptyState, LoadingState } from '../components/states'
import { useResource } from '../hooks/useResource'
import { Notice } from '../automation/Parts'
import { AUTOMATION_REFERENCE, errorWords, fieldErrors, fill, paramHint, paramLabel, typeName, typeSummary } from '../automationCenter/model'
import { Failure, RiskLabel } from '../automationCenter/Parts'
import { CenterTextProvider, LanguagePicker, useCenterText } from '../automationCenter/text'
import styles from '../styles/automation.module.scss'
import own from '../styles/automationCenter.module.scss'

/**
 * `/admin/automation-center/new` and `/admin/automation-center/:reference/edit` (PROMPT 41): the configuration of one automation. The type is one of the list; its settings are the
 * few the type has, each within its bounds; the schedule is a time of day (every day or one weekday) in the business time zone. The server checks all of it again and answers by
 * field. Saving a change is a new version, which withdraws an approval of the old one.
 */

export function AutomationEditPage() {
  return (
    <CenterTextProvider>
      <Screen />
    </CenterTextProvider>
  )
}

function Screen() {
  const t = useCenterText()
  const { reference } = useParams()
  const editing = reference !== undefined
  const valid = !editing || AUTOMATION_REFERENCE.test(reference)
  const config = useResource((signal) => automationCenter.config(signal), [])
  const current = useResource((signal) => (editing && valid ? automationCenter.detail(reference, signal) : Promise.resolve(null)), [reference])
  const back = editing && valid ? { to: `/automation-center/${reference}`, label: reference } : { to: '/automation-center?tab=automations', label: t.detail.back }
  return (
    <>
      <PageHeader title={editing ? t.form.editTitle : t.form.createTitle} back={back} actions={<LanguagePicker />} />
      {!valid && <EmptyState icon="alert" title={t.detail.notFound} />}
      {valid && (config.loading || current.loading) && <LoadingState label={t.loading} />}
      {valid && config.error !== null && !config.data && <Failure error={config.error} onRetry={config.reload} />}
      {valid && current.error !== null && !current.data && <Failure error={current.error} onRetry={current.reload} />}
      {valid && config.data && !current.loading && (!editing || current.data) && <Form config={config.data} current={current.data} />}
    </>
  )
}

interface Draft {
  type: string
  label: string
  params: Record<string, string>
  kind: ScheduleKind
  time: string
  weekday: string
}

const draftOf = (type: TypeEntry | undefined, current: AutomationDetail | null): Draft => ({
  type: current?.type ?? type?.id ?? '',
  label: current?.label ?? '',
  params: Object.fromEntries(Object.entries(type?.params ?? {}).map(([name, spec]) => [name, String(current?.params[name] ?? spec.default)])),
  kind: current?.schedule.kind ?? 'none',
  time: current?.schedule.time ?? '08:00',
  weekday: String(current?.schedule.weekday ?? 1),
})

function Form({ config, current }: { config: CenterConfig; current: AutomationDetail | null }) {
  const t = useCenterText()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const choices = config.types.filter((type) => type.permitted)
  const first = current ? config.types.find((type) => type.id === current.type) : (choices.find((type) => type.id === params.get('type')) ?? choices[0])
  const [draft, setDraft] = useState<Draft>(() => draftOf(first, current))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const type = config.types.find((entry) => entry.id === draft.type)

  // A different type has different settings: start them from its defaults (a saved automation's type cannot change).
  const chooseType = (id: string) => {
    const next = config.types.find((entry) => entry.id === id)
    setDraft((previous) => ({ ...previous, type: id, params: draftOf(next, null).params, kind: next?.schedulable ? previous.kind : 'none' }))
  }

  if (!config.canManage || (!current && choices.length === 0)) return <EmptyState icon="alert" title={t.errors.forbidden} />
  if (!type) return <EmptyState icon="alert" title={t.list.unsupported} />

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setSaving(true)
    setErrors({})
    setProblem(null)
    const body = {
      label: draft.label.trim() === '' ? null : draft.label.trim(),
      params: Object.fromEntries(Object.entries(type.params).map(([name, spec]) => [name, spec.kind === 'int' ? Number(draft.params[name]) : (draft.params[name] ?? spec.default)])),
      schedule: draft.kind === 'none' ? { kind: 'none' as const } : { kind: draft.kind, time: draft.time, weekday: draft.kind === 'weekly' ? Number(draft.weekday) : null },
    }
    try {
      const saved = current ? await automationCenter.edit(current.reference, { ...body, version: current.version }) : await automationCenter.create({ ...body, type: type.id })
      navigate(`/automation-center/${saved.reference}`, { state: { message: current ? fill(t.form.saved, { version: saved.version }) : t.form.created } })
    } catch (error) {
      const fields = fieldErrors(t, error)
      setErrors(fields)
      setProblem(Object.keys(fields).length > 0 ? null : errorWords(t, error))
      setSaving(false)
    }
  }

  const fieldError = (name: string) => errors[name] ?? null
  return (
    <form className={own.form} onSubmit={(event) => void submit(event)} noValidate>
      {problem && (
        <p className={styles.problem} role="alert">
          {problem}
        </p>
      )}
      {current ? (
        <div className={styles.block}>
          <h2 className={styles.blockTitle}>{typeName(t, type.id)}</h2>
          <p className={styles.muted}>{typeSummary(t, type.id)}</p>
          <p>
            <RiskLabel executionClass={type.executionClass} />
          </p>
          <Notice tone="info">{t.form.newVersion}</Notice>
        </div>
      ) : (
        <div className={styles.block}>
          <SelectField label={t.form.type} value={draft.type} error={fieldError('type')} onChange={(event) => chooseType(event.target.value)} options={choices.map((entry) => ({ value: entry.id, label: typeName(t, entry.id) }))} />
          <p className={styles.muted}>{typeSummary(t, type.id)}</p>
          <p>
            <RiskLabel executionClass={type.executionClass} />
          </p>
          <p className={styles.muted}>{t.classes[type.executionClass].risk}</p>
        </div>
      )}
      <TextField label={t.form.label} hint={t.form.labelHint} value={draft.label} error={fieldError('label')} maxLength={80} autoComplete="off" onChange={(event) => setDraft({ ...draft, label: event.target.value })} />
      {Object.keys(type.params).length > 0 && (
        <Fieldset legend={t.catalog.params}>
          <div className={own.formGrid}>
            {Object.entries(type.params).map(([name, spec]) =>
              spec.kind === 'int' ? (
                <TextField key={name} label={paramLabel(t, name, spec)} hint={paramHint(t, name, spec)} type="number" inputMode="numeric" min={spec.min} max={spec.max} step={1} required value={draft.params[name] ?? ''} error={fieldError(`params.${name}`)} onChange={(event) => setDraft({ ...draft, params: { ...draft.params, [name]: event.target.value } })} />
              ) : (
                <SelectField key={name} label={paramLabel(t, name, spec)} hint={paramHint(t, name, spec)} value={draft.params[name] ?? spec.default} error={fieldError(`params.${name}`)} onChange={(event) => setDraft({ ...draft, params: { ...draft.params, [name]: event.target.value } })} options={spec.options.map((option) => ({ value: option, label: fill(t.params.choice, { value: option }) }))} />
              ),
            )}
          </div>
        </Fieldset>
      )}
      {type.schedulable && (
        <Fieldset legend={t.form.schedule}>
          <p className={styles.muted}>
            {t.form.scheduleHint} {fill(t.scheduling.zone, { zone: config.zone })}
          </p>
          <div className={own.formGrid}>
            <SelectField label={t.form.schedule} value={draft.kind} error={fieldError('schedule.kind') ?? fieldError('schedule')} onChange={(event) => setDraft({ ...draft, kind: event.target.value as ScheduleKind })} options={(['none', 'daily', 'weekly'] as const).map((kind) => ({ value: kind, label: t.form.kinds[kind] }))} />
            {draft.kind !== 'none' && <TextField label={t.form.time} type="time" required value={draft.time} error={fieldError('schedule.time')} onChange={(event) => setDraft({ ...draft, time: event.target.value.slice(0, 5) })} />}
            {draft.kind === 'weekly' && <SelectField label={t.form.weekday} value={draft.weekday} error={fieldError('schedule.weekday')} onChange={(event) => setDraft({ ...draft, weekday: event.target.value })} options={t.weekdayNames.map((day, index) => ({ value: String(index + 1), label: day }))} />}
          </div>
        </Fieldset>
      )}
      <div className={styles.buttons}>
        <AdminButton variant="primary" type="submit" loading={saving} loadingLabel={t.form.saving} disabled={saving}>
          {current ? t.form.save : t.form.create}
        </AdminButton>
        <AdminButton variant="secondary" to={current ? `/automation-center/${current.reference}` : '/automation-center?tab=automations'}>
          {t.form.cancel}
        </AdminButton>
      </div>
    </form>
  )
}
