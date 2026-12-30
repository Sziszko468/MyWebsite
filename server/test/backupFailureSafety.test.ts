import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, parse, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Database } from '../src/db/database.ts'
import { migrate } from '../src/db/migrate.ts'
import { DATABASE_NAME, createBackupSet, sha256Of } from '../src/modules/backups/artifacts.ts'
import { parseBackupKey } from '../src/modules/backups/crypto.ts'
import { INCOMPLETE_BACKUP, INCOMPLETE_RESTORE, restoreBackup, verifyBackupDirectory, writeBackupToDirectory } from '../src/modules/backups/local.ts'
import { NODE_STAGING_STEPS, type StagingSteps } from '../src/modules/backups/staging.ts'
import { TEST_KEY_TEXT, cleanScratch, scratch, setupBackup, type BackupSetup } from './driveKit.ts'
import { TestClock } from './helpers.ts'

/**
 * TASK 48.1: a restore or a folder backup that fails half way must not leave something that looks finished, and must not touch what was
 * there before. Faults are injected into the filesystem steps, races are made by running the other attempt from inside a step, and real
 * processes meet at a barrier; nothing here waits a fixed time and hopes.
 *
 * What this proves is the order of the steps and what is left after each of them fails, on the filesystem the tests run on. It does not
 * prove anything about a particular disk (Render's, a USB stick) or about power loss.
 */

// Each test here boots a server, makes real backups on disk and some start processes: the default five seconds is not a budget for that on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const KEY = parseBackupKey(TEST_KEY_TEXT)!
const ROOT = join(import.meta.dirname, '..', '..')
let current: BackupSetup | null = null
const children: ChildProcess[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const child of children.splice(0)) child.kill()
  await current?.server.close()
  current = null
  cleanScratch()
})

const fault = (code = 'EIO') => Object.assign(new Error(`${code} (injected)`), { code })

/** The real steps, except that `step` fails whenever `when` says so (it is told the step's one or two paths). `fired` counts the failures. */
function failing(step: keyof StagingSteps, when: (path: string, other: string) => boolean, code = 'EIO') {
  const fired = { count: 0 }
  const real = NODE_STAGING_STEPS[step] as (a: unknown, b?: unknown) => unknown
  const steps = {
    [step]: (a: string, b?: unknown) => {
      if (when(a, typeof b === 'string' ? b : '')) {
        fired.count += 1
        throw fault(code)
      }
      return real(a, b)
    },
  } as Partial<StagingSteps>
  return { steps, fired }
}

/** A step that "succeeds" and writes less than it was given: what only reading the file back can notice. */
function shortWrite(which: (path: string) => boolean) {
  const fired = { count: 0 }
  const steps: Partial<StagingSteps> = {
    write: (path, bytes) => {
      if (which(path)) {
        fired.count += 1
        NODE_STAGING_STEPS.write(path, bytes.subarray(0, bytes.length - 1))
      } else NODE_STAGING_STEPS.write(path, bytes)
    },
  }
  return { steps, fired }
}

/** True on the n-th time `matches` is. */
const nth = (n: number, matches: (path: string, other: string) => boolean) => {
  let seen = 0
  return (path: string, other: string) => matches(path, other) && (seen += 1) === n
}

/** Every file (with the hash of its bytes) and folder under a path: two equal trees mean nothing was touched. */
function tree(root: string, prefix = ''): string[] {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? [`${prefix}${entry.name}/`, ...tree(join(root, entry.name), `${prefix}${entry.name}/`)] : [`${prefix}${entry.name} ${sha256Of(readFileSync(join(root, entry.name)))}`]))
    .sort()
}

const settingOf = (database: string, key: string): string | undefined => {
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value
  } finally {
    db.close()
  }
}

const PICTURES = [join('a1b2.png'), join('nested', 'c3d4.webp')]

async function source(key: Buffer | null = null): Promise<{ t: BackupSetup; backup: string }> {
  const t = await setupBackup({ key })
  current = t
  const backup = join(scratch('cc-481-source-'), 'backup')
  await writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key, clock: t.server.clock, directory: backup })
  return { t, backup }
}

/** A restore that finished: the database opens and holds the row, the pictures are the originals, and no marker is left. */
function expectRestored(t: BackupSetup, database: string, media: string) {
  expect(settingOf(database, 'audit.probe')).toBe('1')
  for (const picture of PICTURES) expect(readFileSync(join(media, picture))).toEqual(readFileSync(join(t.mediaDir, picture)))
  expect(existsSync(join(media, INCOMPLETE_RESTORE))).toBe(false)
}

// ---- restore --------------------------------------------------------------------------------------------------------------------

