import { closeSync, constants, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { NODE_STEPS, type PublishSteps } from './singleFile.ts'

/**
 * How a folder backup and a restore put files on disk (TASK 48.1). Everything is first written and checked in a staging folder of the
 * attempt's own, beside where it is going; only then does it get its final names. The rules:
 *
 *   - no step can replace a file. A final name is taken by a hard link or by creating the file exclusively. There is no rename anywhere:
 *     a rename replaces what has the name (on Windows even when a folder is renamed onto a file).
 *   - what says "this is complete" comes last (for a backup the manifest and then the removal of its marker, for a restore the
 *     database), so what a killed process leaves behind is never taken for a finished one.
 *   - a failed attempt takes back what it made, one file and one empty folder at a time. A folder is removed with its contents only when
 *     it is the attempt's own staging folder.
 */

/** What this asks of the filesystem. Separate so that a test can make any one step fail, or act between two; the commands use `NODE_STAGING_STEPS`. */
export interface StagingSteps extends PublishSteps {
  /** A new folder that nobody else has, its name starting with `prefix`. */
  stage(prefix: string): string
  /** Creates exactly this folder; fails with `EEXIST` when anything has the name. */
  claim(path: string): void
  /** Writes a file that must not exist. */
  write(path: string, bytes: Uint8Array): void
  /** Copies a file to a name that must not exist. */
  copy(from: string, to: string): void
  /** Removes a folder only if it is empty. */
  removeFolder(path: string): void
  /** Removes a staging folder of this attempt with everything in it. */
  removeStage(path: string): void
  /** Writes a folder's list of names through to the disk, where the platform can. */
  flushFolder(path: string): void
  /** Looks for a name without following it: throws `ENOENT` when nothing has it, and anything else when that cannot be told. */
  inspect(path: string): void
}

/** Filesystems that have no way to flush a folder say so with one of these. */
const CANNOT_FLUSH_A_FOLDER = ['EINVAL', 'ENOTSUP', 'EBADF', 'EPERM', 'EACCES']

export const NODE_STAGING_STEPS: StagingSteps = {
  ...NODE_STEPS,
  stage: (prefix) => mkdtempSync(prefix),
  claim: (path) => void mkdirSync(path),
  write: (path, bytes) => writeFileSync(path, bytes, { flag: 'wx' }),
  copy: (from, to) => copyFileSync(from, to, constants.COPYFILE_EXCL),
  removeFolder: (path) => rmdirSync(path),
  removeStage: (path) => rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }),
  inspect: (path) => void lstatSync(path),
  flushFolder(path) {
    // Node cannot open a folder for flushing on Windows.
    if (process.platform === 'win32') return
    let folder: number | null = null
    try {
      folder = openSync(path, 'r')
      fsyncSync(folder)
    } catch (error) {
      if (!CANNOT_FLUSH_A_FOLDER.includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    } finally {
      if (folder !== null) closeSync(folder)
    }
  },
}

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? 'unknown error'

/** Everything one backup or restore has made, so that a failure can take back exactly that and nothing else. */
export class Attempt {
  private readonly steps: StagingSteps
  private readonly files: string[] = []
  /** In the order they were made, so a parent comes before what is in it. */
  private readonly folders: string[] = []
  private readonly stages: string[] = []
  private marker: string | null = null

  constructor(steps: StagingSteps) {
    this.steps = steps
  }

  /** A staging folder of this attempt's own. */
  stage(prefix: string): string {
    const path = this.steps.stage(prefix)
    this.stages.push(path)
    return path
  }

  /** Creates one folder that must be new (`EEXIST` otherwise). */
  claim(path: string): void {
    this.steps.claim(path)
    this.folders.push(path)
  }

  /** Creates whatever is missing down to `path`. A folder somebody else made in the meantime is used, and is not ours to remove. */
  ensureFolders(path: string): void {
    const missing: string[] = []
    for (let current = path; !existsSync(current); current = dirname(current)) {
      missing.unshift(current)
      if (dirname(current) === current) break
    }
    for (const folder of missing) {
      try {
        this.claim(folder)
      } catch (error) {
        if (codeOf(error) !== 'EEXIST') throw error
      }
    }
  }

  /**
   * A file that the call did not find there (`EEXIST` would have said so) is this attempt's even when making it failed half way, so it is
   * remembered at once: `undo` then removes it, or names it when it will not go.
   */
  private making(path: string, work: () => void): void {
    try {
      work()
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') this.files.push(path)
      throw error
    }
  }

  /** A small file that says the folder around it is not finished. It is the last thing removed. */
  mark(path: string, text: string): void {
    this.making(path, () => this.steps.write(path, Buffer.from(text, 'utf8')))
    this.marker = path
  }

  /**
   * Gives a staged file its final name, never over anything. A hard link where the filesystem makes one; where it does not (or across a
   * mount point) the file is created exclusively and copied into, which needs more space and replaces nothing either. Not for the file
   * that marks success if it must appear in one step: a restore's database is linked with `link`.
   */
  put(from: string, to: string): void {
    try {
      this.steps.link(from, to)
    } catch (error) {
      if (codeOf(error) === 'EEXIST') throw error
      this.making(to, () => {
        this.steps.copy(from, to)
        this.steps.flush(to)
      })
    }
    this.files.push(to)
  }

  flushFolder(path: string): void {
    this.steps.flushFolder(path)
  }

  /** Removes the marker, which declares the folder finished. Throws when it will not go; the marker then still counts, and `undo` knows it. */
  unmark(): void {
    if (this.marker) this.steps.remove(this.marker)
    this.marker = null
  }

  /** After success: the staging folders and the marker go. Returns a sentence for each thing that would not. */
  finish(): string[] {
    const left: string[] = []
    if (this.marker) this.tryTo(() => this.steps.remove(this.marker!), this.marker, left)
    for (const stage of this.stages) this.tryTo(() => this.steps.removeStage(stage), stage, left)
    return left.map((path) => `The temporary ${path} could not be removed; delete it by hand.`)
  }

  /**
   * After a failure: takes back the published files, the staging folders and the folders this attempt created. Returns the paths that
   * would not go. Never throws, so the reason of the failure is not lost.
   */
  undo(): string[] {
    const left: string[] = []
    for (const file of [...this.files].reverse()) this.tryTo(() => this.steps.remove(file), file, left)
    // The marker stays beside anything that could not be taken back: that folder is not finished.
    if (this.marker && left.length === 0) this.tryTo(() => this.steps.remove(this.marker!), this.marker, left)
    for (const stage of this.stages) this.tryTo(() => this.steps.removeStage(stage), stage, left)
    for (const folder of [...this.folders].reverse()) {
      try {
        this.steps.removeFolder(folder)
      } catch (error) {
        // Gone already, or holding something that is not ours (or a file named above).
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(codeOf(error))) left.push(folder)
      }
    }
    return left
  }

  private tryTo(work: () => void, path: string, left: string[]): void {
    try {
      work()
    } catch {
      left.push(path)
    }
  }
}
