import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Database } from '../src/db/database.ts'
import { MIGRATIONS_DIRECTORY, migrate, migrationStatus, readMigrations } from '../src/db/migrate.ts'
import { backupDatabase, BackupError, NODE_STEPS, verifyBackup } from '../src/modules/backups/local.ts'
import { evaluateDue, INTERRUPTED_AFTER_MS } from '../src/modules/automation/engine.ts'
import { acquireEvaluationLock, EVALUATION_LEASE_MS, releaseEvaluationLock } from '../src/modules/automation/lock.ts'
import { latestSlot } from '../src/modules/automation/schedule.ts'
import { runMaintenance } from '../src/modules/system/maintenance.ts'
import { startServer, TestClock, type TestServer } from './helpers.ts'

/**
 * TASK 46: release readiness and operational safety of the Automation Center on SQLite. Every test here uses throw-away databases in a temporary folder; nothing touches a real database.
 * What they hold the implementation to: the migration chain reaches the schema the code expects (fresh, upgraded from the previous schema with data in it, applied twice, applied by two
 * starts at once, failing half way, met by an older build); a backup made while a server has the file open is whole, checked, and restores into a working application with the
 * automations, runs, waiting slots, lock and audit lines; the command line backup applies no migration; a process killed in the middle of work leaves a sound database whose lock and run
 * recover without a duplicate; the daily maintenance tells a refused evaluation from a failed one and neither keeps the rest from being done; and the Automation Center has no scheduler,
 * worker or queue of its own. The real command line tool and a real killed process are used where the point is a process boundary.
 */

vi.setConfig({ testTimeout: 120_000 })

const DAY = 86_400_000
const MINUTE = 60_000
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CLI = join(ROOT, 'server', 'src', 'cli.ts')
const MAIN = join(ROOT, 'server', 'src', 'main.ts')
const SCHEDULE = { kind: 'daily' as const, time: '08:00', weekday: null }
const HASH = 'e'.repeat(64)
const NOW = '2026-11-03T10:00:00.000Z'

const folders: string[] = []
const closers: Array<() => Promise<void> | void> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of closers.splice(0).reverse()) await close()
  for (const directory of folders.splice(0)) rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})
const folder = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'cc-release-'))
  folders.push(directory)
  return directory
}

/** The real migration files below `limit` (a build that did not have the later ones), plus any extra files by name. */
function chain(limit = '9999', extra: Record<string, string> = {}): string {
  const directory = folder()
  for (const name of readdirSync(MIGRATIONS_DIRECTORY).filter((file) => file < limit)) copyFileSync(join(MIGRATIONS_DIRECTORY, name), join(directory, name))
  for (const [name, sql] of Object.entries(extra)) writeFileSync(join(directory, name), sql)
  return directory
}

const open = (path: string): Database => {
  const db = new Database(path)
  closers.push(() => db.close())
  return db
}
/** A second look at a file with the plain driver (it changes nothing about the file's journal mode). */
function peek(path: string, options: { readOnly?: boolean } = { readOnly: true }) {
  const db = new DatabaseSync(path, options)
  closers.push(() => {
    try {
      db.close()
    } catch {
      // Already closed.
    }
  })
  return { all: <T = Record<string, unknown>>(sql: string): T[] => db.prepare(sql).all() as T[], one: <T = Record<string, unknown>>(sql: string): T => db.prepare(sql).get() as T }
}
const versionsOf = (db: Database): number[] => db.all<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version').map((row) => row.version)
const soundness = (db: Database) => ({ check: db.get<{ integrity_check: string }>('PRAGMA integrity_check')!.integrity_check, foreignKeyViolations: db.all('PRAGMA foreign_key_check').length })
const rowsOf = (db: Database, tables: string[]) => tables.map((table) => db.all(`SELECT * FROM ${table} ORDER BY rowid`))
const iso = (ms: number) => new Date(ms).toISOString()

/** The environment of the command line tool: the machine's own, none of this project's settings, then the given ones. */
function toolEnvironment(overrides: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) if (/^(APP_|PORT$|HOST$|PUBLIC_URL|API_PUBLIC_URL|CORS_|DATABASE_|MIGRATE_|SEED_|TRUST_|LOG_|REQUIRE_|EMAIL_|NOTIFY_|BRAND_|SMTP_|RETENTION_|ADMIN_|DEPLOY_|STATIC_|RATE_|BODY_|VITE_)/.test(key)) delete env[key]
  return { ...env, ...overrides }
}
const runTool = (script: string, args: string[], databasePath: string, more: Record<string, string> = {}) =>
  spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', script, ...args], {
    cwd: ROOT,
    env: toolEnvironment({ DATABASE_PATH: databasePath, APP_SECRET: 'a-secret-for-this-test-only-0123456789', ...more }),
    encoding: 'utf8',
    timeout: 60_000,
  })

const insertAutomation = (db: Database, id = 'AUT-OLD00001') =>
  db.run(`INSERT INTO automations (id, reference, type, status, version, params_json, config_hash, schedule_kind, schedule_time, created_at, updated_at) VALUES (?, ?, 'overdue_tasks', 'active', 1, '{}', ?, 'daily', '08:00', ?, ?)`, [id, id, HASH, NOW, NOW])
const insertRun = (db: Database, id: string, automationId: string, fields: { slot?: string | null; status?: string; trigger?: string; key?: string; startedAt?: string; reason?: string | null } = {}) =>
  db.run(
    `INSERT INTO automation_runs (id, reference, automation_id, version, config_hash, type, trigger, simulated, slot, attempt, idempotency_key, status, reason, started_at, finished_at)
     VALUES (?, ?, ?, 1, ?, 'overdue_tasks', ?, 0, ?, 1, ?, ?, ?, ?, ?)`,
    [id, `RUN-${id.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(-8).padStart(8, '0')}`, automationId, HASH, fields.trigger ?? 'schedule', fields.slot ?? null, fields.key ?? `schedule:${id}:1`, fields.status ?? 'completed', fields.reason ?? null, fields.startedAt ?? NOW, fields.status === 'running' ? null : (fields.startedAt ?? NOW)],
  )

// ---- a full application on a database file ---------------------------------------------------------------------------------------------------

const once = (server: TestServer) => {
  let done = false
  const close = async () => {
    if (done) return
    done = true
    await server.close()
  }
  closers.push(close)
  return close
}

interface Live {
  server: TestServer
  path: string
  headers: Record<string, string>
  references: string[]
  close(): Promise<void>
}

/** A server on a database file, an administrator, and `automations` daily automations switched on. The clock is a day later, so that the latest slot is due. */
async function live(options: { path?: string; automations?: number; advanceDays?: number } = {}): Promise<Live> {
  const path = options.path ?? join(folder(), 'live.sqlite')
  const server = await startServer({ databasePath: path })
  const close = once(server)
  const admin = await server.signIn('admin', 'owner@site.test')
  const headers = { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf }
  expect((await server.api('/api/admin/booking-settings', { method: 'PUT', body: { timeZone: 'Europe/Budapest', slotStepMinutes: 60, bufferMinutes: 0, minNoticeHours: 12, horizonDays: 365 }, headers })).status).toBe(200)
  const references: string[] = []
  for (let index = 0; index < (options.automations ?? 1); index += 1) {
    const made = await server.api('/api/admin/automation-center/automations', { method: 'POST', body: { type: 'overdue_tasks', schedule: SCHEDULE }, headers })
    expect(made.status, made.text).toBe(201)
    expect((await server.api(`/api/admin/automation-center/automations/${made.json.data.reference}/activate`, { method: 'POST', body: { version: made.json.data.version }, headers })).status).toBe(200)
    references.push(made.json.data.reference)
  }
  server.clock.advance((options.advanceDays ?? 1) * DAY)
  return { server, path, headers, references, close }
}

/** A restarted server: a new application on the same file, its clock where the old one's was. */
async function restart(path: string, at: Date): Promise<TestServer> {
  const server = await startServer({ databasePath: path, seed: false })
  once(server)
  server.clock.advance(at.getTime() - server.clock.now().getTime())
  return server
}