describe('a restore that fails leaves nothing that looks restored', () => {
  interface Place {
    target: string
    media: string
  }
  const inDatabaseStage = (path: string) => path.includes('app.sqlite.restoring-')
  const stagedDatabase = (path: string) => inDatabaseStage(path) && path.endsWith(DATABASE_NAME)
  const inMediaStage = (path: string) => path.includes('media.restoring-')
  const stagedPicture = (path: string) => inMediaStage(path) && /\.(png|webp)$/.test(path)
  /** Placing a picture under its final name: both ways of doing it fail. */
  const placing = (which: (name: string) => boolean): { steps: Partial<StagingSteps>; fired: { count: number } } => {
    const link = failing('link', (_from, to) => which(to), 'EIO')
    const copy = failing('copy', (_from, to) => which(to), 'ENOSPC')
    return { steps: { ...link.steps, ...copy.steps }, fired: copy.fired }
  }

  const failures: [string, (place: Place) => { steps: Partial<StagingSteps>; fired: { count: number } }][] = [
    ['creating the staging folder of the database', () => failing('stage', (prefix) => inDatabaseStage(prefix), 'EACCES')],
    ['writing the database', () => failing('write', stagedDatabase, 'ENOSPC')],
    ['flushing the database', () => failing('flush', stagedDatabase)],
    ['verifying the database (it reads back short)', () => shortWrite(stagedDatabase)],
    ['creating the staging folder of the pictures', () => failing('stage', (prefix) => inMediaStage(prefix), 'ENOSPC')],
    ['creating a folder for the pictures', () => failing('claim', (path) => inMediaStage(path) && path.endsWith('nested'))],
    ['writing the first picture', () => failing('write', nth(1, stagedPicture), 'ENOSPC')],
    ['writing a later picture', () => failing('write', nth(2, stagedPicture), 'ENOSPC')],
    ['verifying a picture (it reads back short)', () => shortWrite((path) => stagedPicture(path) && path.endsWith('.webp'))],
    ['creating the pictures folder', (place) => failing('claim', (path) => path === place.media, 'EACCES')],
    ['writing the marker of an unfinished restore', () => failing('write', (path) => path.endsWith(INCOMPLETE_RESTORE))],
    ['placing the first picture', (place) => placing((name) => name === join(place.media, 'a1b2.png'))],
    ['placing a later picture', (place) => placing((name) => name === join(place.media, 'nested', 'c3d4.webp'))],
    ['flushing the pictures folder', (place) => failing('flushFolder', (path) => path === place.media)],
    ['publishing the database', (place) => failing('link', (_from, to) => to === place.target, 'EPERM')],
  ]

  it.each(failures)('failing while %s: no database, no pictures folder, nothing else changed, and a new attempt succeeds', async (_stage, inject) => {
    const { t, backup } = await source()
    const place = scratch('cc-481-restore-')
    writeFileSync(join(place, 'keep.txt'), 'somebody else\u0000wrote this')
    const before = { place: tree(place), backup: tree(backup) }
    const target = join(place, 'app.sqlite')
    const media = join(place, 'media')
    const { steps, fired } = inject({ target, media })

    expect(() => restoreBackup({ directory: backup, key: null, target, mediaTarget: media, steps })).toThrow()
    expect(fired.count, 'the fault was injected').toBeGreaterThan(0)
    expect(existsSync(target)).toBe(false)
    expect(existsSync(media)).toBe(false)
    expect(tree(place)).toEqual(before.place)
    expect(tree(backup)).toEqual(before.backup)

    const again = restoreBackup({ directory: backup, key: null, target: join(place, 'again.sqlite'), mediaTarget: join(place, 'again-media') })
    expect(again).toMatchObject({ media: { files: 2 }, warnings: [] })
    expectRestored(t, again.database, again.media!.directory)
    expect(readdirSync(place).sort()).toEqual(['again-media', 'again.sqlite', 'keep.txt'])
  })

  it('publishes nothing when the staged database reads back as a different database, even a sound one', async () => {
    const { backup } = await source()
    const place = scratch('cc-481-other-')
    const steps: Partial<StagingSteps> = {
      flush: (path) => {
        if (stagedDatabase(path)) {
          const db = new DatabaseSync(path)
          db.exec("UPDATE settings SET value = 'changed on the way' WHERE key = 'audit.probe'")
          db.close()
        }
        NODE_STAGING_STEPS.flush(path)
      },
    }
    expect(() => restoreBackup({ directory: backup, key: null, target: join(place, 'app.sqlite'), steps })).toThrow(/did not read back as it was written/)
    expect(readdirSync(place)).toEqual([])
  })

  it('takes back the folders it had to create on the way, and only those', async () => {
    const { backup } = await source()
    const place = scratch('cc-481-nested-')
    const target = join(place, 'new', 'deeper', 'app.sqlite')
    const { steps } = failing('link', (_from, to) => to === target, 'ENOTSUP')
    expect(() => restoreBackup({ directory: backup, key: null, target, mediaTarget: join(place, 'other', 'media'), steps })).toThrow(/did not make a hard link \(ENOTSUP\)/)
    expect(readdirSync(place)).toEqual([])
  })

  it('works the same with an encrypted backup: a failure after decryption leaves no plain copy behind', async () => {
    const { t, backup } = await source(KEY)
    const place = scratch('cc-481-encrypted-')
    const target = join(place, 'app.sqlite')
    const media = join(place, 'media')
    const { steps } = failing('write', nth(2, stagedPicture), 'ENOSPC')
    expect(() => restoreBackup({ directory: backup, key: KEY, target, mediaTarget: media, steps })).toThrow(/ENOSPC.*Nothing was restored/)
    expect(tree(place)).toEqual([])
    const done = restoreBackup({ directory: backup, key: KEY, target, mediaTarget: media })
    expectRestored(t, done.database, media)
  })

  it('says what it could not remove, keeps the reason it failed, and still publishes no database', async () => {
    const { t, backup } = await source()
    const place = scratch('cc-481-stuck-')
    const target = join(place, 'app.sqlite')
    const media = join(place, 'media')
    const link = failing('link', (_from, to) => to === target, 'EPERM')
    const stuck = failing('removeStage', () => true, 'EBUSY')
    let message = ''
    try {
      restoreBackup({ directory: backup, key: null, target, mediaTarget: media, steps: { ...link.steps, ...stuck.steps } })
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toMatch(/did not make a hard link \(EPERM\)/)
    expect(message).toMatch(/could not be removed, delete them by hand: .*restoring-/)
    expect(existsSync(target)).toBe(false)
    expect(existsSync(media)).toBe(false)
    // What is left are staging folders, under names that say so.
    expect(readdirSync(place).every((name) => name.includes('.restoring-'))).toBe(true)
    const again = restoreBackup({ directory: backup, key: null, target, mediaTarget: media })
    expectRestored(t, again.database, media)
  })

  it('leaves the unfinished marker in a pictures folder it could not empty, with no database beside it', async () => {
    const { backup } = await source()
    const place = scratch('cc-481-half-')
    const target = join(place, 'app.sqlite')
    const media = join(place, 'media')
    const link = failing('link', (_from, to) => to === target, 'EPERM')
    const stuck = failing('remove', (path) => path === join(media, 'a1b2.png'), 'EBUSY')
    expect(() => restoreBackup({ directory: backup, key: null, target, mediaTarget: media, steps: { ...link.steps, ...stuck.steps } })).toThrow(/a1b2\.png/)
    expect(existsSync(target)).toBe(false)
    expect(readdirSync(media).sort()).toEqual([INCOMPLETE_RESTORE, 'a1b2.png'])
    expect(readFileSync(join(media, INCOMPLETE_RESTORE), 'utf8')).toContain(target)
  })

  it.each([['a picture', 'a1b2.png'], ['the marker', INCOMPLETE_RESTORE]])('takes back %s that was only half written, or says that it could not', async (_name, file) => {
    const { backup } = await source()
    const place = scratch('cc-481-partial-')
    const target = join(place, 'app.sqlite')
    const media = join(place, 'media')
    /** Creates the file, writes a little and fails, the way a disk that fills up does. */
    const half = (path: string) => {
      writeFileSync(path, 'half', { flag: 'wx' })
      throw fault('ENOSPC')
    }
    const steps: Partial<StagingSteps> = {
      link: (from, to) => {
        if (to.startsWith(media)) throw fault('ENOTSUP')
        NODE_STAGING_STEPS.link(from, to)
      },
      copy: (from, to) => (to === join(media, file) ? half(to) : NODE_STAGING_STEPS.copy(from, to)),
      write: (path, bytes) => (path === join(media, file) ? half(path) : NODE_STAGING_STEPS.write(path, bytes)),
    }
    expect(() => restoreBackup({ directory: backup, key: null, target, mediaTarget: media, steps })).toThrow(/ENOSPC/)
    expect(readdirSync(place)).toEqual([])

    const stuck: Partial<StagingSteps> = { ...steps, ...failing('remove', (path) => path === join(media, file), 'EBUSY').steps }
    expect(() => restoreBackup({ directory: backup, key: null, target, mediaTarget: media, steps: stuck })).toThrow(new RegExp(`ENOSPC.*delete them by hand: .*${file.replace(/\./g, '\\.')}`))
    expect(existsSync(target)).toBe(false)
    expect(readdirSync(media)).toContain(file)
  })

  it('restores a backup that has no pictures into an empty pictures folder', async () => {
    const t = await setupBackup()
    current = t
    rmSync(t.mediaDir, { recursive: true, force: true })
    const backup = join(scratch('cc-481-nopictures-'), 'backup')
    await writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory: backup })
    const place = scratch('cc-481-nopictures-restore-')
    const result = restoreBackup({ directory: backup, key: null, target: join(place, 'app.sqlite'), mediaTarget: join(place, 'media') })
    expect(result).toMatchObject({ media: { files: 0 }, warnings: [] })
    expect(readdirSync(join(place, 'media'))).toEqual([])
    expect(settingOf(result.database, 'audit.probe')).toBe('1')
  })

  it('does not call a finished restore a failure when its own temporary files will not go', async () => {
    const { t, backup } = await source()
    const place = scratch('cc-481-after-')
    const steps = { ...failing('removeStage', () => true, 'EBUSY').steps, ...failing('remove', (path) => path.endsWith(INCOMPLETE_RESTORE), 'EBUSY').steps }
    const result = restoreBackup({ directory: backup, key: null, target: join(place, 'app.sqlite'), mediaTarget: join(place, 'media'), steps })
    expect(result.warnings).toHaveLength(3)
    expect(result.warnings.every((warning) => warning.includes('delete it by hand'))).toBe(true)
    expect(settingOf(result.database, 'audit.probe')).toBe('1')
    expect(readFileSync(join(place, 'media', 'a1b2.png'))).toEqual(readFileSync(join(t.mediaDir, 'a1b2.png')))
  })

  it('copies the pictures where no hard link is made, and still refuses to publish the database without one', async () => {
    const { t, backup } = await source()
    const place = scratch('cc-481-nolink-')
    const target = join(place, 'app.sqlite')
    const media = join(place, 'media')
    const nowhere = failing('link', () => true, 'EPERM')
    expect(() => restoreBackup({ directory: backup, key: null, target, mediaTarget: media, steps: nowhere.steps })).toThrow(/did not make a hard link \(EPERM\)/)
    expect(tree(place)).toEqual([])

    const picturesOnly = failing('link', (_from, to) => to !== target, 'EXDEV')
    const result = restoreBackup({ directory: backup, key: null, target, mediaTarget: media, steps: picturesOnly.steps })
    expect(picturesOnly.fired.count).toBe(2)
    expectRestored(t, result.database, media)
  })
})

