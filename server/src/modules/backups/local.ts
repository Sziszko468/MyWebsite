import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Database } from '../../db/database.ts'
import type { Clock } from '../../lib/time.ts'
import { createBackupSet, DATABASE_NAME, ENCRYPTED_SUFFIX, MANIFEST_NAME, sha256Of, type BackupSummary, type Manifest } from './artifacts.ts'
import { BackupCryptoError, decryptBackup, isEncryptedBackup, keyIdOf } from './crypto.ts'
import { Attempt, NODE_STAGING_STEPS, type StagingSteps } from './staging.ts'

/**
 * Backups on a plain folder: the same files, in the same format, as the ones sent to Google Drive. This is what a restore drill uses
 * (download the day's folder from Drive, or make one here with `backup create`), and the commands behind it:
 *
 *   - `writeBackupToDirectory`: a backup into a new, empty folder.
 *   - `verifyBackupDirectory`: every file in the manifest is there, its size and SHA-256 are right, the database is a whole SQLite file.
 *   - `restoreBackup`: verifies, then writes the database (and the pictures) to NEW paths. It never overwrites anything and refuses the
 *     paths it is told are protected (the live database), so a drill cannot touch production by a slip of a path.
 *   - `decryptFile`: one encrypted file, by hand.
 *
 * A backup and a restore are prepared in a staging folder and checked there before anything gets its final name (`staging.ts`). What says
 * "finished" comes last: the manifest of a backup, the database of a restore. While the files around it are being placed, the folder
 * holds a marker file that says it is not finished. A backup folder that holds `INCOMPLETE_BACKUP` is rejected whatever else is in it:
 * removing that file is the last step of making a backup.
 *
 * Problems are reported by file name (a name in a backup is not a secret) and never by content.
 */

export const INCOMPLETE_BACKUP = '.backup-incomplete'
export const INCOMPLETE_RESTORE = '.restore-incomplete'
/** The database file and what SQLite keeps beside it: a restore takes none of these names, and never writes to the live ones. */
const DATABASE_NAMES = ['', '-wal', '-shm', '-journal']

export class RestoreError extends Error {
  readonly problems: readonly string[]
  constructor(message: string, problems: readonly string[] = []) {
    super(message)
    this.name = 'RestoreError'
    this.problems = problems
  }
}

const hasUnsafeSegment = (name: string): boolean => isAbsolute(name) || name.includes('\\') || name.split('/').some((part) => part === '' || part === '.' || part === '..')

/** For comparing paths, not for opening them. Case is ignored everywhere: refusing one path too many is the safe mistake. */
const comparable = (path: string): string => normalize(resolve(path)).toLowerCase()
const isWithin = (path: string, folder: string): boolean => {
  const base = comparable(folder)
  return comparable(path) === base || comparable(path).startsWith(base.endsWith(sep) ? base : `${base}${sep}`)
}
const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? 'unknown error'

/** The reason a backup or restore failed, with what it could not take back, if anything. */
function explain(error: unknown, left: string[], nothingDone: string): unknown {
  if (!(error instanceof Error)) return error
  if (!(error instanceof RestoreError)) error.message = `${error.message} ${nothingDone}`
  if (left.length > 0) error.message = `${error.message} These could not be removed, delete them by hand: ${left.join(', ')}.`
  return error
}

/** Refuses a destination that holds something already. */
function refuseUsedFolder(directory: string): void {
  if (!existsSync(directory)) return
  if (!statSync(directory).isDirectory() || readdirSync(directory).length > 0) throw new RestoreError(`${directory} is not empty; choose a new folder.`)
}

/**
 * Writes a backup into a folder that does not exist yet, or is empty. The whole backup is written to a staging folder beside it and has to
 * pass the checks of `backup verify` there; only then are the files given their names in the destination, the manifest last. A failure
 * leaves the destination as it was (absent, or empty).
 */