const slotNow = (s: TestServer) => latestSlot(SCHEDULE, s.clock.now(), 'Europe/Budapest')!
const scheduleRuns = (s: TestServer) => s.db.all<{ automation_id: string; slot: string; attempt: number; status: string; idempotency_key: string; reason: string | null }>("SELECT automation_id, slot, attempt, status, idempotency_key, reason FROM automation_runs WHERE trigger = 'schedule' ORDER BY rowid")
const lockRow = (db: Database) => db.get<{ token: string; acquired_at: string; expires_at: string }>('SELECT token, acquired_at, expires_at FROM automation_evaluation_lock')
const automationRow = (s: TestServer, reference: string) => s.db.get<{ id: string; version: number; config_hash: string; type: string }>('SELECT id, version, config_hash, type FROM automations WHERE reference = ?', [reference])!
/** A manual run that started a minute ago and is going (it keeps the automation busy). */
function startManualRun(s: TestServer, reference: string, id = 'manual-going-1'): string {
  const row = automationRow(s, reference)
  s.db.run(
    `INSERT INTO automation_runs (id, reference, automation_id, version, config_hash, type, trigger, simulated, slot, attempt, idempotency_key, status, started_at)
     VALUES (?, ?, ?, ?, ?, ?, 'manual', 0, NULL, 1, ?, 'running', ?)`,
    [id, `RUN-${id.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(-8).padStart(8, '0')}`, row.id, row.version, row.config_hash, row.type, `manual:${id}`, iso(s.clock.now().getTime() - MINUTE)],
  )
  return id
}

// ---- migrations ----------------------------------------------------------------------------------------------------------------------------

