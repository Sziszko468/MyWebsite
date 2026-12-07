/**
 * What a run may keep (PROMPT 41). A check returns codes, counts, public references, dates and administration paths; this keeps exactly those, each in its expected shape, and drops
 * anything else, so a mistake in a check cannot put a name, an e-mail address, a message, a note or a secret into the history. The run's stored outcome is always this, never
 * the check's raw return.
 */

export type Outcome = 'findings' | 'nothing_found' | 'insufficient_data' | 'unavailable' | 'proposals_created' | 'would_propose'

export interface Item {
  kind: string
  reference: string | null
  date: string | null
  severity: 'high' | 'medium' | 'low' | null
  /** A page of the administration, relative to `/admin`. */
  path: string | null
  value: number | null
  /** A public page of the website (a starting point), never an address with a query. */
  page: string | null
}

export interface CheckResult {
  outcome: Outcome
  /** For `unavailable` and `insufficient_data`: why, as a code. */
  reason: string | null
  items: Item[]
  /** Numbers and codes that describe the run (a window, a threshold, a count). */
  facts: Record<string, number | string | boolean | null>
}

export const MAX_ITEMS = 50

const CODE = /^[a-z][a-z0-9_]{1,59}$/
const REFERENCE = /^[A-Z]{1,5}-[A-Z0-9-]{3,40}$/
const DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z)?$/
const PUBLIC_PAGE = /^\/[a-z0-9-]+(\/[a-z0-9-]+){0,3}$/
const PATH = /^\/[a-z0-9-]+(\/[A-Za-z0-9-]+){0,4}(\?[a-z]+=[a-z0-9_-]+)?$/
const OUTCOMES: readonly Outcome[] = ['findings', 'nothing_found', 'insufficient_data', 'unavailable', 'proposals_created', 'would_propose']

const code = (value: unknown): string | null => (typeof value === 'string' && CODE.test(value) ? value : null)
const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) / 100 : null)

export function redact(result: CheckResult): CheckResult {
  const items: Item[] = []
  for (const item of Array.isArray(result.items) ? result.items.slice(0, MAX_ITEMS) : []) {
    const kind = code(item?.kind)
    if (!kind) continue
    items.push({
      kind,
      reference: typeof item.reference === 'string' && REFERENCE.test(item.reference) ? item.reference : null,
      date: typeof item.date === 'string' && DATE.test(item.date) ? item.date : null,
      severity: item.severity === 'high' || item.severity === 'medium' || item.severity === 'low' ? item.severity : null,
      path: typeof item.path === 'string' && PATH.test(item.path) ? item.path : null,
      value: finite(item.value),
      page: typeof item.page === 'string' && PUBLIC_PAGE.test(item.page) ? item.page : null,
    })
  }
  const facts: CheckResult['facts'] = {}
  for (const [key, value] of Object.entries(result.facts ?? {}).slice(0, 30)) {
    if (!CODE.test(key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`))) continue
    if (typeof value === 'boolean' || value === null) facts[key] = value
    else if (typeof value === 'number') facts[key] = finite(value)
    else if (typeof value === 'string') facts[key] = code(value) ?? (DATE.test(value) ? value : null)
  }
  return {
    outcome: OUTCOMES.includes(result.outcome) ? result.outcome : 'unavailable',
    reason: result.reason === null ? null : code(result.reason),
    items,
    facts,
  }
}
