import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Database } from '../../db/database.ts'
import { randomToken } from '../../lib/crypto.ts'

/**
 * The operator's backup (`cli.ts backup <file>`): a consistent single-file copy of the live database, made while the server runs (`VACUUM INTO` reads one consistent snapshot, WAL
 * included, which a copy of the main file alone would not).
 *
 * What makes the file at `target` trustworthy (TASK 46 and 46.1): it appears there only when it is complete and has been opened and checked, and it never replaces a file. The copy is
 * written under a name of its own (`<target>.<random>.partial`) in the same folder, checked (SQLite's integrity check, no broken foreign key, the same migrations as the source), written
 * through to the disk, and then published with a hard link, which is atomic and fails when the name is taken: of several backups that race for one name, exactly one gets it. A copy that
 * fails a step is removed; one cut short by a killed process or a power cut stays under the `.partial` name, which nothing mistakes for a backup. The filesystem of the target's folder
 * has to support hard links; where it does not, the backup fails and says so.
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
  /** Temporary names that could not be removed after the backup was published (the backup itself is complete). Normally empty. */
  leftovers: string[]
}

export class BackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackupError'
  }
}

/** What publishing a finished copy asks of the filesystem. Separate so that a test can stop between the checks and the publication, or make a step fail; the command uses `NODE_STEPS`. */
export interface PublishSteps {
  /** Writes the file's data through to the disk (SQLite does not do that for a `VACUUM INTO` copy). */
  flush(path: string): void
  /** Gives the finished copy a second name. Atomic, and it never replaces: when something has that name already it fails with `EEXIST`. */
  link(existing: string, name: string): void
  /** Removes a name. One that is not there is not an error. */
  remove(path: string): void
}

export const NODE_STEPS: PublishSteps = {
  flush(path) {
    const file = openSync(path, 'r+')
    try {
      fsyncSync(file)
    } finally {
      closeSync(file)
    }
  },
  link: linkSync,
  remove: (path) => rmSync(path, { force: true }),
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

/**
 * Gives the checked copy the name the operator asked for. A hard link is atomic and refuses a name that is taken. `rename` replaces a file that is there, and looking first and renaming
 * then leaves a gap in which another backup can take the name, so there is deliberately no fallback.
 */
function publish(partial: string, target: string, steps: PublishSteps): void {
  try {
    steps.link(partial, target)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown error'
    if (code === 'EEXIST') throw new BackupError(`${target} already exists (it appeared while the backup was being made); it was not replaced.`)
    throw new BackupError(`the backup could not be published at ${target}: the filesystem did not make a hard link (${code}). Nothing was written there; use a folder on a filesystem with hard links, such as NTFS or ext4.`)
  }
}

/** Removes this backup's own temporary name and whatever SQLite made beside it. Returns what could not be removed and never throws, so the reason a backup failed is not lost. */
function removeCopy(partial: string, steps: PublishSteps): string[] {
  const left: string[] = []
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    try {
      steps.remove(`${partial}${suffix}`)
    } catch {
      left.push(`${partial}${suffix}`)
    }
  }
  return left
}

/** Writes a verified copy of the database to `target`, which must not exist and is never replaced. Never changes the source. */
export function backupDatabase(db: Database, target: string, steps: PublishSteps = NODE_STEPS): BackupResult {
  // Only to refuse early, before a copy is made. It is not the guarantee: something can appear after this line, and `publish` is what refuses that.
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
    steps.flush(partial)
    const bytes = statSync(partial).size
    publish(partial, target, steps)
    // The copy now has two names; this takes the temporary one away. It cannot fail the backup: that is published.
    return { target, bytes, migrations: copy.migrations, schemaVersion: copy.schemaVersion, leftovers: removeCopy(partial, steps) }
  } catch (error) {
    removeCopy(partial, steps)
    throw error
  }
}