describe('the migration chain', () => {
  const versions = readMigrations().map((file) => file.version)

  it('takes a fresh database file to the whole chain, in WAL mode, sound, with nothing pending', () => {
    const db = open(join(folder(), 'fresh.sqlite'))
    const applied = migrate(db, new TestClock())
    expect(applied).toEqual(versions)
    expect(versions).toEqual(expect.arrayContaining([21, 22, 23]))
    expect(versionsOf(db)).toEqual(versions)
    expect(soundness(db)).toEqual({ check: 'ok', foreignKeyViolations: 0 })
    expect(migrationStatus(db)).toEqual({ current: versions.at(-1), latest: versions.at(-1), pending: 0 })
    expect(db.get<{ journal_mode: string }>('PRAGMA journal_mode')!.journal_mode).toBe('wal')
    expect(db.get<{ foreign_keys: number }>('PRAGMA foreign_keys')!.foreign_keys).toBe(1)
  })

  it('does nothing the second time: no migration is applied twice and no record changes', () => {
    const db = open(join(folder(), 'twice.sqlite'))
    const clock = new TestClock()
    migrate(db, clock)
    const records = db.all('SELECT * FROM schema_migrations ORDER BY version')
    clock.advance(DAY)
    expect(migrate(db, clock)).toEqual([])
    expect(migrate(db, clock)).toEqual([])
    expect(db.all('SELECT * FROM schema_migrations ORDER BY version')).toEqual(records)
  })

  it('gives the Automation Center tables the foreign keys, cascades, constraints and indexes the code relies on', () => {
    const db = open(join(folder(), 'schema.sqlite'))
    migrate(db, new TestClock())
    const keys = (table: string) => db.all<{ table: string; from: string; on_delete: string }>(`PRAGMA foreign_key_list(${table})`).map((row) => `${row.from}->${row.table}:${row.on_delete}`).sort()
    expect(keys('automation_pending_slots')).toEqual(['automation_id->automations:CASCADE'])
    expect(keys('automation_runs')).toEqual(expect.arrayContaining(['automation_id->automations:CASCADE', 'acted_as->admin_users:SET NULL', 'requested_by->admin_users:SET NULL']))
    const indexes = db.all<{ name: string; unique: number; partial: number }>('PRAGMA index_list(automation_runs)')
    expect(indexes.find((index) => index.name === 'idx_automation_runs_one_running')).toMatchObject({ unique: 1, partial: 1 })
    expect(db.all<{ name: string }>('PRAGMA index_list(automation_pending_slots)').length).toBeGreaterThanOrEqual(1)
    // Behaviour, not only metadata: one running run per automation, a waiting slot of a real format, one lock row.
    insertAutomation(db)
    insertRun(db, 'going-1', 'AUT-OLD00001', { status: 'running', trigger: 'manual', key: 'manual:going-1' })
    expect(() => insertRun(db, 'going-2', 'AUT-OLD00001', { status: 'running', trigger: 'manual', key: 'manual:going-2' })).toThrow(/UNIQUE/)
    expect(() => db.run('INSERT INTO automation_pending_slots (automation_id, slot, config_hash, deferred_at) VALUES (?, ?, ?, ?)', ['AUT-OLD00001', 'tomorrow', HASH, NOW])).toThrow(/CHECK/)
    expect(() => db.run('INSERT INTO automation_pending_slots (automation_id, slot, config_hash, deferred_at) VALUES (?, ?, ?, ?)', ['AUT-MISSING', '2026-11-02T07:00:00.000Z', HASH, NOW])).toThrow(/FOREIGN KEY/)
    db.run('INSERT INTO automation_pending_slots (automation_id, slot, config_hash, deferred_at) VALUES (?, ?, ?, ?)', ['AUT-OLD00001', '2026-11-02T07:00:00.000Z', HASH, NOW])
    expect(() => db.run('INSERT INTO automation_pending_slots (automation_id, slot, config_hash, deferred_at) VALUES (?, ?, ?, ?)', ['AUT-OLD00001', '2026-11-02T07:00:00.000Z', HASH, NOW])).toThrow(/UNIQUE|PRIMARY/)
    // An automation that goes takes its waiting slots and runs with it (nothing in the application deletes an automation; the database says what would happen).
    db.run("UPDATE automation_runs SET status = 'completed', finished_at = ?", [NOW])
    db.run("DELETE FROM automations WHERE id = 'AUT-OLD00001'")
    expect(db.all('SELECT * FROM automation_pending_slots')).toEqual([])
    expect(db.all('SELECT * FROM automation_runs')).toEqual([])
  })

  it('has an index for every query the evaluation makes on its hot path (no full scan of the run, slot or lock tables)', () => {
    const db = open(join(folder(), 'plans.sqlite'))
    migrate(db, new TestClock())
    const queries: Array<[string, unknown[]]> = [
      ['SELECT slot FROM automation_pending_slots WHERE automation_id = ? ORDER BY slot', ['a']],
      ['SELECT COUNT(*) FROM automation_pending_slots WHERE automation_id = ?', ['a']],
      ["SELECT 1 AS running FROM automation_runs WHERE automation_id = ? AND status = 'running' LIMIT 1", ['a']],
      ["SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ? AND slot = ? AND trigger = 'schedule' AND simulated = 0 AND (status IN ('completed', 'skipped', 'running') OR (status = 'failed' AND reason = 'interrupted'))", ['a', 's']],
      ["SELECT MAX(slot) AS slot FROM automation_runs WHERE automation_id = ? AND trigger = 'schedule' AND simulated = 0", ['a']],
      ['SELECT expires_at FROM automation_evaluation_lock WHERE id = 1', []],
      ["UPDATE automation_runs SET status = 'failed', reason = 'interrupted', finished_at = ? WHERE status = 'running' AND started_at < ?", ['x', 'y']],
      ['SELECT * FROM automation_runs WHERE automation_id = ? AND idempotency_key = ?', ['a', 'k']],
    ]
    for (const [sql, params] of queries) {
      const plan = db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params as never).map((row) => row.detail)
      expect(plan.filter((line) => /^SCAN (automation_\w+)$/.test(line)), `${sql}\n${plan.join('\n')}`).toEqual([])
    }
  })

  it('upgrades a database file from the schema before TASK 43 to the current one, with its automation, run and history intact, and starts the new tables empty', () => {
    const path = join(folder(), 'upgrade.sqlite')
    const db = open(path)
    const clock = new TestClock()
    expect(migrate(db, clock, chain('0022')).at(-1)).toBe(21)
    insertAutomation(db)
    insertRun(db, 'old-run-1', 'AUT-OLD00001', { slot: '2026-11-02T07:00:00.000Z', key: 'schedule:old:1' })
    db.run("INSERT INTO automation_events (automation_id, kind, version, config_hash, actor_type, at) VALUES ('AUT-OLD00001', 'created', 1, ?, 'admin', ?)", [HASH, NOW])
    const tables = ['automations', 'automation_runs', 'automation_events', 'settings', 'admin_users']
    const before = rowsOf(db, tables)
    expect(migrate(db, clock)).toEqual([22, 23, ...versions.filter((version) => version > 23)])
    expect(rowsOf(db, tables)).toEqual(before)
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM automation_pending_slots')!.n).toBe(0)
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM automation_evaluation_lock')!.n).toBe(0)
    expect(soundness(db)).toEqual({ check: 'ok', foreignKeyViolations: 0 })
    // The new tables work with the old data.
    db.run('INSERT INTO automation_pending_slots (automation_id, slot, config_hash, deferred_at) VALUES (?, ?, ?, ?)', ['AUT-OLD00001', '2026-11-03T07:00:00.000Z', HASH, NOW])
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM automation_pending_slots')!.n).toBe(1)
  })

  it('leaves a database with data exactly as it was when a later migration fails, names the migration, and applies it once it is fixed', () => {
    const db = open(join(folder(), 'failing.sqlite'))
    const clock = new TestClock()
    migrate(db, clock)
    insertAutomation(db)
    const tables = ['automations', 'automation_runs', 'automation_events', 'automation_pending_slots', 'automation_evaluation_lock', 'schema_migrations']
    const before = rowsOf(db, tables)
    const next = Math.max(...versions) + 1
    const name = `${String(next).padStart(4, '0')}_broken.sql`
    const directory = chain('9999', { [name]: "CREATE TABLE half_done (id INTEGER);\nINSERT INTO half_done (id) VALUES (1);\nINSERT INTO automations (id) VALUES ('missing-columns');\n" })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(() => migrate(db, clock, directory)).toThrow(new RegExp(`Migration ${next} \\(broken\\) failed and was rolled back`))
      expect(db.get("SELECT name FROM sqlite_master WHERE name = 'half_done'")).toBeUndefined()
      expect(rowsOf(db, tables)).toEqual(before)
      expect(migrationStatus(db, directory)).toEqual({ current: Math.max(...versions), latest: next, pending: 1 })
    }
    writeFileSync(join(directory, name), 'CREATE TABLE fixed_later (id INTEGER);\n')
    expect(migrate(db, clock, directory)).toEqual([next])
    expect(db.get('SELECT name FROM sqlite_master WHERE name = ?', ['fixed_later'])).toBeDefined()
    expect(soundness(db)).toEqual({ check: 'ok', foreignKeyViolations: 0 })
  })

  it('lets two starts on one database both succeed when the second read the list of applied migrations before the first finished, and applies each migration once', () => {
    const path = join(folder(), 'race.sqlite')
    const a = open(path)
    const b = open(path)
    // B has read "nothing applied yet" (a fresh database) before A committed anything.
    const real = b.all.bind(b)
    vi.spyOn(b, 'all').mockImplementation(((sql: string, params?: unknown[]) => (sql.startsWith('SELECT version, checksum FROM schema_migrations') ? [] : real(sql, params as never))) as never)
    expect(migrate(a, new TestClock())).toEqual(versions)
    expect(migrate(b, new TestClock())).toEqual([])
    expect(versionsOf(a)).toEqual(versions)
    expect(soundness(a)).toEqual({ check: 'ok', foreignKeyViolations: 0 })
  })

  it('does the same in the middle of an upgrade, and still refuses when what the other start applied has other contents', () => {
    const path = join(folder(), 'race-upgrade.sqlite')
    const a = open(path)
    migrate(a, new TestClock(), chain('0022'))
    const b = open(path)
    const stale = b.all('SELECT version, checksum FROM schema_migrations')
    const real = b.all.bind(b)
    vi.spyOn(b, 'all').mockImplementation(((sql: string, params?: unknown[]) => (sql.startsWith('SELECT version, checksum FROM schema_migrations') ? stale : real(sql, params as never))) as never)
    expect(migrate(a, new TestClock()).slice(0, 2)).toEqual([22, 23])
    expect(migrate(b, new TestClock())).toEqual([])
    expect(versionsOf(b)).toEqual(versions)
    // Another build applied version 22 with other contents: that is not "already done".
    const c = open(join(folder(), 'race-other.sqlite'))
    migrate(c, new TestClock(), chain('0022'))
    const d = open(c.path)
    const staleD = d.all('SELECT version, checksum FROM schema_migrations')
    const realD = d.all.bind(d)
    vi.spyOn(d, 'all').mockImplementation(((sql: string, params?: unknown[]) => (sql.startsWith('SELECT version, checksum FROM schema_migrations') ? staleD : realD(sql, params as never))) as never)
    migrate(c, new TestClock())
    c.run("UPDATE schema_migrations SET checksum = 'other-contents' WHERE version = 22")
    expect(() => migrate(d, new TestClock())).toThrow(/Migration 22 .*another process applied it with different contents/)
    expect(c.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE version = 22')!.checksum).toBe('other-contents')
  })

  it('is refused by a build that does not know the newest migrations, before anything is changed: an older build is never a rollback', () => {
    const db = open(join(folder(), 'newer.sqlite'))
    migrate(db, new TestClock())
    insertAutomation(db)
    const tables = ['automations', 'automation_runs', 'automation_pending_slots', 'automation_evaluation_lock', 'schema_migrations', 'settings']
    const before = rowsOf(db, tables)
    for (const limit of ['0023', '0022', '0021']) {
      expect(() => migrate(db, new TestClock(), chain(limit)), limit).toThrow(/migration (2[123]|\d+), which this version of the server does not know\. Refusing to start on a newer schema/)
      expect(rowsOf(db, tables), limit).toEqual(before)
    }
    expect(versionsOf(db)).toEqual(versions)
  })

  it('treats a database from another lineage (a migration this build does not have, such as the Gmail migration 0030 of the deployment branch) as newer, and upgrades it when that file is part of the chain', () => {
    const lineage = '0030_gmail_messages.sql'
    const gmail = "CREATE TABLE gmail_messages (id TEXT PRIMARY KEY, inquiry_id TEXT REFERENCES inquiries (id) ON DELETE SET NULL, body_text TEXT NOT NULL DEFAULT '');\n"
    const production = open(join(folder(), 'production-like.sqlite'))
    expect(migrate(production, new TestClock(), chain('0009', { [lineage]: gmail }))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 30])
    production.run("INSERT INTO gmail_messages (id, body_text) VALUES ('m1', 'kept')")
    // This branch alone does not know migration 30: it refuses to start on that database.
    expect(() => migrate(production, new TestClock())).toThrow(/migration 30, which this version of the server does not know/)
    expect(versionsOf(production)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 30])
    // With that file in the chain (the two lineages merged) the missing migrations are applied, in order, after it.
    expect(migrate(production, new TestClock(), chain('9999', { [lineage]: gmail }))).toEqual(versions.filter((version) => version > 8))
    expect(versionsOf(production)).toEqual([...versions, 30].sort((x, y) => x - y))
    expect(production.get<{ body_text: string }>("SELECT body_text FROM gmail_messages WHERE id = 'm1'")!.body_text).toBe('kept')
    expect(soundness(production)).toEqual({ check: 'ok', foreignKeyViolations: 0 })
  })
})

