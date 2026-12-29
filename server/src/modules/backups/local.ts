import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Database } from '../../db/database.ts'
import { randomToken } from '../../lib/crypto.ts'

/**
 * The operator's backup (`cli.ts backup <file>`): a consistent single-file copy of the live database, made while the server runs (`VACUUM INTO` reads one consistent snapshot, WAL
 * included, which a copy of the main file alone would not).
 *
 * What makes the file at `target` trustworthy (TASK 46): it appears there only when it is complete and has been opened and checked. The copy is written under a name of its own
 * (`<target>.<random>.partial`), checked (SQLite's integrity check, no broken foreign key, the same migrations as the source), and only then renamed to `target`. A copy that was cut short
 * (a full disk, a killed process, a power cut) or that fails the check is removed, or is left under the `.partial` name that nothing mistakes for a backup: the file the operator asked for
 * either does not exist or is a whole, checked copy.
 *
 * This opens nothing for writing and applies no migration: a backup of an older database is a backup of that older database (see `cli.ts`).
 */

export interface BackupResult {
  target: string
  bytes: number
  /** The migrations the copy records (the schema version is the highest of them). */
  migrations: number
  /** The highest migration version the copy records. */
  schemaVersion: number
}

export class BackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackupError'
  }
}

/** Opens the copy read-only and checks it. Returns what it holds, or throws a BackupError that says what is wrong. */
export function verifyBackup(path: string): { migrations: number; schemaVersion: number } {
  let copy: DatabaseSync | null = null
  try {
    copy = new DatabaseSync(path, { readOnly: true })
    const integrity = copy.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check: string }>
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') throw new BackupError('the copy failed SQLite\'s integrity check')
    const broken = copy.prepare('PRAGMA foreign_key_check').all()
    if (broken.length > 0) throw new BackupError(`the copy has ${broken.length} row(s) that break a foreign key`)
    const table = copy.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()
    if (!table) throw new BackupError('the copy has no schema_migrations table: it is not a database of this application')
    const row = copy.prepare('SELECT COUNT(*) AS migrations, COALESCE(MAX(version), 0) AS version FROM schema_migrations').get() as { migrations: number; version: number }
    return { migrations: Number(row.migrations), schemaVersion: Number(row.version) }
  } catch (error) {
    if (error instanceof BackupError) throw error
    throw new BackupError(`the copy could not be read: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    try {
      copy?.close()
    } catch {
      // Already closed.
    }
  }
}

/** Writes a verified copy of the database to `target`, which must not exist. Never changes the source. */
export function backupDatabase(db: Database, target: string): BackupResult {
  if (existsSync(target)) throw new BackupError(`${target} already exists; choose a new file name.`)
  let source: { migrations: number; version: number } | undefined
  try {
    source = db.get<{ migrations: number; version: number }>('SELECT COUNT(*) AS migrations, COALESCE(MAX(version), 0) AS version FROM schema_migrations')
  } catch {
    throw new BackupError('the database has no schema_migrations table: it is not a database of this application (is DATABASE_PATH right?)')
  }
  mkdirSync(dirname(target), { recursive: true })
  const partial = `${target}.${randomToken(6)}.partial`
  try {
    db.run('VACUUM INTO ?', [partial])
    const copy = verifyBackup(partial)
    if (source && (copy.migrations !== Number(source.migrations) || copy.schemaVersion !== Number(source.version))) throw new BackupError('the copy does not record the same migrations as the database')
    // `renameSync` over an existing file would replace it on some systems: it was refused above, and a file that appeared meanwhile is refused here.
    if (existsSync(target)) throw new BackupError(`${target} appeared while the backup was being made; it was not replaced.`)
    renameSync(partial, target)
    return { target, bytes: statSync(target).size, migrations: copy.migrations, schemaVersion: copy.schemaVersion }
  } catch (error) {
    // The copy and whatever SQLite made beside it while it was opened to be checked (a copy that was itself in WAL mode gets -wal and -shm files).
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(`${partial}${suffix}`, { force: true })
    throw error
  }
}
