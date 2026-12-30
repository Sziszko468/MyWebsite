import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppContext } from '../src/context.ts'
import { Database } from '../src/db/database.ts'
import { MIGRATIONS_DIRECTORY, migrate } from '../src/db/migrate.ts'
import { CHECKS, type CheckCtx } from '../src/modules/automation/checks.ts'
import { evaluateDue, INTERRUPTED_AFTER_MS, MAX_RUNS_PER_EVALUATION, recoverInterrupted, runAutomation, TIME_LIMIT_MS } from '../src/modules/automation/engine.ts'
import { acquireEvaluationLock, EVALUATION_LEASE_MS, holdsEvaluationLock, releaseEvaluationLock, renewEvaluationLock } from '../src/modules/automation/lock.ts'
import type { CheckResult } from '../src/modules/automation/redact.ts'
import { latestSlot } from '../src/modules/automation/schedule.ts'
import { runMaintenance } from '../src/modules/system/maintenance.ts'
import { startServer, TestClock, type TestServer } from './helpers.ts'

/**
 * TASK 44: the evaluation lock across processes. "One evaluation at a time" used to be a variable in the memory of one process; the operator's `cli.ts maintenance` is a second process on
 * the same database file, so it is now a lease in the database. What these tests hold it to: two independent contexts (own connection, own clock) on one file never both hold it; the
 * refusal is `already_evaluating`, not `already_running`; the holder releases it after success and after an unexpected error, and nobody else's token releases it; a lock a crashed holder
 * left behind is available once its lease is over, and never before; an evaluation that has lost it starts nothing more, keeps what it did, and cannot release the lock of the one that took
 * over; and a slot is never run twice. The last group uses a REAL second process (the command line tool), not two calls in one module.
 */

vi.setConfig({ testTimeout: 90_000 })

const DAY = 86_400_000
const MINUTE = 60_000
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CLI = join(ROOT, 'server', 'src', 'cli.ts')
const checks = CHECKS as Record<string, (ctx: CheckCtx) => CheckResult>

const folders: string[] = []
const closers: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})
const folder = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'cc-lock-'))
  folders.push(directory)
  return directory
}

const lockRow = (db: Database) => db.get<{ id: number; token: string; acquired_at: string; expires_at: string }>('SELECT * FROM automation_evaluation_lock')
const iso = (ms: number) => new Date(ms).toISOString()

// ---- independent contexts on one database file, without a server --------------------------------------------------------------------------------

interface Context {
  app: AppContext
  clock: TestClock
  db: Database
  warnings: string[]
}

/** A context of its own (own connection, own clock) on the file: all the lock needs from an application. */
function contextOn(path: string, start?: number): Context {
  const db = new Database(path)
  const clock = new TestClock(start)
  const warnings: string[] = []
  const app = { db, clock, log: { warn: (message: string) => void warnings.push(message), info: () => {}, error: () => {}, debug: () => {} } } as unknown as AppContext
  closers.push(() => db.close())
  return { app, clock, db, warnings }
}

function twoContexts(): { one: Context; two: Context } {
  const path = join(folder(), 'lock.sqlite')
  const first = new Database(path)
  migrate(first, new TestClock())
  first.close()
  return { one: contextOn(path), two: contextOn(path) }
}