describe('the start of the server (a real process)', () => {
  it('does not start on a database that is newer than the code, says why, and leaves the database alone', () => {
    const path = join(folder(), 'newer-start.sqlite')
    const db = new Database(path)
    migrate(db, new TestClock())
    db.run("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (99, 'from_the_future', ?, ?)", [HASH, NOW])
    db.close()
    const child = runTool(MAIN, [], path, { PORT: '0' })
    expect(child.status).toBe(1)
    expect(child.stderr).toMatch(/The server could not start: The database has migration 99, which this version of the server does not know/)
    const after = peek(path, { readOnly: false })
    expect(after.all<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version').map((row) => row.version)).toEqual([...readMigrations().map((file) => file.version), 99])
  })

  it('does not start with pending migrations when MIGRATE_ON_START is off, and applies none', () => {
    const path = join(folder(), 'pending-start.sqlite')
    const db = new Database(path)
    migrate(db, new TestClock(), chain('0022'))
    db.close()
    const child = runTool(MAIN, [], path, { PORT: '0', MIGRATE_ON_START: 'false', LOG_LEVEL: 'error' })
    expect(child.status).toBe(1)
    expect(`${child.stdout}${child.stderr}`).toMatch(/pending migrations/)
    expect(peek(path, { readOnly: false }).one<{ highest: number }>('SELECT MAX(version) AS highest FROM schema_migrations').highest).toBe(21)
  })
})

// ---- backup and restore ------------------------------------------------------------------------------------------------------------------

describe('the backup', () => {
  it('is a whole, checked copy of a database a server has open, and restores into a working application with its automations, runs, waiting slots, lock and audit lines', async () => {
    const { server, path, references, close } = await live({ advanceDays: 2 })
    const reference = references[0]!
    // The clock is two days on: the first administrator's sign-in has lapsed, so another one signs in.
    const second = await server.signIn('admin', 'second-admin@site.test')
    const headers = { Cookie: second.cookie, 'X-CSRF-Token': second.csrf }
    const run = await server.api(`/api/admin/automation-center/automations/${reference}/run`, { method: 'POST', body: { idempotencyKey: 'release-readiness-run-0001' }, headers })
    expect(run.status, run.text).toBe(201)
    // The middle of an evaluation: a manual run is going, the slot of the day before is waiting, and an evaluation holds the lock.
    const waiting = iso(Date.parse(slotNow(server)) - DAY)
    const row = automationRow(server, reference)
    server.db.run("UPDATE automation_runs SET status = 'running', finished_at = NULL, outcome_json = NULL, started_at = ? WHERE reference = ?", [iso(server.clock.now().getTime() - MINUTE), run.json.data.reference])
    server.db.run('INSERT INTO automation_pending_slots (automation_id, slot, config_hash, deferred_at) VALUES (?, ?, ?, ?)', [row.id, waiting, row.config_hash, iso(server.clock.now().getTime())])
    const token = acquireEvaluationLock(server.app.context)!
    const evaluatingAt = server.clock.now()

    const target = join(folder(), 'backups', 'backup.sqlite')
    const made = runTool(CLI, ['backup', target], path)
    expect(made.status, `${made.stdout}\n${made.stderr}`).toBe(0)
    expect(made.stdout).toContain('The copy was opened and checked; no migration was applied')
    expect(readdirSync(dirname(target))).toEqual(['backup.sqlite'])
    expect(verifyBackup(target)).toEqual({ migrations: readMigrations().length, schemaVersion: Math.max(...readMigrations().map((file) => file.version)) })

    const tables = ['schema_migrations', 'admin_users', 'settings', 'automations', 'automation_runs', 'automation_events', 'automation_pending_slots', 'automation_evaluation_lock', 'audit_log']
    const copy = peek(target)
    for (const table of tables) expect(copy.all(`SELECT * FROM ${table} ORDER BY rowid`), table).toEqual(server.db.all(`SELECT * FROM ${table} ORDER BY rowid`))
    expect(copy.all('SELECT * FROM audit_log').length).toBeGreaterThan(0)

    // Restore: the copy is put at a different path and a new application is started on it.
    await close()
    const restoredPath = join(folder(), 'restored', 'app.sqlite')
    mkdirSync(dirname(restoredPath), { recursive: true })
    copyFileSync(target, restoredPath)
    const restored = await restart(restoredPath, evaluatingAt)
    expect(versionsOf(restored.db)).toEqual(readMigrations().map((file) => file.version))
    expect(soundness(restored.db)).toEqual({ check: 'ok', foreignKeyViolations: 0 })
    const admin = await restored.signIn('admin', 'after-restore@site.test')
    const restoredHeaders = { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf }
    const list = await restored.api('/api/admin/automation-center/automations', { headers: restoredHeaders })
    expect(list.status).toBe(200)
    expect(JSON.stringify(list.json)).toContain(reference)
    const runs = await restored.api('/api/admin/automation-center/runs', { headers: restoredHeaders })
    expect(runs.status).toBe(200)
    expect(JSON.stringify(runs.json)).toContain(run.json.data.reference)
    expect(restored.db.all('SELECT slot FROM automation_pending_slots').map((r: any) => r.slot)).toEqual([waiting])
    expect(lockRow(restored.db)!.token).toBe(token)

    // The state it came back in is the state a crash would have left, and it recovers the same way: the lock holds until its lease is over, the run that was going is closed as
    // interrupted, the waiting slot runs once (as its first attempt) and the latest slot after it, and nothing runs twice.
    expect(() => evaluateDue(restored.app.context, null)).toThrow(/evaluated right now/)
    restored.clock.advance(EVALUATION_LEASE_MS)
    const result = evaluateDue(restored.app.context, null)
    expect(result).toMatchObject({ scheduled: 1, ran: 2, resumed: 1, failed: 0, lockLost: false })
    expect(restored.logs.some((line) => line.includes('had expired and was taken over'))).toBe(true)
    const manual = restored.db.get<{ status: string; reason: string }>("SELECT status, reason FROM automation_runs WHERE reference = ?", [run.json.data.reference])!
    expect(manual).toEqual({ status: 'failed', reason: 'interrupted' })
    expect(scheduleRuns(restored).map((r) => `${r.slot}:${r.attempt}:${r.status}`)).toEqual([`${waiting}:1:completed`, `${slotNow(restored)}:1:completed`])
    expect(restored.db.all('SELECT * FROM automation_pending_slots')).toEqual([])
    expect(lockRow(restored.db)).toBeUndefined()
    expect(evaluateDue(restored.app.context, null)).toMatchObject({ ran: 0, notDue: 1 })
  })

  it('contains what another connection committed to the write-ahead log, which a copy of the main file alone does not, and nothing that was not committed', () => {
    const path = join(folder(), 'wal.sqlite')
    const a = open(path)
    migrate(a, new TestClock())
    a.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const b = open(path)
    b.run("INSERT INTO settings (key, value, updated_at) VALUES ('release.committed', 'yes', ?)", [NOW])
    // Another transaction is going and has written something that is not committed.
    b.exec('BEGIN IMMEDIATE')
    b.run("INSERT INTO settings (key, value, updated_at) VALUES ('release.uncommitted', 'no', ?)", [NOW])
    const mainFileOnly = join(folder(), 'main-only.sqlite')
    copyFileSync(path, mainFileOnly)
    const target = join(folder(), 'wal-backup.sqlite')
    const result = backupDatabase(a, target)
    b.exec('ROLLBACK')
    expect(result.schemaVersion).toBe(Math.max(...readMigrations().map((file) => file.version)))
    const keys = (file: string, writable = false) => peek(file, { readOnly: !writable }).all<{ key: string }>("SELECT key FROM settings WHERE key LIKE 'release.%'").map((row) => row.key)
    expect(keys(target)).toEqual(['release.committed'])
    // The main file alone is missing the committed row (it was still in the -wal file): copying it is not a backup.
    expect(keys(mainFileOnly, true)).toEqual([])
    expect(verifyBackup(target).migrations).toBe(readMigrations().length)
  })

  it('is written under a name of its own and appears at the target only when complete: a failed, cut-short, corrupt or mismatched copy leaves nothing there and nothing behind', () => {
    const directory = folder()
    const target = join(directory, 'backup.sqlite')
    const real = open(join(folder(), 'real.sqlite'))
    migrate(real, new TestClock())
    const older = join(folder(), 'older.sqlite')
    const olderDb = new Database(older)
    migrate(olderDb, new TestClock(), chain('0022'))
    olderDb.close()
    const fake = (writes: (partial: string) => void, version = Math.max(...readMigrations().map((file) => file.version)), migrations = readMigrations().length) =>
      ({ get: () => ({ migrations, version }), run: (_sql: string, params: string[]) => writes(params[0]!) }) as unknown as Database
    // A full disk: the copy dies half way.
    expect(() => backupDatabase(fake((partial) => { writeFileSync(partial, 'half a database'); throw new Error('disk full') }), target)).toThrow('disk full')
    // A copy that is not a database, and one that is another version of the database.
    expect(() => backupDatabase(fake((partial) => writeFileSync(partial, 'this is not an SQLite file at all, but it is long enough to be read as one header')), target)).toThrow(BackupError)
    expect(() => backupDatabase(fake((partial) => copyFileSync(older, partial)), target)).toThrow(/does not record the same migrations/)
    expect(existsSync(target)).toBe(false)
    expect(readdirSync(directory)).toEqual([])
    // A target that exists is never replaced, and one that appears meanwhile is not replaced either.
    writeFileSync(target, 'an earlier backup')
    expect(() => backupDatabase(real, target)).toThrow(/already exists/)
    expect(readFileSync(target, 'utf8')).toBe('an earlier backup')
    expect(readdirSync(directory)).toEqual(['backup.sqlite'])
    // A database that is not this application's (no schema) is refused, not backed up as if it were.
    const empty = open(join(folder(), 'empty.sqlite'))
    expect(() => backupDatabase(empty, join(directory, 'empty-backup.sqlite'))).toThrow(/no schema_migrations table/)
    expect(readdirSync(directory)).toEqual(['backup.sqlite'])
    // And the real thing works and leaves only the file.
    rmSync(target)
    expect(backupDatabase(real, target).migrations).toBe(readMigrations().length)
    expect(readdirSync(directory)).toEqual(['backup.sqlite'])
  })

  it('is made by the command line tool without applying a migration: the backup of an older database is that older database, and it upgrades when it is restored', () => {
    const directory = folder()
    const path = join(directory, 'production.sqlite')
    const db = new Database(path)
    migrate(db, new TestClock(), chain('0022'))
    insertAutomation(db)
    db.close()
    const target = join(directory, 'before-the-upgrade.sqlite')
    const made = runTool(CLI, ['backup', target], path)
    expect(made.status, `${made.stdout}\n${made.stderr}`).toBe(0)
    expect(made.stdout).toMatch(/schema version 21, 21 migrations/)
    // The source is as it was (the old build's schema), and so is the copy.
    expect(peek(path, { readOnly: false }).one<{ highest: number }>('SELECT MAX(version) AS highest FROM schema_migrations').highest).toBe(21)
    expect(peek(target).one<{ highest: number }>('SELECT MAX(version) AS highest FROM schema_migrations').highest).toBe(21)
    expect(peek(target).all("SELECT name FROM sqlite_master WHERE name IN ('automation_pending_slots', 'automation_evaluation_lock')")).toEqual([])
    // Restoring it onto a new path and starting the current code applies the two migrations it lacks, and the automation is there.
    const restoredPath = join(directory, 'restored.sqlite')
    copyFileSync(target, restoredPath)
    const restored = open(restoredPath)
    expect(migrate(restored, new TestClock()).slice(0, 2)).toEqual([22, 23])
    expect(restored.get<{ id: string }>("SELECT id FROM automations WHERE id = 'AUT-OLD00001'")).toBeDefined()
    expect(soundness(restored)).toEqual({ check: 'ok', foreignKeyViolations: 0 })
  })

  it('is refused by the command line tool when the database does not exist, when the target exists, and when no file is named: nothing is created or replaced', () => {
    const directory = folder()
    const missing = join(directory, 'wrong-path', 'app.sqlite')
    const none = runTool(CLI, ['backup', join(directory, 'out.sqlite')], missing)
    expect(none.status).toBe(1)
    expect(none.stderr).toMatch(/There is no database at .*check DATABASE_PATH/)
    expect(existsSync(missing)).toBe(false)
    expect(existsSync(join(directory, 'wrong-path'))).toBe(false)
    expect(existsSync(join(directory, 'out.sqlite'))).toBe(false)
    const path = join(directory, 'app.sqlite')
    const db = new Database(path)
    migrate(db, new TestClock())
    db.close()
    const earlier = join(directory, 'earlier.sqlite')
    writeFileSync(earlier, 'an earlier backup')
    const again = runTool(CLI, ['backup', earlier], path)
    expect(again.status).toBe(1)
    expect(again.stderr).toMatch(/already exists/)
    expect(readFileSync(earlier, 'utf8')).toBe('an earlier backup')
    expect(runTool(CLI, ['backup'], path).status).toBe(1)
  })
})

// ---- publishing the backup (TASK 46.1) ----------------------------------------------------------------------------------------------------

describe('publishing the backup: a name is never replaced', () => {
  const migrationCount = readMigrations().length
  const SENTINEL = Buffer.from('somebody else\u0000wrote this: \u00ff\u00fe, and it stays as it is')

  /** A migrated database that says whose it is, so that a published backup can be traced to the one that made it. */
  function marked(marker: string): Database {
    const db = open(join(folder(), `${marker}.sqlite`))
    migrate(db, new TestClock())
    db.run("INSERT INTO settings (key, value, updated_at) VALUES ('release.writer', ?, ?)", [marker, NOW])
    return db
  }
  const markerOf = (path: string): string => peek(path).one<{ value: string }>("SELECT value FROM settings WHERE key = 'release.writer'").value
  const withLink = (link: (from: string, to: string) => void) => ({ ...NODE_STEPS, link })
  const failureOf = (work: () => unknown): Error => {
    try {
      work()
    } catch (error) {
      return error as Error
    }
    throw new Error('it did not fail')
  }
  const codeError = (code: string) => Object.assign(new Error(`${code} from the filesystem`), { code })

  it('gives the name to exactly one of two backups that have both written and checked their copy, and the other cannot replace it', () => {
    const directory = folder()
    const target = join(directory, 'backup.sqlite')
    const first = marked('first')
    const second = marked('second')
    let winner: Buffer | null = null
    const failure = failureOf(() =>
      backupDatabase(first, target, withLink((from, to) => {
        // The first backup's copy is written, checked and flushed, and has not taken the name. The second one does all of its work now.
        backupDatabase(second, target, withLink((otherFrom, otherTo) => {
          expect(readdirSync(directory).sort()).toEqual([basename(from), basename(otherFrom)].sort())
          expect(verifyBackup(from).migrations).toBe(migrationCount)
          expect(verifyBackup(otherFrom).migrations).toBe(migrationCount)
          NODE_STEPS.link(otherFrom, otherTo)
        }))
        winner = readFileSync(target)
        NODE_STEPS.link(from, to)
      })),
    )
    expect(failure).toBeInstanceOf(BackupError)
    expect(failure.message).toMatch(/already exists \(it appeared while the backup was being made\); it was not replaced/)
    expect(readFileSync(target).equals(winner!)).toBe(true)
    expect(markerOf(target)).toBe('second')
    expect(verifyBackup(target).migrations).toBe(migrationCount)
    expect(readdirSync(directory)).toEqual(['backup.sqlite'])
  })

  it('gives the name to exactly one of several separate processes that have all written and checked their copies before any of them takes it', async () => {
    const directory = folder()
    const signals = folder()
    const target = join(directory, 'backup.sqlite')
    const go = join(signals, 'go')
    const module = (path: string) => JSON.stringify(pathToFileURL(join(ROOT, 'server', 'src', path)).href)
    const script = join(signals, 'writer.mjs')
    writeFileSync(
      script,
      `import { existsSync, renameSync, writeFileSync } from 'node:fs'
import { Database } from ${module('db/database.ts')}
import { backupDatabase, NODE_STEPS } from ${module('modules/backups/local.ts')}
const [source, target, ready, go] = process.argv.slice(2)
const db = new Database(source)
const waitForGo = () => {
  const cell = new Int32Array(new SharedArrayBuffer(4))
  for (let turn = 0; turn < 6000; turn += 1) {
    if (existsSync(go)) return
    Atomics.wait(cell, 0, 0, 10)
  }
  throw new Error('the start signal never came')
}
try {
  backupDatabase(db, target, {
    ...NODE_STEPS,
    link: (from, to) => {
      writeFileSync(ready + '.tmp', from)
      renameSync(ready + '.tmp', ready)
      waitForGo()
      NODE_STEPS.link(from, to)
    },
  })
  process.stdout.write('published')
} catch (error) {
  process.stdout.write(error.name + ': ' + error.message)
  process.exitCode = 1
} finally {
  db.close()
}
`,
    )
    const markers = ['writer-1', 'writer-2', 'writer-3', 'writer-4']
    const writers = markers.map((marker) => {
      const source = marked(marker).path
      const ready = join(signals, `${marker}.ready`)
      const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script, source, target, ready, go], { env: toolEnvironment({}), stdio: ['ignore', 'pipe', 'pipe'] })
      closers.push(() => void child.kill())
      let output = ''
      child.stdout.on('data', (chunk) => void (output += String(chunk)))
      child.stderr.on('data', (chunk) => void (output += String(chunk)))
      const done = new Promise<{ code: number | null; output: string }>((resolve) => child.once('close', (code) => resolve({ code, output })))
      return { child, ready, done, output: () => output }
    })
    const deadline = Date.now() + 90_000
    while (!writers.every((writer) => existsSync(writer.ready))) {
      const stopped = writers.find((writer) => writer.child.exitCode !== null)
      if (stopped) throw new Error(`a writer stopped before its copy was ready: ${stopped.output()}`)
      if (Date.now() > deadline) throw new Error('not every writer had its copy ready in time')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    // The barrier: four whole, checked copies exist side by side and none of them has the name yet.
    const partials = writers.map((writer) => readFileSync(writer.ready, 'utf8'))
    expect(new Set(partials).size).toBe(4)
    for (const partial of partials) expect(verifyBackup(partial).migrations).toBe(migrationCount)
    expect(existsSync(target)).toBe(false)
    writeFileSync(go, 'go')

    const results = await Promise.all(writers.map((writer) => writer.done))
    const published = results.map((result, index) => ({ ...result, marker: markers[index]! })).filter((result) => result.code === 0)
    const refused = results.filter((result) => result.code !== 0)
    expect(published.map((result) => result.output), JSON.stringify(results)).toEqual(['published'])
    expect(refused).toHaveLength(3)
    for (const result of refused) expect(result.output).toMatch(/^BackupError: .*already exists \(it appeared while the backup was being made\); it was not replaced\.$/)
    // What is at the name is the winner's copy, whole, and nothing else is left in the folder.
    expect(markerOf(target)).toBe(published[0]!.marker)
    expect(verifyBackup(target).migrations).toBe(migrationCount)
    expect(readdirSync(directory)).toEqual(['backup.sqlite'])
    expect(statSync(target).nlink).toBe(1)
  })

  it('leaves a file that is already there byte for byte as it was, and makes nothing beside it', () => {
    const directory = folder()
    const target = join(directory, 'backup.sqlite')
    writeFileSync(target, SENTINEL)
    const failure = failureOf(() => backupDatabase(marked('late'), target))
    expect(failure).toBeInstanceOf(BackupError)
    expect(failure.message).toMatch(/already exists; choose a new file name/)
    expect(readFileSync(target).equals(SENTINEL)).toBe(true)
    expect(readdirSync(directory)).toEqual(['backup.sqlite'])
  })

  it('does not replace a file that appears after its copy was checked, and removes its own copy and what is beside it, nothing else', () => {
    const directory = folder()
    const target = join(directory, 'backup.sqlite')
    // Another backup's half-made copy and an unrelated file: not this backup's to remove.
    writeFileSync(join(directory, 'backup.sqlite.AnotherRun.partial'), 'another backup is writing this')
    writeFileSync(join(directory, 'other.sqlite'), 'unrelated')
    let partial = ''
    const failure = failureOf(() =>
      backupDatabase(marked('loser'), target, withLink((from, to) => {
        partial = from
        for (const suffix of ['-wal', '-shm', '-journal']) writeFileSync(`${from}${suffix}`, 'left by SQLite')
        writeFileSync(to, SENTINEL)
        NODE_STEPS.link(from, to)
      })),
    )
    expect(failure).toBeInstanceOf(BackupError)
    expect(failure.message).toMatch(/it was not replaced/)
    expect(partial).toMatch(/\.partial$/)
    expect(readFileSync(target).equals(SENTINEL)).toBe(true)
    expect(readdirSync(directory).sort()).toEqual(['backup.sqlite', 'backup.sqlite.AnotherRun.partial', 'other.sqlite'])
    expect(readFileSync(join(directory, 'backup.sqlite.AnotherRun.partial'), 'utf8')).toBe('another backup is writing this')
  })

  it.each(['EPERM', 'ENOTSUP', 'EXDEV'])('fails, and writes nothing at the name, on a filesystem that will not make a hard link (%s): there is no weaker way', (code) => {
    const directory = folder()
    const target = join(directory, 'backup.sqlite')
    const failure = failureOf(() => backupDatabase(marked('unsupported'), target, withLink(() => { throw codeError(code) })))
    expect(failure).toBeInstanceOf(BackupError)
    expect(failure.message).toContain(`the filesystem did not make a hard link (${code})`)
    expect(existsSync(target)).toBe(false)
    expect(readdirSync(directory)).toEqual([])
  })

  it('writes the copy through to the disk before it takes the name, and takes no name when that fails', () => {
    const directory = folder()
    const target = join(directory, 'backup.sqlite')
    const steps: string[] = []
    const source = marked('flushed')
    backupDatabase(source, target, {
      ...NODE_STEPS,
      flush: (path) => { steps.push(`flush ${basename(path).endsWith('.partial')}`); NODE_STEPS.flush(path) },
      link: (from, to) => { steps.push('link'); NODE_STEPS.link(from, to) },
    })
    expect(steps).toEqual(['flush true', 'link'])
    const second = join(directory, 'second.sqlite')
    let linked = false
    expect(() => backupDatabase(source, second, { ...NODE_STEPS, flush: () => { throw codeError('EIO') }, link: () => { linked = true } })).toThrow(/EIO/)
    expect(linked).toBe(false)
    expect(readdirSync(directory)).toEqual(['backup.sqlite'])
  })

  it('does not call a published backup a failure when the temporary name cannot be removed, and does not lose the reason of a failed one behind a failed clean-up', () => {
    const directory = folder()
    const target = join(directory, 'backup.sqlite')
    const stuck = (path: string) => { if (path.endsWith('.partial')) throw codeError('EPERM'); NODE_STEPS.remove(path) }
    const result = backupDatabase(marked('stuck'), target, { ...NODE_STEPS, remove: stuck })
    expect(result.leftovers).toHaveLength(1)
    expect(result.leftovers[0]).toMatch(/\.partial$/)
    expect(verifyBackup(target).migrations).toBe(migrationCount)
    const other = join(directory, 'other.sqlite')
    const failure = failureOf(() => backupDatabase(marked('stuck-again'), other, { ...NODE_STEPS, remove: stuck, link: () => { throw codeError('ENOTSUP') } }))
    expect(failure.message).toContain('did not make a hard link (ENOTSUP)')
    expect(existsSync(other)).toBe(false)
  })

  it('publishes a whole, checked copy under the one name', () => {
    const directory = folder()
    const target = join(directory, 'backup.sqlite')
    const source = marked('only')
    const before = source.all('SELECT * FROM schema_migrations ORDER BY version')
    let shared: boolean | null = null
    const result = backupDatabase(source, target, withLink((from, to) => {
      NODE_STEPS.link(from, to)
      // A second name for the same file, not a move: the step that makes it is the one that refuses a taken name. A "look, then rename" would leave only one.
      shared = existsSync(from) && statSync(to).nlink === 2 && statSync(from).ino === statSync(to).ino
    }))
    expect(shared).toBe(true)
    expect(result).toMatchObject({ target, migrations: migrationCount, schemaVersion: Math.max(...readMigrations().map((file) => file.version)), leftovers: [] })
    expect(result.bytes).toBe(statSync(target).size)
    const copy = peek(target)
    expect(copy.all('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }])
    expect(copy.all('PRAGMA foreign_key_check')).toEqual([])
    expect(copy.all('SELECT * FROM schema_migrations ORDER BY version')).toEqual(before)
    expect(markerOf(target)).toBe('only')
    expect(readdirSync(directory)).toEqual(['backup.sqlite'])
    expect(statSync(target).nlink).toBe(1)
    expect(source.all('SELECT * FROM schema_migrations ORDER BY version')).toEqual(before)
  })
})

// ---- a process that is killed ------------------------------------------------------------------------------------------------------------

describe('a process that is killed in the middle of an evaluation (a real process, SIGKILL)', () => {
  it('leaves a sound database, its lock and its run recover together after the lease, and the slot is not run twice', async () => {
    const { server, path, references, close } = await live()
    const row = automationRow(server, references[0]!)
    const slot = slotNow(server)
    const startedAt = server.clock.now()
    const lease = { token: 'killed-process-token-0123456789', acquiredAt: iso(startedAt.getTime()), expiresAt: iso(startedAt.getTime() + EVALUATION_LEASE_MS) }
    await close()
    // The child holds the lock and a running run (both committed), and is in the middle of the transaction that would complete the run when it is killed.
    const script = join(folder(), 'killed.cjs')
    writeFileSync(
      script,
      `const { DatabaseSync } = require('node:sqlite')
const [path, json] = process.argv.slice(2)
const v = JSON.parse(json)
const db = new DatabaseSync(path)
db.exec('PRAGMA journal_mode = WAL')
db.prepare('INSERT INTO automation_evaluation_lock (id, token, acquired_at, expires_at) VALUES (1, ?, ?, ?)').run(v.token, v.acquiredAt, v.expiresAt)
db.prepare("INSERT INTO automation_runs (id, reference, automation_id, version, config_hash, type, trigger, simulated, slot, attempt, idempotency_key, status, started_at) VALUES ('killed-run-1', 'RUN-KILLED01', ?, ?, ?, ?, 'schedule', 0, ?, 1, ?, 'running', ?)").run(v.automationId, v.version, v.configHash, v.type, v.slot, 'schedule:' + v.slot + ':1', v.startedAt)
db.exec('BEGIN IMMEDIATE')
db.prepare("UPDATE automation_runs SET status = 'completed', finished_at = ?, duration_ms = 5 WHERE id = 'killed-run-1'").run(v.startedAt)
db.prepare('UPDATE automations SET last_run_at = ?, last_success_at = ? WHERE id = ?').run(v.startedAt, v.startedAt, v.automationId)
process.stdout.write('READY\\n')
setInterval(() => {}, 1000)
`,
    )
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script, path, JSON.stringify({ ...lease, automationId: row.id, version: row.version, configHash: row.config_hash, type: row.type, slot, startedAt: iso(startedAt.getTime()) })], { stdio: ['ignore', 'pipe', 'pipe'] })
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
    await new Promise<void>((resolve, reject) => {
      let output = ''
      child.stderr.on('data', (chunk) => void (output += String(chunk)))
      child.stdout.on('data', (chunk) => {
        if (String(chunk).includes('READY')) resolve()
      })
      child.once('exit', (code) => reject(new Error(`the child exited (${code}) before it was ready: ${output}`)))
    })
    child.kill('SIGKILL')
    await exited

    const restarted = await restart(path, startedAt)
    expect(soundness(restarted.db)).toEqual({ check: 'ok', foreignKeyViolations: 0 })
    // What was not committed is not there: the run is still "running", the automation has no last run, and the lock is the killed process's.
    expect(restarted.db.get('SELECT status FROM automation_runs WHERE id = ?', ['killed-run-1'])).toEqual({ status: 'running' })
    expect(restarted.db.get<{ last_run_at: string | null }>('SELECT last_run_at FROM automations WHERE id = ?', [row.id])!.last_run_at).toBeNull()
    expect(lockRow(restarted.db)!.token).toBe(lease.token)
    // The lock is respected until its lease is over, and the slot is settled by the run that was going, so nothing is run in its place.
    expect(() => evaluateDue(restarted.app.context, null)).toThrow(/evaluated right now/)
    restarted.clock.advance(EVALUATION_LEASE_MS - 1)
    expect(() => evaluateDue(restarted.app.context, null)).toThrow(/evaluated right now/)
    restarted.clock.advance(1)
    expect(evaluateDue(restarted.app.context, null)).toMatchObject({ scheduled: 1, ran: 0, failed: 0, notDue: 1, lockLost: false })
    expect(lockRow(restarted.db)).toBeUndefined()
    // After ten minutes the killed run is closed as interrupted; it is not a failed attempt and the slot is not run again.
    restarted.clock.advance(INTERRUPTED_AFTER_MS)
    expect(evaluateDue(restarted.app.context, null)).toMatchObject({ ran: 0, failed: 0, notDue: 1 })
    expect(scheduleRuns(restarted)).toEqual([{ automation_id: row.id, slot, attempt: 1, status: 'failed', idempotency_key: `schedule:${slot}:1`, reason: 'interrupted' }])
    expect(restarted.db.get<{ consecutive_failures: number }>('SELECT consecutive_failures FROM automations WHERE id = ?', [row.id])!.consecutive_failures).toBe(0)
  })
})