export async function writeBackupToDirectory(options: { db: Database; mediaDir: string; key: Buffer | null; clock: Clock; directory: string; steps?: Partial<StagingSteps> }): Promise<BackupSummary & { directory: string; files: string[]; warnings: string[] }> {
  const steps: StagingSteps = { ...NODE_STAGING_STEPS, ...options.steps }
  const directory = resolve(options.directory)
  // The staging folder is made beside the destination, and a root has nothing beside it.
  if (dirname(directory) === directory) throw new RestoreError(`${directory} is the root of a drive; choose a folder in it.`)
  if (isWithin(directory, options.mediaDir)) throw new RestoreError(`${directory} is inside the pictures folder, so the backup would contain itself; choose a folder outside it.`)
  refuseUsedFolder(directory)

  const attempt = new Attempt(steps)
  const written: string[] = []
  let summary: BackupSummary
  try {
    attempt.ensureFolders(dirname(directory))
    const staging = attempt.stage(`${directory}.writing-`)
    const set = createBackupSet({ db: options.db, mediaDir: options.mediaDir, key: options.key, clock: options.clock })
    for await (const file of set.files()) {
      if (hasUnsafeSegment(file.storedName)) throw new RestoreError('A file name in the backup is not acceptable.')
      const path = join(staging, ...file.storedName.split('/'))
      attempt.ensureFolders(dirname(path))
      steps.write(path, file.stored)
      steps.flush(path)
      written.push(file.storedName)
    }
    const checked = readBackup(staging, options.key, false, steps.inspect).report
    if (!checked.ok || checked.warnings.length > 0) throw new RestoreError('The backup that was written did not pass its own checks, so it was not published.', [...checked.problems, ...checked.warnings])

    publishBackup(attempt, staging, directory, written)
    summary = set.summary()
  } catch (error) {
    throw explain(error, attempt.undo(), 'No backup was made.')
  }

  // The marker is gone, so the backup is complete. Nothing below may take it back or call it a failure.
  const warnings: string[] = []
  try {
    attempt.flushFolder(directory)
  } catch (error) {
    warnings.push(`The folder ${directory} could not be flushed to the disk (${codeOf(error)}).`)
  }
  warnings.push(...attempt.finish())
  return { ...summary, directory, files: written, warnings }
}

/**
 * Gives the staged files their names in the destination. The marker is what only one writer can create. The manifest is the last of
 * `names` to be placed, and the folder counts as a backup only once the marker has been removed after it.
 */
function publishBackup(attempt: Attempt, staging: string, directory: string, names: readonly string[]): void {
  if (!existsSync(directory)) {
    try {
      attempt.claim(directory)
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw error
    }
  }
  refuseUsedFolder(directory)
  const taken = () => new RestoreError(`${directory} was taken by something else while the backup was being made; nothing there was replaced. Choose a new folder.`)
  try {
    attempt.mark(join(directory, INCOMPLETE_BACKUP), 'A backup is being written here, or one stopped before it finished. While this file exists the folder is not a backup, whatever else is in it.\n')
  } catch (error) {
    throw codeOf(error) === 'EEXIST' ? taken() : error
  }
  if (readdirSync(directory).some((name) => name !== INCOMPLETE_BACKUP)) throw taken()

  const manifest = names.at(-1)!
  const folders = new Set<string>([directory])
  const place = (name: string) => {
    const final = join(directory, ...name.split('/'))
    attempt.ensureFolders(dirname(final))
    folders.add(dirname(final))
    try {
      attempt.put(join(staging, ...name.split('/')), final)
    } catch (error) {
      throw codeOf(error) === 'EEXIST' ? taken() : error
    }
  }
  for (const name of names.slice(0, -1)) place(name)
  // Everything the manifest lists is on the disk under its name before the manifest is.
  for (const folder of folders) attempt.flushFolder(folder)
  place(manifest)
  attempt.flushFolder(directory)
  attempt.flushFolder(dirname(directory))
  // Only now, with everything on the disk. A folder with the marker is rejected, so a backup whose marker will not go was not made.
  attempt.unmark()
}