describe('the evaluation lock (TASK 44, migration 0023)', () => {
  it('is taken by one context: its token is stored with a lease of ten minutes on the context\'s own clock', () => {
    const { one } = twoContexts()
    expect(lockRow(one.db)).toBeUndefined()
    const token = acquireEvaluationLock(one.app)
    expect(token).toMatch(/^[A-Za-z0-9_-]{20,}$/)
    expect(lockRow(one.db)).toEqual({ id: 1, token, acquired_at: one.clock.now().toISOString(), expires_at: iso(one.clock.now().getTime() + EVALUATION_LEASE_MS) })
    expect(holdsEvaluationLock(one.app, token!)).toBe(true)
  })

  it('refuses a second context on the same file while the first holds an unexpired lock, and never changes the row', () => {
    const { one, two } = twoContexts()
    const token = acquireEvaluationLock(one.app)!
    const before = lockRow(two.db)
    expect(acquireEvaluationLock(two.app)).toBeNull()
    expect(lockRow(two.db)).toEqual(before)
    expect(holdsEvaluationLock(two.app, token)).toBe(true)
    // The refused context did not take anything, so the holder still holds it.
    expect(holdsEvaluationLock(one.app, token)).toBe(true)
  })

  it('gives every acquisition its own token', () => {
    const { one, two } = twoContexts()
    const tokens = new Set<string>()
    for (let round = 0; round < 20; round += 1) {
      const context = round % 2 === 0 ? one : two
      const token = acquireEvaluationLock(context.app)!
      tokens.add(token)
      expect(releaseEvaluationLock(context.app, token)).toBe(true)
    }
    expect(tokens.size).toBe(20)
  })

  it('is released only by the token that holds it: another token, and a context that was refused, release nothing', () => {
    const { one, two } = twoContexts()
    const token = acquireEvaluationLock(one.app)!
    const before = lockRow(one.db)
    expect(releaseEvaluationLock(two.app, 'a-token-that-is-not-the-holders')).toBe(false)
    expect(releaseEvaluationLock(two.app, token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'))).toBe(false)
    expect(lockRow(one.db)).toEqual(before)
    // The right token, even from another context's connection, releases it (it is the token that proves ownership), and then it is free.
    expect(releaseEvaluationLock(one.app, token)).toBe(true)
    expect(lockRow(one.db)).toBeUndefined()
    expect(releaseEvaluationLock(one.app, token)).toBe(false)
    expect(acquireEvaluationLock(two.app)).not.toBeNull()
  })

  it('cannot be taken while its lease lasts, not even a millisecond before it ends, and is free for anyone once it is over', () => {
    const { one, two } = twoContexts()
    const token = acquireEvaluationLock(one.app)!
    const expiresAt = Date.parse(lockRow(one.db)!.expires_at)
    two.clock.advance(expiresAt - two.clock.now().getTime() - 1)
    expect(acquireEvaluationLock(two.app)).toBeNull()
    expect(lockRow(one.db)!.token).toBe(token)
    two.clock.advance(1)
    const recovered = acquireEvaluationLock(two.app)
    expect(recovered).not.toBeNull()
    expect(recovered).not.toBe(token)
    expect(lockRow(two.db)).toMatchObject({ token: recovered, acquired_at: two.clock.now().toISOString() })
    // The take-over is logged (without the token).
    expect(two.warnings.join(' ')).toMatch(/had expired and was taken over/)
  })

  it('is recovered from a holder that crashed: a lock nobody released frees itself when the lease is over, by the clock of the one who asks', () => {
    const path = join(folder(), 'crash.sqlite')
    const setup = new Database(path)
    migrate(setup, new TestClock())
    setup.close()
    const crashing = contextOn(path)
    const token = acquireEvaluationLock(crashing.app)!
    // The process is gone: its connection closes, the row stays.
    crashing.db.close()
    const afterRestart = contextOn(path, crashing.clock.now().getTime())
    expect(lockRow(afterRestart.db)!.token).toBe(token)
    expect(acquireEvaluationLock(afterRestart.app)).toBeNull()
    afterRestart.clock.advance(EVALUATION_LEASE_MS)
    expect(acquireEvaluationLock(afterRestart.app)).not.toBeNull()
  })

  it('renews the lease only for the holder, never shortens it, and does not give an expired lock back to its old holder', () => {
    const { one, two } = twoContexts()
    const token = acquireEvaluationLock(one.app)!
    const first = Date.parse(lockRow(one.db)!.expires_at)
    // The holder renews five minutes in: the lease now runs ten minutes from then.
    one.clock.advance(5 * MINUTE)
    expect(renewEvaluationLock(one.app, token)).toBe(true)
    expect(Date.parse(lockRow(one.db)!.expires_at)).toBe(first + 5 * MINUTE)
    // Another token cannot renew (and the row is untouched).
    const before = lockRow(one.db)
    expect(renewEvaluationLock(two.app, 'someone-elses-token-0123456789')).toBe(false)
    expect(lockRow(one.db)).toEqual(before)
    // A clock that stepped back never shortens the lease.
    one.clock.advance(-4 * MINUTE)
    expect(renewEvaluationLock(one.app, token)).toBe(true)
    expect(Date.parse(lockRow(one.db)!.expires_at)).toBe(first + 5 * MINUTE)
    // Once the lease is over the old holder's renewal fails, even when nobody has taken the lock: it is lost for good.
    one.clock.advance(first + 5 * MINUTE + 4 * MINUTE - one.clock.now().getTime())
    expect(renewEvaluationLock(one.app, token)).toBe(false)
    expect(holdsEvaluationLock(one.app, token)).toBe(false)
    two.clock.advance(one.clock.now().getTime() - two.clock.now().getTime())
    const newer = acquireEvaluationLock(two.app)!
    expect(renewEvaluationLock(one.app, token)).toBe(false)
    expect(holdsEvaluationLock(two.app, newer)).toBe(true)
  })

  it('keeps a lease that is long enough for the longest possible evaluation and for a crashed run to be recovered together with it', () => {
    // 20 runs of at most 5 seconds is what an evaluation can nominally take; the lease is renewed before every run, so it has to cover one run, and it covers the whole evaluation six times.
    expect(EVALUATION_LEASE_MS).toBeGreaterThanOrEqual(MAX_RUNS_PER_EVALUATION * TIME_LIMIT_MS * 6)
    // The same ten minutes after which a run left running is taken for a crash's.
    expect(EVALUATION_LEASE_MS).toBe(INTERRUPTED_AFTER_MS)
  })
})

// ---- migration 0023 ---------------------------------------------------------------------------------------------------------------------------

describe('migration 0023', () => {
  const NOW = '2026-11-03T10:00:00.000Z'
  const HASH = 'e'.repeat(64)

  it('adds the table to a database that already has automations, runs and waiting slots, changes nothing that was there, and starts it empty', () => {
    const directory = folder()
    for (const name of readdirSync(MIGRATIONS_DIRECTORY).filter((file) => file < '0023')) copyFileSync(join(MIGRATIONS_DIRECTORY, name), join(directory, name))
    const clock = new TestClock()
    const db = new Database(':memory:')
    closers.push(() => db.close())
    migrate(db, clock, directory)
    db.run(`INSERT INTO automations (id, reference, type, status, version, params_json, config_hash, schedule_kind, schedule_time, created_at, updated_at) VALUES ('AUT-OLD00001', 'AUT-OLD00001', 'overdue_tasks', 'active', 1, '{}', ?, 'daily', '08:00', ?, ?)`, [HASH, NOW, NOW])
    db.run(`INSERT INTO automation_runs (id, reference, automation_id, version, config_hash, type, trigger, simulated, slot, attempt, idempotency_key, status, started_at) VALUES ('old-run-1', 'RUN-OLD00001', 'AUT-OLD00001', 1, ?, 'overdue_tasks', 'schedule', 0, '2026-11-02T07:00:00.000Z', 1, 'schedule:old:1', 'completed', ?)`, [HASH, NOW])
    db.run('INSERT INTO automation_pending_slots (automation_id, slot, config_hash, deferred_at) VALUES (?, ?, ?, ?)', ['AUT-OLD00001', '2026-11-02T07:00:00.000Z', HASH, NOW])
    expect(db.get('SELECT name FROM sqlite_master WHERE name = ?', ['automation_evaluation_lock'])).toBeUndefined()
    const tables = ['automations', 'automation_runs', 'automation_events', 'automation_pending_slots', 'settings']
    const before = tables.map((table) => db.all(`SELECT * FROM ${table}`))
    expect(migrate(db, clock).filter((version) => version === 23)).toEqual([23])
    expect(tables.map((table) => db.all(`SELECT * FROM ${table}`))).toEqual(before)
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM automation_evaluation_lock')!.n).toBe(0)
    expect(migrate(db, clock)).toEqual([])
  })

  it('creates a fresh database with the constraints the lock relies on: one row, a real token, real times, and a lease that ends after it began', () => {
    const db = new Database(':memory:')
    closers.push(() => db.close())
    migrate(db, new TestClock())
    const insert = (id: number, token: string, acquired: string, expires: string) => db.run('INSERT INTO automation_evaluation_lock (id, token, acquired_at, expires_at) VALUES (?, ?, ?, ?)', [id, token, acquired, expires])
    const TOKEN = 'a-token-of-enough-length'
    expect(() => insert(2, TOKEN, NOW, '2026-11-03T10:10:00.000Z')).toThrow(/CHECK/)
    expect(() => insert(1, 'short', NOW, '2026-11-03T10:10:00.000Z')).toThrow(/CHECK/)
    expect(() => insert(1, TOKEN, 'yesterday', '2026-11-03T10:10:00.000Z')).toThrow(/CHECK/)
    expect(() => insert(1, TOKEN, NOW, 'later')).toThrow(/CHECK/)
    expect(() => insert(1, TOKEN, NOW, NOW)).toThrow(/CHECK/)
    insert(1, TOKEN, NOW, '2026-11-03T10:10:00.000Z')
    expect(() => insert(1, `${TOKEN}-2`, NOW, '2026-11-03T10:10:00.000Z')).toThrow(/UNIQUE|PRIMARY/)
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM automation_evaluation_lock')!.n).toBe(1)
  })
})

// ---- two application contexts on one database file, each a full server ------------------------------------------------------------------------

interface Shared {
  a: TestServer
  b: TestServer
  databasePath: string
  /** The references of the automations, in the order they were made (and are looked at). */
  references: string[]
  /** Closes the first server now (the test's cleanup then does not close it again). */
  closeA(): Promise<void>
}

/**
 * Two independent servers (own database connection, own clock, own application) on one file, and `automations` active daily automations. With `realTime` the clocks are the real time (a
 * second process, which has no test clock, must agree about when a lock ends) and the automations have been active for days, so their latest slot is due now; otherwise a day passes on
 * both clocks, so that a slot is due.
 */
async function shared(options: { automations?: number; realTime?: boolean } = {}): Promise<Shared> {
  const databasePath = join(folder(), 'automation.sqlite')
  const a = await startServer({ databasePath })
  let closedA = false
  const closeA = async () => {
    if (closedA) return
    closedA = true
    await a.close()
  }
  closers.push(closeA)
  if (options.realTime) a.clock.advance(Date.now() - a.clock.now().getTime())
  const admin = await a.signIn('admin', 'owner@site.test')
  const headers = { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf }
  expect((await a.api('/api/admin/booking-settings', { method: 'PUT', body: { timeZone: 'Europe/Budapest', slotStepMinutes: 60, bufferMinutes: 0, minNoticeHours: 12, horizonDays: 365 }, headers })).status).toBe(200)
  const references: string[] = []
  for (let index = 0; index < (options.automations ?? 1); index += 1) {
    const made = await a.api('/api/admin/automation-center/automations', { method: 'POST', body: { type: 'overdue_tasks', schedule: { kind: 'daily', time: '08:00' } }, headers })
    expect(made.status, made.text).toBe(201)
    expect((await a.api(`/api/admin/automation-center/automations/${made.json.data.reference}/activate`, { method: 'POST', body: { version: made.json.data.version }, headers })).status).toBe(200)
    references.push(made.json.data.reference)
  }
  if (options.realTime) a.db.run('UPDATE automations SET active_since = ?', [iso(a.clock.now().getTime() - 3 * DAY)])
  else a.clock.advance(DAY)
  const b = await startServer({ databasePath, seed: false })
  closers.push(() => b.close())
  b.clock.advance(a.clock.now().getTime() - b.clock.now().getTime())
  return { a, b, databasePath, references, closeA }
}

const slotNow = (s: TestServer) => latestSlot({ kind: 'daily', time: '08:00', weekday: null }, s.clock.now(), 'Europe/Budapest')!
const scheduleRuns = (s: TestServer) => s.db.all<{ automation_id: string; slot: string; attempt: number; status: string; idempotency_key: string; reason: string | null }>("SELECT automation_id, slot, attempt, status, idempotency_key, reason FROM automation_runs WHERE trigger = 'schedule' ORDER BY rowid")
const lastEvaluation = (s: TestServer) => s.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'automation.last_evaluation'")?.value ?? null

/** Runs an evaluation with `hook` called at the start of every check (the first call is the first scheduled run). Returns the result and how many checks ran. */
function evaluateWithHook(s: TestServer, hook: (call: number) => void) {
  const original = checks.overdue_tasks!
  let calls = 0
  checks.overdue_tasks = (ctx) => {
    hook(calls)
    calls += 1
    return original(ctx)
  }
  try {
    const result = evaluateDue(s.app.context, null)
    return { result, calls }
  } finally {
    checks.overdue_tasks = original
  }
}

/** A manual run (or a preview) that started a minute ago and is going; returns its id. */
function startManualRun(s: TestServer, reference: string, id = 'manual-going-1'): string {
  const row = s.db.get<any>('SELECT * FROM automations WHERE reference = ?', [reference])!
  s.db.run(
    `INSERT INTO automation_runs (id, reference, automation_id, version, config_hash, type, trigger, simulated, slot, attempt, idempotency_key, status, started_at)
     VALUES (?, ?, ?, ?, ?, ?, 'manual', 0, NULL, 1, ?, 'running', ?)`,
    [id, `RUN-${id.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(-8).padStart(8, '0')}`, row.id, row.version, row.config_hash, row.type, `manual:${id}`, iso(s.clock.now().getTime() - MINUTE)],
  )
  return id
}
const finishManualRun = (s: TestServer, id: string) => s.db.run("UPDATE automation_runs SET status = 'completed', finished_at = ? WHERE id = ?", [s.clock.now().toISOString(), id])

describe('evaluations of two application contexts that share a database file', () => {
  it('refuses a second evaluation while the first holds the lock, with the reason already_evaluating, and that is not the reason a busy automation gives', async () => {
    const { a, b, references } = await shared()
    const token = acquireEvaluationLock(a.app.context)!
    let refusal: unknown
    try {
      evaluateDue(b.app.context, null)
    } catch (error) {
      refusal = error
    }
    expect(refusal).toMatchObject({ status: 409, details: { reason: 'already_evaluating' } })
    // The refused evaluation touched nothing: no run, no last-checked time, and the holder's lock is still the holder's.
    expect(scheduleRuns(a)).toEqual([])
    expect(lastEvaluation(a)).toBeNull()
    expect(holdsEvaluationLock(a.app.context, token)).toBe(true)
    // A busy automation gives another reason.
    startManualRun(a, references[0]!)
    const row = a.db.get<any>('SELECT id FROM automations WHERE reference = ?', [references[0]])!
    let busy: unknown
    try {
      runAutomation(b.app.context, row.id, { trigger: 'schedule', simulated: false, idempotencyKey: 'schedule:other:1', slot: '2026-11-04T07:00:00.000Z', attempt: 1, requestedBy: null })
    } catch (error) {
      busy = error
    }
    expect(busy).toMatchObject({ status: 409, details: { reason: 'already_running' } })
  })

  it('releases the lock after a successful evaluation, so the other context can evaluate, and the second evaluation then has nothing left to run', async () => {
    const { a, b } = await shared()
    expect(evaluateDue(a.app.context, null)).toMatchObject({ ran: 1, failed: 0, lockLost: false })
    expect(lockRow(a.db)).toBeUndefined()
    expect(evaluateDue(b.app.context, null)).toMatchObject({ ran: 0, notDue: 1, lockLost: false })
    expect(scheduleRuns(a)).toHaveLength(1)
    expect(lockRow(b.db)).toBeUndefined()
  })

  it('releases the lock when the evaluation throws something unexpected, and the next evaluation works', async () => {
    const { a } = await shared()
    const db = a.app.context.db
    const spy = vi.spyOn(db, 'all').mockImplementationOnce(() => {
      throw new Error('a failure nobody expected')
    })
    try {
      expect(() => evaluateDue(a.app.context, null)).toThrow('a failure nobody expected')
    } finally {
      spy.mockRestore()
    }
    expect(lockRow(a.db)).toBeUndefined()
    expect(evaluateDue(a.app.context, null)).toMatchObject({ ran: 1 })
  })

  it('stops an evaluation that has lost its lease: what had run is kept as it ran, nothing more is started, the last-checked time is not written, and the result says so', async () => {
    const { a } = await shared({ automations: 2 })
    // After the first run the lease is over (an evaluation that stalled for longer than ten minutes).
    const { result, calls } = evaluateWithHook(a, (call) => {
      if (call === 0) a.clock.advance(EVALUATION_LEASE_MS + 1)
    })
    expect(calls).toBe(1)
    expect(result).toMatchObject({ scheduled: 2, ran: 1, failed: 0, skipped: 0, lockLost: true })
    const runs = scheduleRuns(a)
    expect(runs).toHaveLength(1)
    // The run that finished is a completed run, not a failed one, and it did not count as a failure of its automation.
    expect(runs[0]).toMatchObject({ status: 'completed', attempt: 1 })
    expect(a.db.all<any>('SELECT consecutive_failures FROM automations').map((row) => row.consecutive_failures)).toEqual([0, 0])
    expect(lastEvaluation(a)).toBeNull()
    expect(lockRow(a.db)).toBeUndefined()
    // The next evaluation runs the other automation's slot, once.
    expect(evaluateDue(a.app.context, null)).toMatchObject({ ran: 1, lockLost: false })
    expect(scheduleRuns(a)).toHaveLength(2)
  })

  it('renews the lease before every run, so an evaluation whose runs together last longer than one lease keeps its lock as long as each run fits in one', async () => {
    const { a } = await shared({ automations: 2 })
    // Each run takes six minutes (by the clock): twelve in all, more than the ten of one lease, but never more than ten since the last renewal.
    const { result, calls } = evaluateWithHook(a, () => a.clock.advance(6 * MINUTE))
    expect(calls).toBe(2)
    expect(result).toMatchObject({ ran: 2, failed: 0, lockLost: false })
    expect(lastEvaluation(a)).not.toBeNull()
    expect(lockRow(a.db)).toBeUndefined()
  })

  it('cannot release the lock of the evaluation that took over: it starts nothing more, and the newer owner\'s lock is still the newer owner\'s afterwards', async () => {
    const { a, b } = await shared({ automations: 2 })
    let newer = ''
    const { result } = evaluateWithHook(a, (call) => {
      if (call !== 0) return
      // a stalled: its lease is over, and the other context takes the lock while a is still in the middle of its evaluation.
      a.db.run("UPDATE automation_evaluation_lock SET acquired_at = '2000-01-01T00:00:00.000Z', expires_at = '2000-01-01T00:10:00.000Z'")
      newer = acquireEvaluationLock(b.app.context)!
      expect(newer).toBeTruthy()
    })
    expect(result).toMatchObject({ ran: 1, lockLost: true })
    expect(scheduleRuns(a)).toHaveLength(1)
    // a ended (its release found a token that is not its own) and the lock is still the newer evaluation's.
    expect(lockRow(a.db)!.token).toBe(newer)
    expect(holdsEvaluationLock(b.app.context, newer)).toBe(true)
    expect(lastEvaluation(a)).toBeNull()
    // And the newer evaluation's own release works.
    expect(releaseEvaluationLock(b.app.context, newer)).toBe(true)
    expect(lockRow(a.db)).toBeUndefined()
  })

  it('does not run a slot twice when a second evaluation takes over in the middle of the first: the slot has one run, and the one that was put off waits for the next evaluation', async () => {
    const { a, b, references } = await shared()
    // A slot is put off because a manual run of its automation is going; the next day another slot is due, so there are two: the waiting one and the latest.
    const manual = startManualRun(a, references[0]!)
    expect(evaluateDue(a.app.context, null)).toMatchObject({ ran: 0, deferred: 1 })
    const waiting = slotNow(a)
    finishManualRun(a, manual)
    a.clock.advance(DAY)
    b.clock.advance(DAY)
    const latest = slotNow(a)
    expect(latest > waiting).toBe(true)
    let second = null as ReturnType<typeof evaluateDue> | null
    const { result, calls } = evaluateWithHook(a, (call) => {
      if (call !== 0) return
      // While the waiting slot's run is going the first evaluation's lease is over and the second context evaluates the same automation.
      a.db.run("UPDATE automation_evaluation_lock SET acquired_at = '2000-01-01T00:00:00.000Z', expires_at = '2000-01-01T00:10:00.000Z'")
      second = evaluateDue(b.app.context, null)
    })
    // The second evaluation found the waiting slot's run going, started nothing, and put the latest slot off (a note, not a run).
    expect(second).toMatchObject({ ran: 0, failed: 0, deferred: 1, lockLost: false })
    expect(calls).toBe(1)
    expect(result).toMatchObject({ ran: 1, resumed: 1, lockLost: true })
    expect(scheduleRuns(a).map((run) => [run.slot, run.attempt, run.status])).toEqual([[waiting, 1, 'completed']])
    expect(a.db.all<any>('SELECT slot FROM automation_pending_slots').map((row) => row.slot)).toEqual([latest])
    // The note is durable: the next evaluation runs the latest slot, once, as the first attempt, and nothing is run twice.
    expect(evaluateDue(a.app.context, null)).toMatchObject({ ran: 1, resumed: 1, deferred: 0, lockLost: false })
    expect(scheduleRuns(a).map((run) => [run.slot, run.attempt, run.status, run.idempotency_key])).toEqual([
      [waiting, 1, 'completed', `schedule:${waiting}:1`],
      [latest, 1, 'completed', `schedule:${latest}:1`],
    ])
    expect(a.db.all('SELECT slot FROM automation_pending_slots')).toEqual([])
    expect(evaluateDue(b.app.context, null)).toMatchObject({ ran: 0, resumed: 0 })
  })

  it('still has one running run per automation in the database, whoever starts it', async () => {
    const { a, b, references } = await shared()
    startManualRun(a, references[0]!, 'manual-going-1')
    expect(() => startManualRun(b, references[0]!, 'manual-going-2')).toThrow(/UNIQUE/)
    expect(a.db.all<any>("SELECT id FROM automation_runs WHERE status = 'running'").map((row) => row.id)).toEqual(['manual-going-1'])
  })

  it('goes on with the other automations while one is busy, under the lock, and keeps the busy one\'s slot waiting', async () => {
    const { a, b, references } = await shared({ automations: 2 })
    startManualRun(a, references[0]!)
    const result = evaluateDue(b.app.context, null)
    expect(result).toMatchObject({ scheduled: 2, ran: 1, failed: 0, deferred: 1, lockLost: false })
    expect(a.db.all<any>('SELECT automation_id FROM automation_pending_slots').length).toBe(1)
    expect(lockRow(a.db)).toBeUndefined()
  })

  it('keeps the waiting slots when the evaluation that noted them lost its lock afterwards', async () => {
    const { a, references } = await shared({ automations: 2 })
    startManualRun(a, references[0]!)
    const waiting = slotNow(a)
    // The busy automation is looked at first (it was made first): its slot is put off, then the evaluation's lease is over before the second automation runs.
    const { result } = evaluateWithHook(a, () => {
      a.clock.advance(EVALUATION_LEASE_MS + 1)
    })
    expect(result).toMatchObject({ lockLost: true })
    expect(a.db.all<any>('SELECT slot FROM automation_pending_slots').map((row) => row.slot)).toEqual([waiting])
  })

  it('reports in the daily maintenance that the evaluation could not be made while another evaluation holds the lock, and reports it normally after', async () => {
    const { a, b } = await shared()
    const token = acquireEvaluationLock(a.app.context)!
    const refused = runMaintenance(b.app.context)
    expect(refused.automationCenter).toEqual({ evaluation: null, purgedRuns: 0, failed: true, reason: 'already_evaluating' })
    // The rest of the maintenance was done, and the holder's lock was not touched.
    expect(refused.expiredSessions).toEqual(expect.any(Number))
    expect(holdsEvaluationLock(a.app.context, token)).toBe(true)
    expect(releaseEvaluationLock(a.app.context, token)).toBe(true)
    const done = runMaintenance(b.app.context)
    expect(done.automationCenter).toMatchObject({ failed: false, evaluation: { ran: 1, lockLost: false } })
  })

  it('is available again after the server that held the lock is gone: refused until the lease is over, then recovered, and the evaluation runs', async () => {
    const { a, databasePath, closeA } = await shared()
    const token = acquireEvaluationLock(a.app.context)!
    const crashedAt = a.clock.now().getTime()
    // The server dies with the lock held (nothing is released), and a new one starts on the same file.
    await closeA()
    const restarted = await startServer({ databasePath, seed: false })
    closers.push(() => restarted.close())
    restarted.clock.advance(crashedAt - restarted.clock.now().getTime())
    expect(lockRow(restarted.db)!.token).toBe(token)
    expect(() => evaluateDue(restarted.app.context, null)).toThrow(/evaluated right now/)
    restarted.clock.advance(EVALUATION_LEASE_MS - 1)
    expect(() => evaluateDue(restarted.app.context, null)).toThrow(/evaluated right now/)
    restarted.clock.advance(1)
    expect(evaluateDue(restarted.app.context, null)).toMatchObject({ scheduled: 1, ran: 1, failed: 0, lockLost: false })
    expect(lockRow(restarted.db)).toBeUndefined()
  })
})

// ---- a real second process: the command line tool ---------------------------------------------------------------------------------------------

/** The environment of the command line tool: the machine's own, none of this project's settings, then the given ones. */
function toolEnvironment(overrides: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) if (/^(APP_|PORT$|HOST$|PUBLIC_URL|API_PUBLIC_URL|CORS_|DATABASE_|MIGRATE_|SEED_|TRUST_|LOG_|REQUIRE_|EMAIL_|NOTIFY_|BRAND_|SMTP_|RETENTION_|ADMIN_|DEPLOY_|STATIC_|RATE_|BODY_|VITE_)/.test(key)) delete env[key]
  return { ...env, ...overrides }
}

/** `node server/src/cli.ts maintenance` on the database file, as the operator runs it while the server is up. It uses the real clock. */
function maintenanceInAnotherProcess(databasePath: string): { automationCenter: { evaluation: Record<string, any> | null; purgedRuns: number; failed: boolean; reason: string | null }; expiredSessions: number } {
  const child = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, 'maintenance'], {
    cwd: ROOT,
    env: toolEnvironment({ DATABASE_PATH: databasePath, APP_SECRET: 'a-secret-for-this-test-only-0123456789' }),
    encoding: 'utf8',
    timeout: 60_000,
  })
  expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0)
  // Structured log lines (one JSON object each) may come first; the result is the pretty-printed object that starts on a line of its own.
  const lines = child.stdout.split(/\r?\n/)
  return JSON.parse(lines.slice(lines.findIndex((line) => line === '{')).join('\n'))
}