describe('a restore never takes a name that is in use', () => {
  it('refuses what is there already, byte for byte unchanged: the database, what SQLite keeps beside it, and any pictures folder', async () => {
    const { backup } = await source()
    const place = scratch('cc-481-taken-')
    for (const name of ['old.sqlite', 'wal.sqlite-wal', 'shm.sqlite-shm', 'journal.sqlite-journal', 'a-file']) writeFileSync(join(place, name), `PRECIOUS ${name}`)
    mkdirSync(join(place, 'empty-media'))
    mkdirSync(join(place, 'used-media'))
    writeFileSync(join(place, 'used-media', 'mine.png'), 'MINE')
    const before = tree(place)
    for (const name of ['old.sqlite', 'wal.sqlite', 'shm.sqlite', 'journal.sqlite']) {
      expect(() => restoreBackup({ directory: backup, key: null, target: join(place, name), mediaTarget: join(place, 'm') }), name).toThrow(/already exists; a restore never overwrites/)
    }
    for (const name of ['empty-media', 'used-media', 'a-file']) {
      expect(() => restoreBackup({ directory: backup, key: null, target: join(place, 'n.sqlite'), mediaTarget: join(place, name) }), name).toThrow(/already exists.*choose a new folder/)
    }
    expect(tree(place)).toEqual(before)
  })

  it('refuses a database and a pictures folder that are the same place or inside one another, and a place inside the backup', async () => {
    const { backup } = await source()
    const place = scratch('cc-481-collide-')
    const collisions: [string, string][] = [
      ['same', 'same'],
      [join('media', 'app.sqlite'), 'media'],
      ['app.sqlite', join('app.sqlite', 'media')],
      ['app.sqlite', 'app.sqlite-wal'],
    ]
    for (const [target, media] of collisions) {
      expect(() => restoreBackup({ directory: backup, key: null, target: join(place, target), mediaTarget: join(place, media) }), `${target} + ${media}`).toThrow(/places of their own/)
    }
    const before = tree(backup)
    expect(() => restoreBackup({ directory: backup, key: null, target: join(backup, 'restored.sqlite') })).toThrow(/outside the backup folder/)
    expect(() => restoreBackup({ directory: backup, key: null, target: join(place, 'x.sqlite'), mediaTarget: join(backup, 'media', 'x') })).toThrow(/outside the backup folder/)
    expect(tree(backup)).toEqual(before)
    expect(readdirSync(place)).toEqual([])
  })

  it('never writes the live database or what SQLite keeps beside it, whichever of the two paths asks for it', async () => {
    const { backup } = await source()
    const place = scratch('cc-481-live-')
    const live = join(place, 'live.sqlite')
    for (const [target, media] of [[`${live}-wal`, undefined], [`${live}-journal`, undefined], [`${live.toUpperCase()}-SHM`, undefined], [join(place, 'n.sqlite'), live], [join(place, 'n.sqlite'), `${live}-wal`]] as [string, string | undefined][]) {
      expect(() => restoreBackup({ directory: backup, key: null, target, mediaTarget: media, protectedPaths: [live] }), `${target} ${media}`).toThrow(/That is the live database/)
    }
    expect(readdirSync(place)).toEqual([])
  })

  it('leaves a database that appears while the restore is being prepared, and publishes nothing', async () => {
    const { backup } = await source()
    const place = scratch('cc-481-appear-db-')
    const target = join(place, 'app.sqlite')
    const media = join(place, 'media')
    const steps: Partial<StagingSteps> = {
      write: (path, bytes) => {
        if (path.endsWith('a1b2.png')) writeFileSync(target, 'SOMEONE ELSE')
        NODE_STAGING_STEPS.write(path, bytes)
      },
    }
    expect(() => restoreBackup({ directory: backup, key: null, target, mediaTarget: media, steps })).toThrow(/already exists; a restore never overwrites/)
    expect(readFileSync(target, 'utf8')).toBe('SOMEONE ELSE')
    expect(readdirSync(place)).toEqual(['app.sqlite'])
  })

  it('leaves a database that appears at the very moment of publication, and takes the pictures back', async () => {
    const { backup } = await source()
    const place = scratch('cc-481-appear-link-')
    const target = join(place, 'app.sqlite')
    const steps: Partial<StagingSteps> = {
      link: (from, to) => {
        if (to === target) writeFileSync(to, 'SOMEONE ELSE')
        NODE_STAGING_STEPS.link(from, to)
      },
    }
    expect(() => restoreBackup({ directory: backup, key: null, target, mediaTarget: join(place, 'media'), steps })).toThrow(/already exists; a restore never overwrites/)
    expect(readFileSync(target, 'utf8')).toBe('SOMEONE ELSE')
    expect(readdirSync(place)).toEqual(['app.sqlite'])
  })

  it.each([['with a file in it', true], ['empty', false]])('leaves a pictures folder that appears during staging (%s), and publishes no database', async (_name, withFile) => {
    const { backup } = await source()
    const place = scratch('cc-481-appear-media-')
    const media = join(place, 'media')
    const steps: Partial<StagingSteps> = {
      write: (path, bytes) => {
        if (path.endsWith('a1b2.png')) {
          mkdirSync(media)
          if (withFile) writeFileSync(join(media, 'theirs.png'), 'THEIRS')
        }
        NODE_STAGING_STEPS.write(path, bytes)
      },
    }
    expect(() => restoreBackup({ directory: backup, key: null, target: join(place, 'app.sqlite'), mediaTarget: media, steps })).toThrow(/it appeared while the restore was being prepared/)
    expect(readdirSync(place)).toEqual(['media'])
    expect(tree(media)).toEqual(withFile ? [`theirs.png ${sha256Of(Buffer.from('THEIRS'))}`] : [])
  })

  it('leaves a picture that appears under a name it was about to take', async () => {
    const { backup } = await source()
    const place = scratch('cc-481-appear-picture-')
    const media = join(place, 'media')
    const steps: Partial<StagingSteps> = {
      link: (from, to) => {
        if (to === join(media, 'a1b2.png')) writeFileSync(to, 'THEIRS')
        NODE_STAGING_STEPS.link(from, to)
      },
    }
    expect(() => restoreBackup({ directory: backup, key: null, target: join(place, 'app.sqlite'), mediaTarget: media, steps })).toThrow(/appeared while the restore was being made/)
    expect(readdirSync(place)).toEqual(['media'])
    expect(readFileSync(join(media, 'a1b2.png'), 'utf8')).toBe('THEIRS')
  })
})