export interface BackupReport {
  ok: boolean
  /** Every problem makes the backup unusable as it is. */
  problems: string[]
  /** Things worth knowing that do not make it unusable (a file that is not in the manifest). */
  warnings: string[]
  manifest: Manifest | null
  encrypted: boolean
  keyId: string | null
  files: number
  databaseBytes: number
}

interface Loaded {
  report: BackupReport
  /** Plaintext by manifest name, of the files that passed: every one with `keepPictures`, otherwise the database only. */
  contents: Map<string, Buffer>
}

function locate(directory: string, name: string): string | null {
  const plain = join(directory, ...name.split('/'))
  if (existsSync(plain)) return plain
  const encrypted = `${plain}${ENCRYPTED_SUFFIX}`
  return existsSync(encrypted) ? encrypted : null
}

function walk(directory: string, prefix = ''): string[] {
  const names: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) names.push(...walk(join(directory, entry.name), `${prefix}${entry.name}/`))
    else if (entry.isFile()) names.push(`${prefix}${entry.name}`)
  }
  return names
}

function isManifest(value: unknown): value is Manifest {
  const m = value as Partial<Manifest> | null
  return typeof m === 'object' && m !== null && m.format === 1 && typeof m.encrypted === 'boolean' && typeof m.database === 'object' && m.database !== null && Array.isArray(m.media)
}

/** What SQLite itself says about a database file of this application. Opens it read-only. */
function inspectDatabase(file: string): { problems: string[]; version: number | null } {
  const problems: string[] = []
  let version: number | null = null
  try {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const integrity = (db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined)?.integrity_check
      if (integrity !== 'ok') problems.push(`${DATABASE_NAME}: SQLite's own integrity check did not say ok.`)
      version = (db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number | null } | undefined)?.version ?? null
      if (version === null) problems.push(`${DATABASE_NAME}: it has no migration history, so it is not this application's database.`)
    } finally {
      db.close()
    }
  } catch {
    problems.push(`${DATABASE_NAME}: SQLite could not open it.`)
  }
  return { problems, version }
}

/** Why a folder is not a finished backup, or null. Only `ENOENT` says there is no marker: any other failure leaves that unknown. */
function unfinished(root: string, inspect: StagingSteps['inspect']): string | null {
  try {
    inspect(join(root, INCOMPLETE_BACKUP))
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null
    return `${INCOMPLETE_BACKUP}: it could not be checked whether this backup is unfinished (${codeOf(error)}), so it is not accepted.`
  }
  return `${INCOMPLETE_BACKUP}: this folder is marked as unfinished (a backup into it did not complete), so it is not accepted. Make a new backup; do not just delete this file (docs/operations/RESTORE_DRILL.md).`
}

function readBackup(directory: string, key: Buffer | null, keepPictures: boolean, inspect: StagingSteps['inspect']): Loaded {
  const loaded = readFiles(directory, key, keepPictures)
  // The marker outweighs everything else in the folder. It is looked for after the files were read, whatever they turned out to be.
  const marked = existsSync(directory) && statSync(directory).isDirectory() ? unfinished(resolve(directory), inspect) : null
  if (marked) {
    loaded.report.problems.unshift(marked)
    loaded.report.ok = false
  }
  return loaded
}