describe('a real second process (the command line tool) on the same database file', () => {
  it('is refused while this process is in the middle of an evaluation, and its evaluation works once this one is over', async () => {
    const { a, databasePath } = await shared({ realTime: true })
    const slot = slotNow(a)
    let during = null as ReturnType<typeof maintenanceInAnotherProcess> | null
    const { result } = evaluateWithHook(a, (call) => {
      if (call === 0) during = maintenanceInAnotherProcess(databasePath)
    })
    // The other process wanted to evaluate while this one was: it was told so, did not touch the automation, and the rest of its maintenance went on.
    expect(during!.automationCenter).toEqual({ evaluation: null, purgedRuns: 0, failed: true, reason: 'already_evaluating' })
    expect(result).toMatchObject({ ran: 1, failed: 0, lockLost: false })
    expect(scheduleRuns(a).map((run) => [run.slot, run.attempt, run.status])).toEqual([[slot, 1, 'completed']])
    // After this evaluation the other process can evaluate: the slot was dealt with, so there is nothing for it to run.
    const after = maintenanceInAnotherProcess(databasePath)
    expect(after.automationCenter).toMatchObject({ failed: false, evaluation: { ran: 0, notDue: 1, lockLost: false } })
    expect(scheduleRuns(a)).toHaveLength(1)
  })

  it('runs each slot once when the other process takes over a lease that was over: this evaluation stops and loses nothing it did, the other runs what was left', async () => {
    const { a, databasePath } = await shared({ realTime: true, automations: 2 })
    let during = null as ReturnType<typeof maintenanceInAnotherProcess> | null
    const { result, calls } = evaluateWithHook(a, (call) => {
      if (call !== 0) return
      // This process stalled: its lease is over (the lock is dated long ago), and the other process, with the real clock, takes the lock and evaluates.
      a.db.run("UPDATE automation_evaluation_lock SET acquired_at = '2000-01-01T00:00:00.000Z', expires_at = '2000-01-01T00:10:00.000Z'")
      during = maintenanceInAnotherProcess(databasePath)
    })
    // The other process saw this process's run going (that slot is not open, so it left that automation alone) and ran the other automation's slot.
    expect(during!.automationCenter).toMatchObject({ failed: false, evaluation: { ran: 1, failed: 0, notDue: 1, lockLost: false } })
    // This process then found nothing left to run, was told that it no longer holds the lock, and its own run is a completed run.
    expect(calls).toBe(1)
    expect(result).toMatchObject({ ran: 1, failed: 0, lockLost: true })
    const runs = scheduleRuns(a)
    expect(runs).toHaveLength(2)
    expect(new Set(runs.map((run) => run.automation_id)).size).toBe(2)
    expect(runs.map((run) => [run.attempt, run.status, run.reason])).toEqual([
      [1, 'completed', null],
      [1, 'completed', null],
    ])
    // A key is unique per automation (two automations due at the same time have the same key), so what must be one is the pair.
    expect(new Set(runs.map((run) => `${run.automation_id} ${run.idempotency_key}`)).size).toBe(2)
    expect(runs.every((run) => run.idempotency_key === `schedule:${run.slot}:1`)).toBe(true)
    expect(lockRow(a.db)).toBeUndefined()
  })
})