describe('two restores for one destination', () => {
  it('gives it to the one that gets there first; the other changes nothing of it (same database, same pictures folder)', async () => {
    const { t, backup } = await source()
    const place = scratch('cc-481-two-')
    const target = join(place, 'app.sqlite')
    const media = join(place, 'media')
    let winner: string[] = []
    const steps: Partial<StagingSteps> = {
      claim: (path) => {
        if (path === media && winner.length === 0) {
          restoreBackup({ directory: backup, key: null, target, mediaTarget: media })
          winner = tree(place)
        }
        NODE_STAGING_STEPS.claim(path)
      },
    }
    expect(() => restoreBackup({ directory: backup, key: null, target, mediaTarget: media, steps })).toThrow(/appeared while the restore was being prepared/)
    expectRestored(t, target, media)
    // The loser's staging folders are gone and the winner's files are as the winner left them.
    expect(readdirSync(place).sort()).toEqual(['app.sqlite', 'media'])
    expect(tree(media)).toEqual(tree(t.mediaDir))
    expect(winner.filter((line) => line.startsWith('app.sqlite ') || line.startsWith('media/'))).toEqual(tree(place).filter((line) => line.startsWith('app.sqlite ') || line.startsWith('media/')))
  })

  it('takes its own pictures back when the other one published the database first (same database, different pictures folders)', async () => {
    const { t, backup } = await source()
    const place = scratch('cc-481-db-')
    const target = join(place, 'app.sqlite')
    let ran = false
    const steps: Partial<StagingSteps> = {
      link: (from, to) => {
        if (to === target && !ran) {
          ran = true
          restoreBackup({ directory: backup, key: null, target, mediaTarget: join(place, 'media-second') })
        }
        NODE_STAGING_STEPS.link(from, to)
      },
    }
    expect(() => restoreBackup({ directory: backup, key: null, target, mediaTarget: join(place, 'media-first'), steps })).toThrow(/already exists; a restore never overwrites/)
    expect(readdirSync(place).sort()).toEqual(['app.sqlite', 'media-second'])
    expectRestored(t, target, join(place, 'media-second'))
  })

  it('gives it to exactly one of several separate processes that have all staged and checked before any of them publishes', async () => {
    const { t, backup } = await source()
    const place = scratch('cc-481-procs-')
    const signals = scratch('cc-481-signals-')
    const target = join(place, 'app.sqlite')
    const media = join(place, 'media')
    const results = await race(
      signals,
      `import { restoreBackup } from ${module_('modules/backups/local.ts')}
const [backup, target, media] = rest
const work = async (waitForGo) => restoreBackup({ directory: backup, key: null, target, mediaTarget: media, steps: {
  claim: (path) => { if (path === media) waitForGo(); NODE_STAGING_STEPS.claim(path) },
} })`,
      [backup, target, media],
      3,
    )
    expect(results.filter((result) => result.code === 0), JSON.stringify(results)).toHaveLength(1)
    for (const result of results.filter((r) => r.code !== 0)) expect(result.output).toMatch(/already exists/)
    expect(readdirSync(place).sort()).toEqual(['app.sqlite', 'media'])
    expectRestored(t, target, media)
  }, 120_000)
})

describe('a restore whose process is killed half way', () => {
  it('leaves no database, a pictures folder that says it is unfinished, and does not stop a new attempt', async () => {
    const { t, backup } = await source()
    const place = scratch('cc-481-killed-')
    const signals = scratch('cc-481-signals-')
    const target = join(place, 'app.sqlite')
    const media = join(place, 'media')
    const script = join(signals, 'killed.mjs')
    writeFileSync(
      script,
      `import { restoreBackup } from ${module_('modules/backups/local.ts')}
import { NODE_STAGING_STEPS } from ${module_('modules/backups/staging.ts')}
restoreBackup({ directory: ${JSON.stringify(backup)}, key: null, target: ${JSON.stringify(target)}, mediaTarget: ${JSON.stringify(media)}, steps: {
  link: (from, to) => { if (to.endsWith('c3d4.webp')) process.exit(9); NODE_STAGING_STEPS.link(from, to) },
} })
`,
    )
    expect(spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', script], { encoding: 'utf8', timeout: 60_000 }).status).toBe(9)
    expect(existsSync(target)).toBe(false)
    expect(existsSync(join(media, INCOMPLETE_RESTORE))).toBe(true)
    expect(() => restoreBackup({ directory: backup, key: null, target, mediaTarget: media })).toThrow(/already exists and is not empty/)
    const again = restoreBackup({ directory: backup, key: null, target, mediaTarget: join(place, 'media-again') })
    expectRestored(t, again.database, join(place, 'media-again'))
  }, 90_000)

  it('refuses `--media` with no folder or a flag typed wrong, instead of restoring without the pictures and reporting success', async () => {
    const { backup } = await source()
    const place = scratch('cc-481-cli-')
    // An empty value is what an unset shell variable leaves behind.
    for (const flags of [['--media'], ['--media', ''], ['--medai', join(place, 'media')], ['--media', join(place, 'media'), 'extra']]) {
      const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'server', 'src', 'cli.ts'), 'backup', 'restore', backup, join(place, 'app.sqlite'), ...flags], {
        env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', TEMP: process.env.TEMP ?? '', TMP: process.env.TMP ?? '', APP_ENV: 'development', DATABASE_PATH: join(place, 'live.sqlite'), EMAIL_PROVIDER: 'none' },
        encoding: 'utf8',
        timeout: 60_000,
      })
      expect([result.status, result.stderr], flags[0]).toEqual([1, expect.stringContaining('Use: backup restore')])
      expect(readdirSync(place)).toEqual([])
    }
  }, 120_000)
})