/** What the files in the folder say about it. */
function readFiles(directory: string, key: Buffer | null, keepPictures: boolean): Loaded {
  const problems: string[] = []
  const warnings: string[] = []
  const contents = new Map<string, Buffer>()
  const passed = new Set<string>()
  const report: BackupReport = { ok: false, problems, warnings, manifest: null, encrypted: false, keyId: null, files: 0, databaseBytes: 0 }
  const root = resolve(directory)
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    problems.push('The backup folder does not exist.')
    return { report, contents }
  }

  /** Reads a stored file; decrypts it if it is encrypted. Null (with the problem recorded) when it cannot be read. */
  const open = (path: string, label: string): Buffer | null => {
    const bytes = readFileSync(path)
    if (!isEncryptedBackup(bytes)) return bytes
    if (!key) {
      problems.push(`${label}: the backup is encrypted; the key (BACKUP_ENCRYPTION_KEY) is needed.`)
      return null
    }
    try {
      return decryptBackup(key, bytes)
    } catch (error) {
      problems.push(`${label}: ${error instanceof BackupCryptoError ? error.message : 'it could not be decrypted.'}`)
      return null
    }
  }

  const manifestPath = locate(root, MANIFEST_NAME)
  if (!manifestPath) {
    problems.push(`${MANIFEST_NAME}: missing (it lists every file; without it the backup cannot be checked).`)
    return { report, contents }
  }
  const manifestBytes = open(manifestPath, MANIFEST_NAME)
  if (!manifestBytes) return { report, contents }
  let manifest: unknown
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8'))
  } catch {
    manifest = null
  }
  if (!isManifest(manifest)) {
    problems.push(`${MANIFEST_NAME}: not a manifest this program wrote.`)
    return { report, contents }
  }
  report.manifest = manifest
  report.encrypted = manifest.encrypted
  report.keyId = manifest.keyId
  if (manifest.encrypted && key && manifest.keyId !== null && manifest.keyId !== keyIdOf(key)) warnings.push('The key given is not the one named in the manifest.')

  const entries = [manifest.database, ...manifest.media]
  for (const entry of entries) {
    const name = typeof entry?.name === 'string' ? entry.name : ''
    if (name === '' || hasUnsafeSegment(name) || (name !== DATABASE_NAME && !name.startsWith('media/'))) {
      problems.push(`${name || '(no name)'}: the manifest names a file this program would never write.`)
      continue
    }
    const path = locate(root, name)
    if (!path) {
      problems.push(`${name}: missing.`)
      continue
    }
    const plain = open(path, name)
    if (!plain) continue
    if (plain.byteLength !== entry.size) problems.push(`${name}: the size is ${plain.byteLength}, the manifest says ${entry.size}.`)
    else if (sha256Of(plain) !== entry.sha256) problems.push(`${name}: the SHA-256 is not the one in the manifest (the file was changed or damaged).`)
    else {
      passed.add(name)
      // Only a restore needs the pictures afterwards; checking a backup holds one of them at a time.
      if (keepPictures || name === DATABASE_NAME) contents.set(name, plain)
    }
    if (manifest.encrypted !== isEncryptedBackup(readFileSync(path))) warnings.push(`${name}: stored ${manifest.encrypted ? 'without' : 'with'} encryption although the manifest says the opposite.`)
  }

  const known = new Set(entries.flatMap((entry) => (typeof entry?.name === 'string' ? [entry.name, `${entry.name}${ENCRYPTED_SUFFIX}`] : [])))
  // The marker is not an ignored file: `readBackup` rejects the folder for it.
  known.add(MANIFEST_NAME).add(`${MANIFEST_NAME}${ENCRYPTED_SUFFIX}`).add(INCOMPLETE_BACKUP)
  for (const name of walk(root)) if (!known.has(name)) warnings.push(`${name}: not in the manifest (ignored).`)

  // The database must be a whole SQLite file, not only the right bytes: open it read-only and let SQLite check itself.
  const database = contents.get(DATABASE_NAME)
  if (database) {
    report.databaseBytes = database.byteLength
    const scratch = mkdtempSync(join(tmpdir(), 'cc-backup-verify-'))
    try {
      const file = join(scratch, DATABASE_NAME)
      writeFileSync(file, database)
      const found = inspectDatabase(file)
      problems.push(...found.problems)
      if (found.version !== null && found.version !== manifest.schemaVersion) warnings.push(`${DATABASE_NAME}: schema version ${found.version}, the manifest says ${manifest.schemaVersion}.`)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }

  report.files = passed.size
  report.ok = problems.length === 0
  return { report, contents }
}

/** Checks a backup folder (downloaded from Drive, or made by `writeBackupToDirectory`) without changing anything. */
export function verifyBackupDirectory(directory: string, key: Buffer | null, steps: Partial<StagingSteps> = {}): BackupReport {
  return readBackup(directory, key, false, steps.inspect ?? NODE_STAGING_STEPS.inspect).report
}