// ---- TASK 44.1: a process that was stalled cannot account for a run another process closed as interrupted -----------------------------------------

/**
 * A run starts, its process is suspended for longer than the interrupted threshold, another process recovers the run as interrupted, and the first process then finishes its check. The run's
 * conditional update ("... WHERE status = 'running'") changes no row, and the process must not account for a run it no longer owns: not in the automation's statistics, not in the failure
 * count or the pause rule, not in the audit log. What the recovery wrote stays.
 */
const PREVIOUS = '2026-11-01T00:00:00.000Z'
const runRows = (s: TestServer) => s.db.all<{ status: string; reason: string | null; outcome_json: string | null; findings: number | null; finished_at: string | null; attempt: number }>('SELECT status, reason, outcome_json, findings, finished_at, attempt FROM automation_runs ORDER BY rowid')
const automationRow = (s: TestServer) => s.db.get<{ status: string; pause_reason: string | null; consecutive_failures: number; last_run_at: string | null; last_success_at: string | null }>('SELECT status, pause_reason, consecutive_failures, last_run_at, last_success_at FROM automations')!
const runAudits = (s: TestServer) => s.db.all<{ detail: string | null }>("SELECT detail FROM audit_log WHERE action = 'automation.run' ORDER BY id")
const pauseEvents = (s: TestServer) => s.db.all("SELECT kind FROM automation_events WHERE kind = 'auto_paused'")
/** Two earlier failures, so that one more failure would pause the automation, and a success would reset the count: the effects a stale process must not have are visible. */
const twoFailuresBefore = (s: TestServer) => s.db.run('UPDATE automations SET consecutive_failures = 2, last_run_at = ?, last_success_at = ?', [PREVIOUS, PREVIOUS])