// ---- creating a backup ------------------------------------------------------------------------------------------------------------

describe('a backup that fails leaves no backup behind', () => {
  const staged = (path: string) => path.includes('created.writing-')
  const stagedDatabase = (path: string) => staged(path) && path.endsWith(DATABASE_NAME)
  const stagedPicture = (path: string) => staged(path) && /\.(png|webp)$/.test(path)
  const placing = (which: (name: string) => boolean) => {
    const link = failing('link', (_from, to) => which(to), 'EIO')
    const copy = failing('copy', (_from, to) => which(to), 'ENOSPC')
    return { steps: { ...link.steps, ...copy.steps }, fired: copy.fired }
  }

  const failures: [string, (destination: string, t: BackupSetup) => { steps: Partial<StagingSteps>; fired: { count: number } }][] = [
    ['creating the staging folder', () => failing('stage', () => true, 'EACCES')],
    ['writing the database', () => failing('write', stagedDatabase, 'ENOSPC')],
    ['flushing the database', () => failing('flush', stagedDatabase)],
    ['writing the first picture', () => failing('write', nth(1, stagedPicture), 'ENOSPC')],
    ['writing a later picture (the disk is full)', () => failing('write', nth(2, stagedPicture), 'ENOSPC')],
    ['writing the manifest', () => failing('write', (path) => staged(path) && path.endsWith('manifest.json'), 'ENOSPC')],
    ['the final check of the database', () => shortWrite(stagedDatabase)],
    ['the final check of a picture', () => shortWrite((path) => stagedPicture(path) && path.endsWith('.webp'))],
    ['writing the marker in the destination', () => failing('write', (path) => path.endsWith(INCOMPLETE_BACKUP))],
    ['placing the database', (destination) => placing((name) => name === join(destination, DATABASE_NAME))],
    ['placing a picture', (destination) => placing((name) => name === join(destination, 'media', 'nested', 'c3d4.webp'))],
    ['placing the manifest', (destination) => placing((name) => name === join(destination, 'manifest.json'))],
    ['flushing the destination', (destination) => failing('flushFolder', (path) => path === destination)],
    ['removing the marker (once)', (destination) => failing('remove', nth(1, (path) => path === join(destination, INCOMPLETE_BACKUP)), 'EBUSY')],
  ]

  for (const [kind, prepare] of [['a new destination', () => undefined], ['an empty destination', (path: string) => mkdirSync(path)]] as [string, (path: string) => void][]) {
    it.each(failures)(`failing while %s, with ${kind}: the destination is as it was, nothing is left beside it, and a new attempt succeeds`, async (_stage, inject) => {
      const t = await setupBackup()
      current = t
      const parent = scratch('cc-481-create-')
      const destination = join(parent, 'created')
      prepare(destination)
      const before = tree(parent)
      const media = tree(t.mediaDir)
      const { steps, fired } = inject(destination, t)
      const attempt = () => writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory: destination, steps })
      await expect(attempt()).rejects.toThrow()
      expect(fired.count, 'the fault was injected').toBeGreaterThan(0)
      expect(tree(parent)).toEqual(before)
      expect(tree(t.mediaDir)).toEqual(media)
      expect(verifyBackupDirectory(destination, null).ok).toBe(false)

      const made = await writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory: destination })
      expect(made.warnings).toEqual([])
      expect(verifyBackupDirectory(destination, null)).toMatchObject({ ok: true, warnings: [], files: 3 })
      expect(readdirSync(parent)).toEqual(['created'])
      expect(readdirSync(destination).sort()).toEqual(['database.sqlite', 'manifest.json', 'media'])
    })
  }

  it('fails cleanly when a picture cannot be read any more', async () => {
    const t = await setupBackup()
    current = t
    const parent = scratch('cc-481-unreadable-')
    const steps: Partial<StagingSteps> = {
      write: (path, bytes) => {
        if (path.endsWith('a1b2.png')) rmSync(join(t.mediaDir, 'nested', 'c3d4.webp'))
        NODE_STAGING_STEPS.write(path, bytes)
      },
    }
    await expect(writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory: join(parent, 'created'), steps })).rejects.toThrow(/ENOENT.*No backup was made/)
    expect(readdirSync(parent)).toEqual([])
  })

  it('fails cleanly when the encryption fails', async () => {
    const t = await setupBackup()
    current = t
    const parent = scratch('cc-481-encrypt-')
    // A key of the wrong length: the cipher refuses it.
    await expect(writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: Buffer.alloc(16, 1), clock: t.server.clock, directory: join(parent, 'created') })).rejects.toThrow()
    expect(readdirSync(parent)).toEqual([])
  })

  it('removes only its own staging folder, and says which one it could not remove', async () => {
    const t = await setupBackup()
    current = t
    const parent = scratch('cc-481-own-')
    const destination = join(parent, 'created')
    mkdirSync(`${destination}.writing-ANOTHER`)
    writeFileSync(join(`${destination}.writing-ANOTHER`, 'theirs'), 'THEIRS')
    const before = tree(parent)
    const full = failing('write', (path) => path.endsWith('manifest.json'), 'ENOSPC')
    await expect(writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory: destination, steps: full.steps })).rejects.toThrow(/ENOSPC/)
    expect(tree(parent)).toEqual(before)

    const stuck = { ...failing('write', (path) => path.endsWith('manifest.json'), 'ENOSPC').steps, ...failing('removeStage', () => true, 'EBUSY').steps }
    await expect(writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory: destination, steps: stuck })).rejects.toThrow(/ENOSPC.*could not be removed, delete them by hand: .*writing-/)
    expect(existsSync(destination)).toBe(false)

    const done = await writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory: destination, steps: failing('removeStage', () => true, 'EBUSY').steps })
    expect(done.warnings).toEqual([expect.stringMatching(/writing-.*delete it by hand/)])
    expect(verifyBackupDirectory(destination, null).ok).toBe(true)
  })

  it('copies the files where no hard link is made, and fails cleanly where the copy is refused too', async () => {
    const t = await setupBackup()
    current = t
    const parent = scratch('cc-481-nolink-')
    const nolink = failing('link', () => true, 'ENOTSUP')
    const refused = failing('copy', () => true, 'ENOTSUP')
    await expect(writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory: join(parent, 'no'), steps: { ...nolink.steps, ...refused.steps } })).rejects.toThrow(/ENOTSUP/)
    expect(readdirSync(parent)).toEqual([])
    const made = await writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: KEY, clock: t.server.clock, directory: join(parent, 'copied'), steps: nolink.steps })
    expect(made.files).toHaveLength(4)
    expect(verifyBackupDirectory(join(parent, 'copied'), KEY).ok).toBe(true)
  })

  it('places the manifest last, after everything it lists', async () => {
    const t = await setupBackup()
    current = t
    const destination = join(scratch('cc-481-order-'), 'created')
    const placed: string[] = []
    let passedBeforeTheManifest: boolean | null = null
    const steps: Partial<StagingSteps> = {
      link: (from, to) => {
        // Recorded, not asserted here: a throw from inside a step would be taken for a filesystem that makes no hard link.
        if (to.endsWith('manifest.json')) passedBeforeTheManifest = verifyBackupDirectory(destination, null).ok
        NODE_STAGING_STEPS.link(from, to)
        placed.push(to.slice(destination.length + 1).split(sep).join('/'))
      },
    }
    await writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory: destination, steps })
    expect(placed).toEqual(['database.sqlite', 'media/a1b2.png', 'media/nested/c3d4.webp', 'manifest.json'])
    expect(passedBeforeTheManifest, 'without the manifest it is not a backup').toBe(false)
  })
})