export interface RestoreResult {
  database: string
  databaseBytes: number
  media: { directory: string; files: number } | null
  /** Things that did not go as they should after the restore was complete (a temporary file that would not go). Normally empty. */
  warnings: string[]
}

/** Refuses a database path where something is (the file or what SQLite keeps beside it). */
function refuseTakenDatabase(target: string): void {
  if (DATABASE_NAMES.some((suffix) => existsSync(`${target}${suffix}`))) throw new RestoreError(`${target} already exists; a restore never overwrites. Choose a new file.`)
}

function refuseTakenMedia(mediaTarget: string): void {
  if (!existsSync(mediaTarget)) return
  const full = !statSync(mediaTarget).isDirectory() || readdirSync(mediaTarget).length > 0
  throw new RestoreError(`${mediaTarget} already exists${full ? ' and is not empty' : ''}; choose a new folder.`)
}

/** The paths a restore is asked to write, before anything is read or made. */
function refuseUnsafePaths(directory: string, target: string, mediaTarget: string | null, protectedPaths: readonly string[]): void {
  const protectedNames = protectedPaths.filter((path) => path !== ':memory:').flatMap((path) => DATABASE_NAMES.map((suffix) => comparable(`${resolve(path)}${suffix}`)))
  if ([target, mediaTarget].some((path) => path !== null && protectedNames.includes(comparable(path)))) throw new RestoreError('That is the live database. A restore never writes to it: restore to a new file.')
  if ([target, mediaTarget].some((path) => path !== null && isWithin(path, directory))) throw new RestoreError('A restore writes outside the backup folder, which stays as it is: choose another place.')
  if (mediaTarget !== null && (isWithin(target, mediaTarget) || isWithin(mediaTarget, target) || DATABASE_NAMES.some((suffix) => comparable(mediaTarget) === comparable(`${target}${suffix}`)))) {
    throw new RestoreError('The database and the pictures need places of their own: one of the two paths is inside the other.')
  }
  refuseTakenDatabase(target)
  if (mediaTarget !== null) refuseTakenMedia(mediaTarget)
}

/**
 * Restores a verified backup to NEW paths: the database to `target`, the pictures, if `mediaTarget` is given, into that folder. Nothing that
 * exists is overwritten, and a path in `protectedPaths` (the live database's) is refused whatever else is true.
 *
 * Both are first written and checked in staging folders beside their destinations. Then the pictures are placed, and the database is given
 * its name LAST, with a hard link: the database at `target` is what says the restore happened. There is no way to publish two paths in one
 * step, so a process that is killed in between leaves a pictures folder (marked as unfinished while it is being filled) and no database.
 */