// ---- waiting slots through a restart ----------------------------------------------------------------------------------------------------

describe('the slots that were put off', () => {
  it('survive a restart and are run once, as their first attempt, when the automation is free', async () => {
    const { server, path, references, close } = await live()
    const reference = references[0]!
    const slot = slotNow(server)
    startManualRun(server, reference)
    expect(evaluateDue(server.app.context, null)).toMatchObject({ scheduled: 1, ran: 0, deferred: 1, failed: 0 })
    expect(server.db.all('SELECT slot FROM automation_pending_slots').map((r: any) => r.slot)).toEqual([slot])
    expect(scheduleRuns(server)).toEqual([])
    const at = server.clock.now()
    await close()
    const restarted = await restart(path, at)
    expect(restarted.db.all('SELECT slot FROM automation_pending_slots').map((r: any) => r.slot)).toEqual([slot])
    // Still busy after the restart: it keeps waiting, nothing is written to the runs.
    expect(evaluateDue(restarted.app.context, null)).toMatchObject({ ran: 0, deferred: 1 })
    expect(scheduleRuns(restarted)).toEqual([])
    restarted.db.run("UPDATE automation_runs SET status = 'completed', finished_at = ? WHERE id = 'manual-going-1'", [iso(restarted.clock.now().getTime())])
    expect(evaluateDue(restarted.app.context, null)).toMatchObject({ ran: 1, resumed: 1, deferred: 0, failed: 0 })
    expect(scheduleRuns(restarted).map((r) => `${r.slot}:${r.attempt}:${r.status}`)).toEqual([`${slot}:1:completed`])
    expect(restarted.db.all('SELECT * FROM automation_pending_slots')).toEqual([])
    expect(evaluateDue(restarted.app.context, null)).toMatchObject({ ran: 0, notDue: 1 })
  })

  it('are dropped, not run, when their run already exists (a crash between the run and the removal of its note), and the note of an automation that is switched off does not stay executable', async () => {
    const { server, references } = await live({ advanceDays: 2 })
    const reference = references[0]!
    const row = automationRow(server, reference)
    const old = iso(Date.parse(slotNow(server)) - DAY)
    // The run of the old slot completed, but the process died before it deleted the note.
    insertRun(server.db, 'leftover-1', row.id, { slot: old, key: `schedule:${old}:1` })
    server.db.run('INSERT INTO automation_pending_slots (automation_id, slot, config_hash, deferred_at) VALUES (?, ?, ?, ?)', [row.id, old, row.config_hash, iso(server.clock.now().getTime())])
    const result = evaluateDue(server.app.context, null)
    expect(result).toMatchObject({ ran: 1, resumed: 0, failed: 0 })
    expect(scheduleRuns(server).filter((r) => r.slot === old)).toHaveLength(1)
    expect(server.db.all('SELECT * FROM automation_pending_slots')).toEqual([])
    // A note of an automation that is no longer active is removed by the next evaluation before anything is looked at, and nothing runs for it.
    server.db.run('INSERT INTO automation_pending_slots (automation_id, slot, config_hash, deferred_at) VALUES (?, ?, ?, ?)', [row.id, iso(Date.parse(slotNow(server)) + DAY), row.config_hash, iso(server.clock.now().getTime())])
    server.db.run("UPDATE automations SET status = 'disabled' WHERE id = ?", [row.id])
    const runsBefore = server.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM automation_runs')!.n
    expect(evaluateDue(server.app.context, null)).toMatchObject({ scheduled: 0, ran: 0 })
    expect(server.db.all('SELECT * FROM automation_pending_slots')).toEqual([])
    expect(server.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM automation_runs')!.n).toBe(runsBefore)
  })

  it('are never more than three per automation, and the oldest are the ones kept, however many days the automation stays busy', async () => {
    const { server, references } = await live()
    const reference = references[0]!
    const slots: string[] = []
    const kept: number[] = []
    for (let day = 1; day <= 5; day += 1) {
      if (day > 1) server.clock.advance(DAY)
      slots.push(slotNow(server))
      // A manual run is going at every evaluation (the one of the day before was long ago closed as interrupted, so a new one is started).
      startManualRun(server, reference, `manual-day-${day}`)
      expect(evaluateDue(server.app.context, null)).toMatchObject({ ran: 0, failed: 0 })
      kept.push(server.db.all('SELECT slot FROM automation_pending_slots').length)
      expect(server.db.all('SELECT slot FROM automation_pending_slots ORDER BY slot').map((r: any) => r.slot)).toEqual(slots.slice(0, 3))
      server.db.run("UPDATE automation_runs SET status = 'completed', finished_at = ? WHERE id = ?", [iso(server.clock.now().getTime()), `manual-day-${day}`])
    }
    expect(kept).toEqual([1, 2, 3, 3, 3])
    expect(scheduleRuns(server)).toEqual([])
  })
})

// ---- the maintenance ----------------------------------------------------------------------------------------------------------------------

describe('the daily maintenance', () => {
  /** An old run that the purge removes, and a newer one that stays. */
  function oldRun(server: TestServer, automationId: string) {
    insertRun(server.db, 'old-purged-1', automationId, { slot: null, trigger: 'manual', key: 'manual:old-purged-1', startedAt: iso(server.clock.now().getTime() - 400 * DAY) })
    insertRun(server.db, 'recent-kept-1', automationId, { slot: null, trigger: 'manual', key: 'manual:recent-kept-1', startedAt: iso(server.clock.now().getTime() - DAY) })
  }
  const remaining = (server: TestServer) => server.db.all('SELECT id FROM automation_runs ORDER BY id').map((r: any) => r.id)

  it('tells an evaluation that was refused because another one holds the lock from one that failed, and in both cases still removes the old runs and does the rest', async () => {
    const { server, references } = await live()
    oldRun(server, automationRow(server, references[0]!).id)
    // Refused: another evaluation holds the lock.
    const token = acquireEvaluationLock(server.app.context)!
    const refused = runMaintenance(server.app.context)
    expect(refused.automationCenter).toEqual({ evaluation: null, purgedRuns: 1, failed: true, reason: 'already_evaluating' })
    expect(refused.expiredSessions).toEqual(expect.any(Number))
    expect(remaining(server)).toEqual(['recent-kept-1'])
    expect(server.logs.some((line) => line.includes('another evaluation holds the lock'))).toBe(true)
    expect(releaseEvaluationLock(server.app.context, token)).toBe(true)
    expect(runMaintenance(server.app.context).automationCenter).toMatchObject({ failed: false, reason: null, evaluation: { ran: 1 } })
  })

  it('reports a failed evaluation as an error, not as a busy lock, with the old runs removed, the lock released and no message of the error in the log', async () => {
    const { server, references } = await live()
    oldRun(server, automationRow(server, references[0]!).id)
    const real = server.db.all.bind(server.db)
    vi.spyOn(server.db, 'all').mockImplementation(((sql: string, params?: unknown[]) => {
      if (sql.includes("FROM automations WHERE status = 'active' AND schedule_kind <> 'none'")) throw new Error('disk I/O error at C:/secret/path/app.sqlite')
      return real(sql, params as never)
    }) as never)
    const result = runMaintenance(server.app.context)
    expect(result.automationCenter).toEqual({ evaluation: null, purgedRuns: 1, failed: true, reason: 'error' })
    expect(remaining(server)).toEqual(['recent-kept-1'])
    expect(lockRow(server.db)).toBeUndefined()
    const logged = server.logs.join('\n')
    expect(logged).toContain('the automation center could not be evaluated')
    expect(logged).not.toContain('disk I/O')
    expect(logged).not.toContain('secret/path')
    vi.restoreAllMocks()
    expect(runMaintenance(server.app.context).automationCenter).toMatchObject({ failed: false, reason: null, evaluation: { ran: 1 } })
  })

  it('keeps what the evaluation did when the removal of old runs fails, and says that something failed', async () => {
    const { server, references } = await live()
    oldRun(server, automationRow(server, references[0]!).id)
    const real = server.db.run.bind(server.db)
    vi.spyOn(server.db, 'run').mockImplementation(((sql: string, params?: unknown[]) => {
      if (sql.startsWith('DELETE FROM automation_runs')) throw new Error('database is locked')
      return real(sql, params as never)
    }) as never)
    const result = runMaintenance(server.app.context)
    expect(result.automationCenter).toMatchObject({ failed: true, reason: 'error', purgedRuns: 0, evaluation: { ran: 1, failed: 0 } })
    expect(scheduleRuns(server)).toHaveLength(1)
    expect(server.logs.join('\n')).toContain('the old runs of the automation center could not be removed')
    expect(server.logs.join('\n')).not.toContain('database is locked')
  })

  it('does not run twice for one slot when the maintenance is run again, and does nothing about a slot that is not due', async () => {
    const { server } = await live()
    expect(runMaintenance(server.app.context).automationCenter.evaluation).toMatchObject({ ran: 1, notDue: 0 })
    expect(runMaintenance(server.app.context).automationCenter.evaluation).toMatchObject({ ran: 0, notDue: 1 })
    expect(scheduleRuns(server)).toHaveLength(1)
  })

  it('has no scheduler, queue, worker or child process of its own: the Automation Center runs only when asked or when the maintenance asks', () => {
    const directory = join(ROOT, 'server', 'src', 'modules', 'automation')
    for (const file of readdirSync(directory).filter((name) => name.endsWith('.ts'))) {
      const code = readFileSync(join(directory, file), 'utf8').split(/\r?\n/).filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')
      expect(code, file).not.toMatch(/setInterval|setTimeout|worker_threads|child_process|node:cluster|new Worker|queueMicrotask|setImmediate/)
    }
    // The only timers of the server are the daily maintenance and the backup scheduler.
    const main = readFileSync(MAIN, 'utf8')
    expect(main.match(/setInterval\(/g)).toHaveLength(1)
    expect(main).toContain('}, DAY)')
  })
})