describe('a backup never takes a destination that is in use', () => {
  const make = (t: BackupSetup, directory: string, steps?: Partial<StagingSteps>) => writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory, steps })

  it('refuses a folder with something in it, a file, a drive root, and a place inside the pictures folder, changing nothing', async () => {
    const t = await setupBackup()
    current = t
    const parent = scratch('cc-481-used-')
    mkdirSync(join(parent, 'used'))
    writeFileSync(join(parent, 'used', 'mine'), 'MINE')
    writeFileSync(join(parent, 'file'), 'A FILE')
    const before = { parent: tree(parent), media: tree(t.mediaDir) }
    await expect(make(t, join(parent, 'used'))).rejects.toThrow(/is not empty/)
    await expect(make(t, join(parent, 'file'))).rejects.toThrow(/is not empty/)
    await expect(make(t, join(t.mediaDir, 'backup'))).rejects.toThrow(/inside the pictures folder/)
    await expect(make(t, t.mediaDir)).rejects.toThrow(/inside the pictures folder/)
    await expect(make(t, parse(parent).root)).rejects.toThrow(/root of a drive/)
    expect({ parent: tree(parent), media: tree(t.mediaDir) }).toEqual(before)
  })

  it.each([['a new destination', false], ['an empty destination', true]])('leaves what appears in %s while the backup is being written', async (_name, exists) => {
    const t = await setupBackup()
    current = t
    const parent = scratch('cc-481-appear-')
    const destination = join(parent, 'created')
    if (exists) mkdirSync(destination)
    const steps: Partial<StagingSteps> = {
      write: (path, bytes) => {
        if (path.endsWith('a1b2.png')) {
          mkdirSync(destination, { recursive: true })
          writeFileSync(join(destination, 'theirs'), 'THEIRS')
        }
        NODE_STAGING_STEPS.write(path, bytes)
      },
    }
    await expect(make(t, destination, steps)).rejects.toThrow(/is not empty/)
    expect(readdirSync(parent)).toEqual(['created'])
    expect(tree(destination)).toEqual([`theirs ${sha256Of(Buffer.from('THEIRS'))}`])
  })

  it('leaves a file that appears under a name it was about to take, and takes its own files back', async () => {
    const t = await setupBackup()
    current = t
    const destination = join(scratch('cc-481-name-'), 'created')
    const steps: Partial<StagingSteps> = {
      link: (from, to) => {
        if (to.endsWith('manifest.json')) linkSync(from, to)
        NODE_STAGING_STEPS.link(from, to)
      },
    }
    await expect(make(t, destination, steps)).rejects.toThrow(/was taken by something else/)
    // Only what "somebody else" made is there.
    expect(readdirSync(destination)).toEqual(['manifest.json'])
  })

  it.each([['a new destination', false], ['an empty destination', true]])('gives %s to exactly one of two backups made at the same time', async (_name, exists) => {
    const t = await setupBackup()
    current = t
    const parent = scratch('cc-481-pair-')
    const destination = join(parent, 'created')
    if (exists) mkdirSync(destination)
    const results = await Promise.allSettled([make(t, destination), make(t, destination)])
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(verifyBackupDirectory(destination, null)).toMatchObject({ ok: true, warnings: [] })
    expect(readdirSync(parent)).toEqual(['created'])
  })

  it('gives it to exactly one of several separate processes that have all written and checked their copy before any of them publishes', async () => {
    const t = await setupBackup()
    current = t
    const parent = scratch('cc-481-procs-')
    const signals = scratch('cc-481-signals-')
    const database = join(signals, 'source.sqlite')
    const db = new Database(database)
    migrate(db, new TestClock())
    db.close()
    const destination = join(parent, 'created')
    const results = await race(
      signals,
      `import { writeBackupToDirectory, INCOMPLETE_BACKUP } from ${module_('modules/backups/local.ts')}
import { Database } from ${module_('db/database.ts')}
const [database, mediaDir, destination] = rest
const work = async (waitForGo) => {
  const db = new Database(database)
  try {
    await writeBackupToDirectory({ db, mediaDir, key: null, clock: { now: () => new Date() }, directory: destination, steps: {
      write: (path, bytes) => { if (path.endsWith(INCOMPLETE_BACKUP)) waitForGo(); NODE_STAGING_STEPS.write(path, bytes) },
    } })
  } finally { db.close() }
}`,
      [database, t.mediaDir, destination],
      3,
    )
    expect(results.filter((result) => result.code === 0), JSON.stringify(results)).toHaveLength(1)
    for (const result of results.filter((r) => r.code !== 0)) expect(result.output).toMatch(/was taken by something else|is not empty/)
    expect(verifyBackupDirectory(destination, null)).toMatchObject({ ok: true, warnings: [] })
    expect(readdirSync(parent)).toEqual(['created'])
  }, 120_000)

  it('leaves no database and no manifest that would pass when the process is killed while placing the files', async () => {
    const t = await setupBackup()
    current = t
    const parent = scratch('cc-481-killed-backup-')
    const signals = scratch('cc-481-signals-')
    const database = join(signals, 'source.sqlite')
    const db = new Database(database)
    migrate(db, new TestClock())
    db.close()
    const destination = join(parent, 'created')
    const script = join(signals, 'killed.mjs')
    writeFileSync(
      script,
      `import { writeBackupToDirectory } from ${module_('modules/backups/local.ts')}
import { NODE_STAGING_STEPS } from ${module_('modules/backups/staging.ts')}
import { Database } from ${module_('db/database.ts')}
await writeBackupToDirectory({ db: new Database(${JSON.stringify(database)}), mediaDir: ${JSON.stringify(t.mediaDir)}, key: null, clock: { now: () => new Date() }, directory: ${JSON.stringify(destination)}, steps: {
  link: (from, to) => { if (to.endsWith('manifest.json')) process.exit(9); NODE_STAGING_STEPS.link(from, to) },
} })
`,
    )
    expect(spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', script], { encoding: 'utf8', timeout: 60_000 }).status).toBe(9)
    expect(verifyBackupDirectory(destination, null).problems).toEqual([expect.stringMatching(MARKED), expect.stringMatching(/^manifest\.json: missing/)])
    expect(existsSync(join(destination, INCOMPLETE_BACKUP))).toBe(true)
    expect(() => restoreBackup({ directory: destination, key: null, target: join(parent, 'r.sqlite') })).toThrow(/did not pass its checks/)
    await expect(make(t, destination)).rejects.toThrow(/is not empty/)
    await make(t, join(parent, 'again'))
    expect(verifyBackupDirectory(join(parent, 'again'), null).ok).toBe(true)
  }, 90_000)

  it('gives two backups started in the same millisecond a temporary copy of their own', async () => {
    const t = await setupBackup()
    current = t
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const read = async () => {
      const set = createBackupSet({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock })
      let files = 0
      for await (const file of set.files()) files += file.stored.length > 0 ? 1 : 0
      return files
    }
    await expect(Promise.all([read(), read()])).resolves.toEqual([4, 4])
    expect(statSync(t.mediaDir).isDirectory()).toBe(true)
  })
})