export function restoreBackup(options: { directory: string; key: Buffer | null; target: string; mediaTarget?: string; protectedPaths?: readonly string[]; steps?: Partial<StagingSteps> }): RestoreResult {
  const steps: StagingSteps = { ...NODE_STAGING_STEPS, ...options.steps }
  const target = resolve(options.target)
  const mediaTarget = options.mediaTarget ? resolve(options.mediaTarget) : null
  refuseUnsafePaths(resolve(options.directory), target, mediaTarget, options.protectedPaths ?? [])

  const { report, contents } = readBackup(options.directory, options.key, true, steps.inspect)
  if (!report.ok || !report.manifest) throw new RestoreError('The backup did not pass its checks, so nothing was restored.', report.problems)
  const database = contents.get(DATABASE_NAME)
  if (!database) throw new RestoreError('The backup has no database.')

  const pictures = new Map(report.manifest.media.map((entry) => [entry.name.slice('media/'.length), entry]))
  const attempt = new Attempt(steps)
  try {
    // 1. Everything into staging, and read back from the disk before any of it is offered.
    attempt.ensureFolders(dirname(target))
    const staged = join(attempt.stage(`${target}.restoring-`), DATABASE_NAME)
    steps.write(staged, database)
    steps.flush(staged)
    if (sha256Of(readFileSync(staged)) !== report.manifest.database.sha256) throw new RestoreError('The database did not read back as it was written, so nothing was restored.')
    const found = inspectDatabase(staged)
    if (found.problems.length > 0) throw new RestoreError('The staged database did not pass its checks, so nothing was restored.', found.problems)

    let stagedMedia: string | null = null
    if (mediaTarget) {
      attempt.ensureFolders(dirname(mediaTarget))
      stagedMedia = attempt.stage(`${mediaTarget}.restoring-`)
      for (const [name, entry] of pictures) {
        const path = join(stagedMedia, ...name.split('/'))
        if (!path.startsWith(`${stagedMedia}${sep}`)) throw new RestoreError('A picture name leads outside the folder.')
        attempt.ensureFolders(dirname(path))
        steps.write(path, contents.get(entry.name)!)
        steps.flush(path)
      }
      const onDisk = walk(stagedMedia)
      const wrong = [...pictures].filter(([name, entry]) => !onDisk.includes(name) || sha256Of(readFileSync(join(stagedMedia!, ...name.split('/')))) !== entry.sha256).map(([, entry]) => `${entry.name}: it did not read back as it was written.`)
      if (wrong.length > 0 || onDisk.length !== pictures.size) throw new RestoreError('The staged pictures did not pass their checks, so nothing was restored.', wrong)
    }

    // 2. The pictures, under their names, in a folder that is this attempt's own.
    refuseTakenDatabase(target)
    if (mediaTarget && stagedMedia) publishMedia(attempt, stagedMedia, mediaTarget, [...pictures.keys()], target)

    // 3. The database, last. A hard link or nothing: it has to appear whole and in one step.
    refuseTakenDatabase(target)
    try {
      steps.link(staged, target)
    } catch (error) {
      const code = codeOf(error)
      if (code === 'EEXIST') throw new RestoreError(`${target} already exists; a restore never overwrites. Choose a new file.`)
      throw new RestoreError(`The database could not be published at ${target}: the filesystem did not make a hard link (${code}). Nothing was written there; restore into a folder on a filesystem with hard links.`)
    }
  } catch (error) {
    throw explain(error, attempt.undo(), 'Nothing was restored.')
  }

  // The restore is complete here. Nothing below may take it back or call it a failure.
  const warnings: string[] = []
  try {
    attempt.flushFolder(dirname(target))
  } catch (error) {
    warnings.push(`The folder of ${target} could not be flushed to the disk (${codeOf(error)}).`)
  }
  warnings.push(...attempt.finish())
  return { database: target, databaseBytes: database.byteLength, media: mediaTarget ? { directory: mediaTarget, files: pictures.size } : null, warnings }
}

function publishMedia(attempt: Attempt, staged: string, mediaTarget: string, names: readonly string[], database: string): void {
  try {
    attempt.claim(mediaTarget)
  } catch (error) {
    if (codeOf(error) !== 'EEXIST') throw error
    throw new RestoreError(`${mediaTarget} already exists (it appeared while the restore was being prepared); nothing there was changed. Choose a new folder.`)
  }
  attempt.mark(join(mediaTarget, INCOMPLETE_RESTORE), `A restore is being written here. It is finished only if this database file exists: ${database}\n`)
  const folders = new Set<string>([mediaTarget])
  for (const name of names) {
    const final = join(mediaTarget, ...name.split('/'))
    attempt.ensureFolders(dirname(final))
    folders.add(dirname(final))
    try {
      attempt.put(join(staged, ...name.split('/')), final)
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw error
      throw new RestoreError(`${final} appeared while the restore was being made; it was not replaced.`)
    }
  }
  for (const folder of folders) attempt.flushFolder(folder)
  attempt.flushFolder(dirname(mediaTarget))
}

/** Decrypts one file, the way the documentation says to do it by hand; writes a new file only. */
export function decryptFile(input: string, output: string, key: Buffer): { bytes: number } {
  const out = resolve(output)
  if (existsSync(out)) throw new RestoreError(`${out} already exists; choose a new file name.`)
  const plain = decryptBackup(key, readFileSync(resolve(input)))
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, plain, { flag: 'wx' })
  return { bytes: plain.byteLength }
}
