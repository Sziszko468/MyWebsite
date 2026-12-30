import { bucketsOf, type Span } from './period.ts'
import { emptySection, flow, snapshot, unavailable, type Section, type Series } from './model.ts'
import type { Ctx } from './quotes.ts'

/**
 * The Automation Center in the business analytics (PROMPT 41): what is configured and what the automations did, counted from the stored automations and runs only. A preview
 * is not a run, and a proposal an automation made is counted as a proposal, never as a completed action (whether it was approved is the proposal's own story, PROMPT 33).
 * Before the first automation existed there is nothing to count: the figures say so instead of showing a zero. Nothing here estimates time saved or any business result.
 */

interface Counts {
  completed: number
  failed: number
  skipped: number
  proposals: number
  previews: number
}

const REAL = 'r.simulated = 0'
const sql = { real: REAL }

function countsIn(ctx: Ctx, span: Span): Counts {
  const row = ctx.db.get<Counts>(
    `SELECT COALESCE(SUM(CASE WHEN ${sql.real} AND r.status = 'completed' THEN 1 ELSE 0 END), 0) AS completed,
            COALESCE(SUM(CASE WHEN ${sql.real} AND r.status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
            COALESCE(SUM(CASE WHEN ${sql.real} AND r.status = 'skipped' THEN 1 ELSE 0 END), 0) AS skipped,
            COALESCE(SUM(CASE WHEN ${sql.real} THEN COALESCE(r.proposals, 0) ELSE 0 END), 0) AS proposals,
            COALESCE(SUM(CASE WHEN r.simulated = 1 THEN 1 ELSE 0 END), 0) AS previews
       FROM automation_runs r WHERE r.started_at >= ? AND r.started_at < ?`,
    [span.fromUtc, span.toUtc],
  )
  return row ?? { completed: 0, failed: 0, skipped: 0, proposals: 0, previews: 0 }
}

const METRICS = ['automationsConfigured', 'automationsActive', 'automationRunsCompleted', 'automationRunsFailed', 'automationRunsSkipped', 'automationProposals', 'automationPendingApprovals', 'automationAverageDurationMs']

export function automationSection(ctx: Ctx): Section {
  const section = emptySection('automation')
  const first = ctx.db.get<{ at: string | null }>('SELECT MIN(created_at) AS at FROM automations')?.at ?? null
  const gap = first === null ? 'no_automations_yet' : first >= ctx.period.toUtc ? 'before_first_automation' : null
  if (gap) {
    section.metrics.push(...METRICS.map((id) => unavailable(id, gap)))
    section.limitations.push(gap, 'no_benefit_estimates')
    return section
  }
  // The comparison is honest only when automations existed for the whole previous period.
  const previous = ctx.period.previous && first !== null && first <= ctx.period.previous.fromUtc ? ctx.period.previous : null
  const now = countsIn(ctx, ctx.period)
  const before = previous ? countsIn(ctx, previous) : null
  const configured = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM automations WHERE status <> 'cancelled'")?.n ?? 0
  const active = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM automations WHERE status = 'active'")?.n ?? 0
  const pending = (ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM automations WHERE status = 'awaiting_approval'")?.n ?? 0) + (ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM ai_actions WHERE status = 'awaiting_approval'")?.n ?? 0)
  const duration = ctx.db.get<{ average: number | null; n: number }>(
    `SELECT AVG(r.duration_ms) AS average, COUNT(*) AS n FROM automation_runs r WHERE ${sql.real} AND r.status IN ('completed', 'failed') AND r.duration_ms IS NOT NULL AND r.started_at >= ? AND r.started_at < ?`,
    [ctx.period.fromUtc, ctx.period.toUtc],
  )
  section.metrics.push(
    snapshot('automationsConfigured', 'actual', configured, '/automation-center?tab=automations'),
    snapshot('automationsActive', 'actual', active, '/automation-center?tab=automations&status=active'),
    flow('automationRunsCompleted', 'actual', now.completed, before?.completed ?? null, '/automation-center?tab=runs&status=completed'),
    flow('automationRunsFailed', 'actual', now.failed, before?.failed ?? null, '/automation-center?tab=runs&status=failed'),
    flow('automationRunsSkipped', 'actual', now.skipped, before?.skipped ?? null, '/automation-center?tab=runs&status=skipped'),
    flow('automationProposals', 'actual', now.proposals, before?.proposals ?? null),
    snapshot('automationPendingApprovals', 'actual', pending, '/automation-center?tab=approvals'),
    duration && duration.n > 0 && duration.average !== null ? { ...flow('automationAverageDurationMs', 'derived', Math.round(duration.average), null), comparison: 'none' as const } : unavailable('automationAverageDurationMs', 'no_runs'),
  )
  section.series.push(runSeries(ctx))
  const byType = ctx.db.all<{ type: string; runs: number; completed: number; failed: number; skipped: number; average: number | null }>(
    `SELECT r.type AS type, COUNT(*) AS runs, SUM(CASE WHEN r.status = 'completed' THEN 1 ELSE 0 END) AS completed, SUM(CASE WHEN r.status = 'failed' THEN 1 ELSE 0 END) AS failed,
            SUM(CASE WHEN r.status = 'skipped' THEN 1 ELSE 0 END) AS skipped, AVG(r.duration_ms) AS average
       FROM automation_runs r WHERE ${sql.real} AND r.started_at >= ? AND r.started_at < ? GROUP BY r.type ORDER BY runs DESC, r.type LIMIT 50`,
    [ctx.period.fromUtc, ctx.period.toUtc],
  )
  section.distributions.push({ id: 'automationRunsByType', total: byType.reduce((sum, row) => sum + row.runs, 0), items: byType.map((row) => ({ key: row.type, value: row.runs })) })
  section.tables.push({ id: 'automationTypeActivity', columns: ['type', 'runs', 'completed', 'failed', 'skipped', 'averageDurationMs'], rows: byType.map((row) => [row.type, row.runs, row.completed, row.failed, row.skipped, row.average === null ? null : Math.round(row.average)]) })
  section.limitations.push('real_runs_only', 'proposal_is_not_action', 'no_benefit_estimates', 'scheduled_runs_need_evaluation')
  return section
}

function runSeries(ctx: Ctx): Series {
  const { granularity, buckets } = bucketsOf(ctx.period, ctx.period.zone)
  const rows = ctx.db.all<{ at: string }>(`SELECT r.started_at AS at FROM automation_runs r WHERE ${sql.real} AND r.started_at >= ? AND r.started_at < ? ORDER BY r.started_at`, [ctx.period.fromUtc, ctx.period.toUtc])
  let at = 0
  const points = buckets.map((bucket) => {
    let value = 0
    while (at < rows.length && rows[at]!.at < bucket.toUtc) {
      if (rows[at]!.at >= bucket.fromUtc) value += 1
      at += 1
    }
    return { key: bucket.key, from: bucket.from, to: bucket.to, value }
  })
  return { id: 'automationRunsSeries', granularity, unit: 'count', points }
}