// ---- a folder that is marked as unfinished is not a backup (TASK 48.2) ------------------------------------------------------------

const MARKED = /^\.backup-incomplete: this folder is marked as unfinished/

/** The `backup` command as an operator runs it, with nothing from this machine's environment but what Node needs to start. */
function cli(place: string, args: string[]) {
  return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'server', 'src', 'cli.ts'), 'backup', ...args], {
    env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', TEMP: process.env.TEMP ?? '', TMP: process.env.TMP ?? '', APP_ENV: 'development', DATABASE_PATH: join(place, 'live.sqlite'), EMAIL_PROVIDER: 'none' },
    encoding: 'utf8',
    timeout: 60_000,
  })
}

/** A backup with everything in place, manifest included, that still holds the marker: what an interruption just before the last step leaves. */
async function marked(key: Buffer | null = null) {
  const made = await source(key)
  expect(verifyBackupDirectory(made.backup, key)).toMatchObject({ ok: true, problems: [], files: 3 })
  writeFileSync(join(made.backup, INCOMPLETE_BACKUP), 'left behind')
  return { ...made, before: tree(made.backup) }
}

describe('a folder that holds .backup-incomplete is rejected, whatever else is in it', () => {
  it.each([['plain', null], ['encrypted', KEY]])('is rejected by verification although the manifest and every file are right (%s), and the marker is left as it is', async (_name, key) => {
    const { backup, before } = await marked(key)
    const report = verifyBackupDirectory(backup, key)
    expect(report.ok).toBe(false)
    expect(report.problems).toEqual([expect.stringMatching(MARKED)])
    expect(report.warnings).toEqual([])
    expect(report.files).toBe(3)
    expect(readFileSync(join(backup, INCOMPLETE_BACKUP), 'utf8')).toBe('left behind')
    expect(tree(backup)).toEqual(before)
  })

  it('is not restored: nothing is made at either destination and the folder is unchanged', async () => {
    const { backup, before } = await marked()
    const place = scratch('cc-482-restore-')
    expect(() => restoreBackup({ directory: backup, key: null, target: join(place, 'new', 'app.sqlite'), mediaTarget: join(place, 'media') })).toThrow(
      expect.objectContaining({ message: 'The backup did not pass its checks, so nothing was restored.', problems: [expect.stringMatching(MARKED)] }),
    )
    expect(readdirSync(place)).toEqual([])
    expect(tree(backup)).toEqual(before)
  })

  it('makes `backup verify` exit with 1 and say why', async () => {
    const { backup, before } = await marked()
    const result = cli(scratch('cc-482-cli-verify-'), ['verify', backup])
    expect(result.status).toBe(1)
    expect(result.stdout).toMatch(/^Backup NOT OK:/)
    expect(result.stdout).toContain('PROBLEM: .backup-incomplete: this folder is marked as unfinished')
    expect(tree(backup)).toEqual(before)
  }, 90_000)

  it('makes `backup restore` exit with 1, say why, and create neither the database nor the pictures folder', async () => {
    const { backup, before } = await marked()
    const place = scratch('cc-482-cli-restore-')
    const result = cli(place, ['restore', backup, join(place, 'app.sqlite'), '--media', join(place, 'media')])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('PROBLEM: .backup-incomplete: this folder is marked as unfinished')
    expect(result.stderr).toContain('nothing was restored')
    expect(result.stdout).toBe('')
    expect(readdirSync(place)).toEqual([])
    expect(tree(backup)).toEqual(before)
  }, 90_000)

  it('is rejected in the moment the backup itself has placed the manifest and not yet removed the marker', async () => {
    const t = await setupBackup()
    current = t
    const destination = join(scratch('cc-482-moment-'), 'created')
    let seen: string[] | null = null
    const steps: Partial<StagingSteps> = {
      link: (from, to) => {
        NODE_STAGING_STEPS.link(from, to)
        if (to === join(destination, 'manifest.json')) seen = verifyBackupDirectory(destination, null).problems
      },
    }
    await writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory: destination, steps })
    expect(seen).toEqual([expect.stringMatching(MARKED)])
    expect(verifyBackupDirectory(destination, null)).toMatchObject({ ok: true, problems: [], warnings: [] })
  })

  it('stays rejected when the process is killed after the manifest and before the marker is removed', async () => {
    const t = await setupBackup()
    current = t
    const parent = scratch('cc-482-killed-')
    const signals = scratch('cc-482-signals-')
    const database = join(signals, 'source.sqlite')
    const db = new Database(database)
    migrate(db, new TestClock())
    db.close()
    const destination = join(parent, 'created')
    const script = join(signals, 'killed.mjs')
    writeFileSync(
      script,
      `import { writeBackupToDirectory, INCOMPLETE_BACKUP } from ${module_('modules/backups/local.ts')}
import { NODE_STAGING_STEPS } from ${module_('modules/backups/staging.ts')}
import { Database } from ${module_('db/database.ts')}
await writeBackupToDirectory({ db: new Database(${JSON.stringify(database)}), mediaDir: ${JSON.stringify(t.mediaDir)}, key: null, clock: { now: () => new Date() }, directory: ${JSON.stringify(destination)}, steps: {
  remove: (path) => { if (path.endsWith(INCOMPLETE_BACKUP)) process.exit(9); NODE_STAGING_STEPS.remove(path) },
} })
`,
    )
    expect(spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', script], { encoding: 'utf8', timeout: 60_000 }).status).toBe(9)
    expect(readdirSync(destination).sort()).toEqual([INCOMPLETE_BACKUP, 'database.sqlite', 'manifest.json', 'media'])
    expect(verifyBackupDirectory(destination, null).problems).toEqual([expect.stringMatching(MARKED)])
    expect(() => restoreBackup({ directory: destination, key: null, target: join(parent, 'r.sqlite') })).toThrow(/did not pass its checks/)
    expect(existsSync(join(parent, 'r.sqlite'))).toBe(false)
  }, 90_000)

  it('is not reported as made when its marker will not go: the files are taken back and what is left is rejected', async () => {
    const t = await setupBackup()
    current = t
    const parent = scratch('cc-482-stuck-')
    const destination = join(parent, 'created')
    const stuck = failing('remove', (path) => path === join(destination, INCOMPLETE_BACKUP), 'EBUSY')
    await expect(writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory: destination, steps: stuck.steps })).rejects.toThrow(
      /EBUSY.*No backup was made\..*could not be removed, delete them by hand: .*\.backup-incomplete/,
    )
    expect(stuck.fired.count).toBeGreaterThan(0)
    expect(readdirSync(destination)).toEqual([INCOMPLETE_BACKUP])
    expect(verifyBackupDirectory(destination, null).problems[0]).toMatch(MARKED)
    expect(() => restoreBackup({ directory: destination, key: null, target: join(parent, 'r.sqlite') })).toThrow(/did not pass its checks/)
    expect(readdirSync(parent)).toEqual(['created'])
  })

  it('is rejected with all its files when nothing in it can be removed, and only the marker is what is wrong with it', async () => {
    const t = await setupBackup()
    current = t
    const parent = scratch('cc-482-frozen-')
    const destination = join(parent, 'created')
    const frozen = failing('remove', (path) => path.startsWith(destination + sep), 'EPERM')
    await expect(writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory: destination, steps: frozen.steps })).rejects.toThrow(/No backup was made/)
    expect(readdirSync(destination).sort()).toEqual([INCOMPLETE_BACKUP, 'database.sqlite', 'manifest.json', 'media'])
    expect(verifyBackupDirectory(destination, null)).toMatchObject({ ok: false, files: 3, problems: [expect.stringMatching(MARKED)] })
    expect(() => restoreBackup({ directory: destination, key: null, target: join(parent, 'r.sqlite') })).toThrow(/did not pass its checks/)
    expect(readdirSync(parent)).toEqual(['created'])
  })

  it('keeps a complete backup complete when only the flush after the marker fails', async () => {
    const t = await setupBackup()
    current = t
    const destination = join(scratch('cc-482-flush-'), 'created')
    const late = failing('flushFolder', (path) => path === destination && !existsSync(join(destination, INCOMPLETE_BACKUP)))
    const made = await writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory: destination, steps: late.steps })
    expect(late.fired.count).toBe(1)
    expect(made.warnings).toEqual([expect.stringMatching(/could not be flushed to the disk \(EIO\)/)])
    expect(verifyBackupDirectory(destination, null)).toMatchObject({ ok: true, warnings: [] })
  })

  it.each([['plain', null], ['encrypted', KEY]])('does not change anything for a backup without the marker (%s): it verifies and restores', async (_name, key) => {
    const { t, backup } = await source(key)
    expect(existsSync(join(backup, INCOMPLETE_BACKUP))).toBe(false)
    const report = verifyBackupDirectory(backup, key)
    expect(report).toMatchObject({ ok: true, problems: [], warnings: [], encrypted: key !== null, files: 3, manifest: { format: 1 } })
    const place = scratch('cc-482-valid-')
    const result = restoreBackup({ directory: backup, key, target: join(place, 'app.sqlite'), mediaTarget: join(place, 'media') })
    expectRestored(t, result.database, result.media!.directory)
    expect(sha256Of(readFileSync(result.database))).toBe(report.manifest!.database.sha256)
  })

  it('looks for the marker in the backup folder only: the same name among the pictures, or a name like it, is an ordinary file', async () => {
    const t = await setupBackup()
    current = t
    writeFileSync(join(t.mediaDir, INCOMPLETE_BACKUP), 'a picture by an odd name')
    writeFileSync(join(t.mediaDir, 'nested', INCOMPLETE_BACKUP), 'another')
    const backup = join(scratch('cc-482-elsewhere-'), 'created')
    await writeBackupToDirectory({ db: t.server.db, mediaDir: t.mediaDir, key: null, clock: t.server.clock, directory: backup })
    writeFileSync(join(backup, `${INCOMPLETE_BACKUP}.txt`), 'not it')
    writeFileSync(join(backup, 'backup-incomplete'), 'not it either')
    expect(verifyBackupDirectory(backup, null)).toMatchObject({ ok: true, problems: [], files: 5 })
  })

  it('counts whatever has the name, a folder too', async () => {
    const { backup } = await source()
    mkdirSync(join(backup, INCOMPLETE_BACKUP))
    expect(verifyBackupDirectory(backup, null).problems).toEqual([expect.stringMatching(MARKED)])
  })

  it.each(['EACCES', 'EPERM', 'EIO'])('is not accepted when it cannot be told whether the marker is there (%s)', async (code) => {
    const { backup } = await source()
    const before = tree(backup)
    const blind = failing('inspect', (path) => path === join(backup, INCOMPLETE_BACKUP), code)
    const report = verifyBackupDirectory(backup, null, blind.steps)
    expect(blind.fired.count).toBe(1)
    expect(report.ok).toBe(false)
    expect(report.problems).toEqual([expect.stringContaining(`could not be checked whether this backup is unfinished (${code})`)])
    const place = scratch('cc-482-blind-')
    expect(() => restoreBackup({ directory: backup, key: null, target: join(place, 'app.sqlite'), mediaTarget: join(place, 'media'), steps: blind.steps })).toThrow(/did not pass its checks/)
    expect(readdirSync(place)).toEqual([])
    expect(tree(backup)).toEqual(before)
  })
})