/** The original process is suspended for longer than ten minutes: the other context takes the lock (its lease is over), recovers the run as interrupted and lets go. */
function suspendAndRecover({ a, b }: Shared): string {
  a.clock.advance(INTERRUPTED_AFTER_MS + 1)
  b.clock.advance(a.clock.now().getTime() - b.clock.now().getTime())
  const token = acquireEvaluationLock(b.app.context)
  expect(token).not.toBeNull()
  expect(recoverInterrupted(b.app.context)).toBe(1)
  expect(releaseEvaluationLock(b.app.context, token!)).toBe(true)
  return b.clock.now().toISOString()
}

/** Runs `body` with the check of `overdue_tasks` replaced by one that stalls, lets the other context recover the run, and then completes or throws. */
function withStalledCheck<T>(shared: Shared, how: 'completes' | 'throws', body: () => T): { value: T; recoveredAt: string } {
  const original = checks.overdue_tasks!
  let recoveredAt = ''
  checks.overdue_tasks = (ctx) => {
    recoveredAt = suspendAndRecover(shared)
    if (how === 'throws') throw new Error('a check that fails on purpose')
    return original(ctx)
  }
  try {
    return { value: body(), recoveredAt }
  } finally {
    checks.overdue_tasks = original
  }
}

describe('a run that another process closed as interrupted (TASK 44.1)', () => {
  it('stays interrupted when the stalled process finishes its check, and that process leaves the statistics, the failure count, the audit log and the pause rule alone', async () => {
    const pair = await shared()
    const { a, b } = pair
    twoFailuresBefore(a)
    const { value: result, recoveredAt } = withStalledCheck(pair, 'completes', () => evaluateDue(a.app.context, null))
    // The run is what the recovery wrote: failed, interrupted, with no result of the stalled check and the recovery's time.
    const runs = runRows(a)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toEqual({ status: 'failed', reason: 'interrupted', outcome_json: null, findings: null, finished_at: recoveredAt, attempt: 1 })
    // The automation was not reset by the stale success, and not counted: the same two failures, the same last run and last success, still active.
    expect(automationRow(a)).toEqual({ status: 'active', pause_reason: null, consecutive_failures: 2, last_run_at: PREVIOUS, last_success_at: PREVIOUS })
    // No audit line says that the run completed (or failed), and nobody paused anything.
    expect(runAudits(a)).toEqual([])
    expect(pauseEvents(a)).toEqual([])
    expect(a.logs.join('\n')).toMatch(/finished after another process had already closed it/)
    // The evaluation reports it on its own: not ran, not skipped, not failed.
    expect(result).toMatchObject({ ran: 0, skipped: 0, failed: 0, interrupted: 1, lockLost: true })
    // And it is not eligible for a retry: the slot is settled, the next evaluation has nothing to run.
    expect(evaluateDue(b.app.context, null)).toMatchObject({ ran: 0, failed: 0, interrupted: 0, notDue: 1 })
    expect(runRows(a)).toHaveLength(1)
    expect(automationRow(a).consecutive_failures).toBe(2)
  })

  it('does not count or pause on the strength of a stale failure either: the run stays "interrupted", not "internal_error", and the third failure does not happen', async () => {
    const pair = await shared()
    const { a } = pair
    twoFailuresBefore(a)
    const { value: result } = withStalledCheck(pair, 'throws', () => evaluateDue(a.app.context, null))
    expect(runRows(a)).toMatchObject([{ status: 'failed', reason: 'interrupted', outcome_json: null }])
    // A third failure would have paused the automation; nothing of the sort happened.
    expect(automationRow(a)).toEqual({ status: 'active', pause_reason: null, consecutive_failures: 2, last_run_at: PREVIOUS, last_success_at: PREVIOUS })
    expect(pauseEvents(a)).toEqual([])
    expect(runAudits(a)).toEqual([])
    expect(result).toMatchObject({ ran: 0, failed: 0, interrupted: 1 })
  })

  it('does not run the pause rule on the strength of a stale failure, even when the failure count is already at the limit (the rule is not left to the counter)', async () => {
    const pair = await shared()
    const { a } = pair
    // An active automation whose count has reached three (the pause that follows the third failure had not been made yet): a stale process must not be the one to make it.
    a.db.run('UPDATE automations SET consecutive_failures = 3, last_run_at = ?, last_success_at = ?', [PREVIOUS, PREVIOUS])
    const { value: result } = withStalledCheck(pair, 'throws', () => evaluateDue(a.app.context, null))
    expect(result).toMatchObject({ failed: 0, interrupted: 1 })
    expect(automationRow(a)).toEqual({ status: 'active', pause_reason: null, consecutive_failures: 3, last_run_at: PREVIOUS, last_success_at: PREVIOUS })
    expect(pauseEvents(a)).toEqual([])
  })

  it('gives a manual run and a preview the state that is stored, and the same request afterwards the same run', async () => {
    const pair = await shared()
    const { a, b } = pair
    twoFailuresBefore(a)
    const id = a.db.get<{ id: string }>('SELECT id FROM automations')!.id
    const request = (key: string, simulated: boolean) => ({ trigger: 'manual' as const, simulated, idempotencyKey: `manual:${key}`, slot: null, attempt: 1, requestedBy: null })
    const manual = withStalledCheck(pair, 'completes', () => runAutomation(a.app.context, id, request('stale-manual-1', false))).value
    expect(manual).toMatchObject({ status: 'failed', reason: 'interrupted', outcome_json: null })
    expect(automationRow(a)).toEqual({ status: 'active', pause_reason: null, consecutive_failures: 2, last_run_at: PREVIOUS, last_success_at: PREVIOUS })
    expect(runAudits(a)).toEqual([])
    // The same request again is the run that exists, not a new one.
    expect(runAutomation(b.app.context, id, request('stale-manual-1', false)).id).toBe(manual.id)
    // A preview is closed in the same way and is returned as it is stored.
    const preview = withStalledCheck(pair, 'completes', () => runAutomation(a.app.context, id, request('stale-preview-1', true))).value
    expect(preview).toMatchObject({ status: 'failed', reason: 'interrupted', simulated: 1 })
    expect(runRows(a).map((run) => [run.status, run.reason])).toEqual([
      ['failed', 'interrupted'],
      ['failed', 'interrupted'],
    ])
    expect(automationRow(a).consecutive_failures).toBe(2)
  })

  it('still records an ordinary successful run: the statistics are reset, the last success is set and the audit line says completed', async () => {
    const { a } = await shared()
    twoFailuresBefore(a)
    const result = evaluateDue(a.app.context, null)
    expect(result).toMatchObject({ ran: 1, failed: 0, interrupted: 0, lockLost: false })
    expect(runRows(a)).toMatchObject([{ status: 'completed', reason: null }])
    expect(automationRow(a)).toEqual({ status: 'active', pause_reason: null, consecutive_failures: 0, last_run_at: a.clock.now().toISOString(), last_success_at: a.clock.now().toISOString() })
    const audits = runAudits(a)
    expect(audits).toHaveLength(1)
    expect(JSON.parse(audits[0]!.detail!)).toMatchObject({ status: 'completed', trigger: 'schedule' })
  })

  it('still counts a genuine failure and pauses the automation at the third one', async () => {
    const { a } = await shared()
    twoFailuresBefore(a)
    const original = checks.overdue_tasks!
    checks.overdue_tasks = () => {
      throw new Error('a check that fails on purpose')
    }
    let result: ReturnType<typeof evaluateDue>
    try {
      result = evaluateDue(a.app.context, null)
    } finally {
      checks.overdue_tasks = original
    }
    expect(result).toMatchObject({ ran: 0, failed: 1, interrupted: 0 })
    expect(runRows(a)).toMatchObject([{ status: 'failed', reason: 'internal_error' }])
    expect(automationRow(a)).toMatchObject({ status: 'paused', pause_reason: 'repeated_failures', consecutive_failures: 3, last_run_at: a.clock.now().toISOString(), last_success_at: PREVIOUS })
    expect(pauseEvents(a)).toHaveLength(1)
    const audits = runAudits(a)
    expect(audits).toHaveLength(1)
    expect(JSON.parse(audits[0]!.detail!)).toMatchObject({ status: 'failed', reason: 'internal_error' })
  })
})