// ---- separate processes that meet at a barrier ------------------------------------------------------------------------------------

function module_(path: string): string {
  return JSON.stringify(pathToFileURL(join(ROOT, 'server', 'src', path)).href)
}

/**
 * Runs `count` processes of one script. The script defines `work(waitForGo)`; each process calls `waitForGo()` inside it at the point where
 * all of them have to meet, and none goes on until every one is there.
 */
async function race(signals: string, body: string, args: string[], count: number): Promise<{ code: number | null; output: string }[]> {
  const script = join(signals, 'racer.mjs')
  const go = join(signals, 'go')
  writeFileSync(
    script,
    `import { existsSync, writeFileSync } from 'node:fs'
import { NODE_STAGING_STEPS } from ${module_('modules/backups/staging.ts')}
const [ready, go, ...rest] = process.argv.slice(2)
const waitForGo = () => {
  writeFileSync(ready, 'ready')
  const cell = new Int32Array(new SharedArrayBuffer(4))
  for (let turn = 0; turn < 6000; turn += 1) {
    if (existsSync(go)) return
    Atomics.wait(cell, 0, 0, 10)
  }
  throw new Error('the start signal never came')
}
${body}
try {
  await work(waitForGo)
  process.stdout.write('done')
} catch (error) {
  process.stdout.write(error.name + ': ' + error.message)
  process.exitCode = 1
}
`,
  )
  const racers = Array.from({ length: count }, (_, index) => {
    const ready = join(signals, `racer-${index}.ready`)
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script, ready, go, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    children.push(child)
    let output = ''
    child.stdout.on('data', (chunk) => void (output += String(chunk)))
    child.stderr.on('data', (chunk) => void (output += String(chunk)))
    const done = new Promise<{ code: number | null; output: string }>((resolve) => child.once('close', (code) => resolve({ code, output })))
    return { child, ready, done, output: () => output }
  })
  const deadline = Date.now() + 90_000
  while (!racers.every((racer) => existsSync(racer.ready))) {
    const stopped = racers.find((racer) => racer.child.exitCode !== null)
    if (stopped) throw new Error(`a process stopped before it reached the barrier: ${stopped.output()}`)
    if (Date.now() > deadline) throw new Error('not every process reached the barrier in time')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  writeFileSync(go, 'go')
  return Promise.all(racers.map((racer) => racer.done))
}
