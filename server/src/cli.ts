import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createApp } from './app.ts'
import { ConfigError, loadConfig, redactedConfig, type Config } from './config.ts'
import { Database } from './db/database.ts'
import { migrationStatus } from './db/migrate.ts'
import { migrateWithSnapshot } from './db/snapshot.ts'
import { decryptFile, restoreBackup, RestoreError, verifyBackupDirectory, writeBackupToDirectory } from './modules/backups/local.ts'
import { seedCatalog } from './db/seed.ts'
import { seedProjects } from './modules/projects/service.ts'
import { seedConsultationTypes } from './modules/bookings/suggested.ts'
import { seedShopDocuments } from './modules/shop/documents.ts'
import { createLogger } from './lib/logger.ts'
import { systemClock } from './lib/time.ts'
import { createUser, findUserByEmail, listUsers, normalizeEmail, setPassword, setUserStatus } from './modules/auth/users.ts'
import { destroyUserSessions } from './modules/auth/sessions.ts'
import type { Role } from './modules/auth/permissions.ts'
import { eraseByEmail, runMaintenance } from './modules/system/maintenance.ts'
import { backupDatabase } from './modules/backups/singleFile.ts'

/**
 * Operator tasks, run from a terminal on the server: `node server/src/cli.ts <command>` (the npm scripts wrap
 * these). Administrator accounts are created here and nowhere else: there is no sign-up page.
 *
 *   migrate                              apply pending schema migrations
 *   seed                                 load the website's catalogue into an empty database
 *   check                                validate the configuration and print it without secrets
 *   admin create <email> [admin|editor]  create an administrator (asks for the password)
 *   admin password <email>               set a new password (and sign the account out everywhere)
 *   admin disable|enable <email>
 *   admin list
 *   backup <file>                        write a consistent, checked copy of the database to a new file (safe while the server runs); applies no migration
 *   backup create <folder>               a whole backup (database, pictures, manifest; encrypted if BACKUP_ENCRYPTION_KEY is set) into a new folder; applies no migration
 *   backup verify <folder>               check a backup folder against its manifest (sizes, SHA-256, a whole SQLite file); changes nothing
 *   backup decrypt <file.enc> <output>   decrypt one backed-up file with BACKUP_ENCRYPTION_KEY, into a new file
 *   backup restore <folder> <new.sqlite> [--media <new folder>]   verify, then write the database (and pictures) to NEW paths; never overwrites, never the live database
 *   maintenance                          remove expired sessions and, if RETENTION_DAYS is set, old finished requests
 *   erase <email>                        delete everything held about an e-mail address
 *   ai check --live                      one REAL request to the model (spends a few tokens): proves the key, the model and the address; without --live nothing is sent
 *   ai status                            whether the assistant is available, and why not
 */

/** Input that has arrived but not yet been asked for: piped text can hold several answers in one chunk. */
let unread = ''

function takeLine(): string | null {
  const index = unread.indexOf('\n')
  if (index < 0) return null
  const line = unread.slice(0, index).replace(/\r$/, '')
  unread = unread.slice(index + 1)
  return line
}

function prompt(question: string, secret: boolean): Promise<string> {
  return new Promise((resolve) => {
    process.stdout.write(question)
    const stdin = process.stdin
    if (!secret || !stdin.isTTY) {
      const ready = takeLine()
      if (ready !== null) return resolve(ready)
      stdin.setEncoding('utf8')
      const onData = (chunk: string) => {
        unread += chunk
        const line = takeLine()
        if (line !== null) {
          stdin.removeListener('data', onData)
          stdin.pause()
          resolve(line)
        }
      }
      stdin.on('data', onData)
      stdin.resume()
      return
    }
    // A terminal: read key by key and print nothing, so the password is not shown.
    let value = ''
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    const onKey = (key: string) => {
      for (const char of key) {
        if (char === '\u0003') process.exit(130)
        if (char === '\r' || char === '\n') {
          stdin.setRawMode(false)
          stdin.removeListener('data', onKey)
          stdin.pause()
          process.stdout.write('\n')
          resolve(value)
          return
        }
        value = char === '\u007f' ? value.slice(0, -1) : value + char
      }
    }
    stdin.on('data', onKey)
  })
}

async function askPassword(email: string): Promise<string> {
  const fromEnv = process.env.ADMIN_PASSWORD
  if (fromEnv) return fromEnv
  const first = await prompt('Password (at least 12 characters): ', true)
  const second = await prompt('Repeat the password: ', true)
  if (first !== second) throw new Error('The two passwords are not the same.')
  void email
  return first
}

/** The backup commands that work on files only (a restore drill needs no live database, and must never open one). */
function backupFiles(config: Config, args: string[]): void {
  const [action, ...rest] = args
  const key = config.backup.encryptionKey
  const out = (text: string) => process.stdout.write(`${text}\n`)
  try {
    if (action === 'verify') {
      const [directory] = rest
      if (!directory) throw new Error('Give the backup folder (for example the day\'s folder downloaded from Google Drive).')
      const report = verifyBackupDirectory(directory, key)
      out(`${report.ok ? 'Backup OK' : 'Backup NOT OK'}: ${report.files} file(s) checked, database ${report.databaseBytes} bytes, ${report.encrypted ? `encrypted (key id ${report.keyId})` : 'not encrypted'}${report.manifest ? `, schema version ${report.manifest.schemaVersion}, made ${report.manifest.createdAt}` : ''}.`)
      for (const problem of report.problems) out(`PROBLEM: ${problem}`)
      for (const warning of report.warnings) out(`note: ${warning}`)
      if (!report.ok) process.exitCode = 1
      return
    }
    if (action === 'decrypt') {
      const [input, output] = rest
      if (!input || !output) throw new Error('Use: backup decrypt <file.enc> <output file>')
      if (!key) throw new Error('Set BACKUP_ENCRYPTION_KEY (the key the backup was made with) in the environment, then run this again.')
      out(`Decrypted to ${resolve(output)} (${decryptFile(input, output, key).bytes} bytes).`)
      return
    }
    if (action === 'restore') {
      const [directory, target, ...flags] = rest
      const use = 'Use: backup restore <backup folder> <new database file> [--media <new folder>]'
      if (!directory || !target) throw new Error(use)
      // Nothing but `--media <folder>` may follow: a flag typed wrong must not end in a restore without the pictures that reports success.
      if (flags.length > 0 && (flags.length !== 2 || flags[0] !== '--media' || !flags[1])) throw new Error(use)
      const result = restoreBackup({ directory, key, target, mediaTarget: flags[1], protectedPaths: [config.databasePath] })
      out(`Restored the database to ${result.database} (${result.databaseBytes} bytes).`)
      if (result.media) out(`Restored ${result.media.files} picture(s) to ${result.media.directory}.`)
      for (const warning of result.warnings) process.stderr.write(`${warning}\n`)
      out('Nothing that existed was changed. To use it, stop the server and point DATABASE_PATH at the restored file (docs/operations/RESTORE_DRILL.md).')
      return
    }
  } catch (error) {
    if (error instanceof RestoreError) for (const problem of error.problems) process.stderr.write(`PROBLEM: ${problem}\n`)
    throw error
  }
}

/**
 * `backup <file>` and `backup create <folder>`: the live database as it is. Neither applies a migration (every other command does, so that the
 * schema is current: "back up, then upgrade" would otherwise back up the upgraded database) nor takes a migration snapshot, and neither
 * creates an empty database when DATABASE_PATH is wrong and calls that a backup.
 */
async function backupLiveDatabase(config: Config, args: string[]): Promise<void> {
  const folder = args[0] === 'create'
  const target = folder ? args[1] : args[0]
  if (!target) throw new Error(folder ? 'Give the new folder to write the backup to.' : 'Give the file to write the backup to.')
  if (config.databasePath === ':memory:' || !existsSync(config.databasePath)) throw new Error(`There is no database at ${config.databasePath}: check DATABASE_PATH.`)
  const db = new Database(config.databasePath)
  try {
    if (folder) {
      if (!db.get("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")) throw new Error('the database has no schema_migrations table: it is not a database of this application (is DATABASE_PATH right?)')
      const made = await writeBackupToDirectory({ db, mediaDir: config.mediaDir, key: config.backup.encryptionKey, clock: systemClock, directory: target })
      process.stdout.write(`Backup written to ${made.directory}: ${made.fileCount} file(s), ${made.totalBytes} bytes${made.encrypted ? ', encrypted' : ', NOT encrypted (BACKUP_ENCRYPTION_KEY is not set)'}.\nDatabase SHA-256 ${made.databaseSha256}\n`)
      for (const warning of made.warnings) process.stderr.write(`${warning}\n`)
      return
    }
    const result = backupDatabase(db, resolve(target))
    // The first line is what it always was (something may read it); what was checked comes on a line of its own.
    process.stdout.write(`Backup written to ${result.target} (${result.bytes} bytes).\n`)
    process.stdout.write(`The copy was opened and checked; no migration was applied (schema version ${result.schemaVersion}, ${result.migrations} migrations).\n`)
    for (const path of result.leftovers) process.stderr.write(`The temporary file ${path} could not be removed. The backup is complete; delete that file.\n`)
  } finally {
    db.close()
  }
}

async function run(): Promise<void> {
  const [command, ...args] = process.argv.slice(2)
  let config
  try {
    config = loadConfig()
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`)
      process.exit(78)
    }
    throw error
  }

  if (command === 'check') {
    process.stdout.write(`${JSON.stringify(redactedConfig(config), null, 2)}\nConfiguration is valid.\n`)
    return
  }

  if (command === 'backup' && ['verify', 'decrypt', 'restore'].includes(args[0] ?? '')) {
    backupFiles(config, args)
    return
  }

  if (command === 'backup') {
    await backupLiveDatabase(config, args)
    return
  }

  const db = new Database(config.databasePath)
  const log = createLogger({ level: config.logLevel === 'info' ? 'warn' : config.logLevel })
  try {
    // PROMPT 25: pending migrations on an existing database are preceded by a snapshot of it (db/snapshot.ts), whichever command brings them.
    const migrated = migrateWithSnapshot(db, systemClock, { databasePath: config.databasePath, snapshots: config.migrationSnapshots })
    if (command === 'migrate') {
      const status = migrationStatus(db)
      if (migrated.snapshot) process.stdout.write(`Snapshot of the database written before migrating: ${join(config.migrationSnapshots.directory, migrated.snapshot.file)} (${migrated.snapshot.bytes} bytes).\n`)
      process.stdout.write(migrated.applied.length > 0 ? `Applied migrations: ${migrated.applied.join(', ')}.\n` : 'The schema is up to date.\n')
      process.stdout.write(`Schema version ${status.current}.\n`)
      return
    }
    const app = createApp({ config, db, clock: systemClock, log, mailer: null })

    switch (command) {
      case 'seed': {
        const result = seedCatalog(app.context)
        const projectSeed = seedProjects(app.context)
        const shopSeed = seedShopDocuments(app.context)
        const consultationSeed = seedConsultationTypes(app.context)
        if (consultationSeed.seeded) process.stdout.write(`Loaded ${consultationSeed.types} suggested consultation types (all switched off).
`)
        if (shopSeed.seeded) process.stdout.write('Loaded the tier comparison and the FULL EXPERIENCE offer.' + '\n')
        if (projectSeed.seeded) process.stdout.write(`Loaded ${projectSeed.projects} projects and ${projectSeed.media} images.
`)
        process.stdout.write(result.seeded ? `Loaded ${result.services} services, ${result.packages} packages, ${result.extras} add-ons and ${result.faq} FAQ entries.\n` : 'The catalogue is not empty: nothing was changed.\n')
        return
      }
      case 'admin': {
        const [action, email, extra] = args
        if (action === 'list') {
          for (const user of listUsers(db)) process.stdout.write(`${user.email}\t${user.role}\t${user.status}\tlast sign-in: ${user.last_login_at ?? 'never'}\n`)
          return
        }
        if (!email) throw new Error('Give the administrator\'s e-mail address.')
        if (action === 'create') {
          const role = (extra ?? 'admin') as Role
          if (role !== 'admin' && role !== 'editor') throw new Error('The role must be admin or editor.')
          const user = await createUser(db, systemClock, { email, password: await askPassword(email), role })
          process.stdout.write(`Created ${role} ${user.email}.\n`)
          return
        }
        const user = findUserByEmail(db, email)
        if (!user) throw new Error(`There is no administrator ${normalizeEmail(email)}.`)
        if (action === 'password') {
          await setPassword(db, systemClock, user.id, await askPassword(email))
          const closed = destroyUserSessions(app.context, user.id)
          process.stdout.write(`Password changed for ${user.email}; ${closed} session(s) closed.\n`)
          return
        }
        if (action === 'disable' || action === 'enable') {
          setUserStatus(db, systemClock, user.id, action === 'disable' ? 'disabled' : 'active')
          if (action === 'disable') destroyUserSessions(app.context, user.id)
          process.stdout.write(`${user.email} is now ${action === 'disable' ? 'disabled' : 'active'}.\n`)
          return
        }
        throw new Error('Use: admin create|password|disable|enable <email>, or admin list.')
      }
      case 'maintenance': {
        process.stdout.write(`${JSON.stringify(runMaintenance(app.context), null, 2)}\n`)
        return
      }
      case 'ai': {
        const [what] = args
        const { availability, loadSettings } = await import('./modules/ai/settings.ts')
        const { readVerification, verificationLabel } = await import('./modules/ai/verification.ts')
        const { AI_MODEL_ID, AI_MODEL_NAME } = await import('./modules/ai/model.ts')
        if (what === 'status') {
          const verification = readVerification(app.context)
          process.stdout.write(`${JSON.stringify({ requiredModel: `${AI_MODEL_NAME} (${AI_MODEL_ID})`, apiKey: config.ai.apiKey ? 'set' : config.ai.keyProblem === 'malformed' ? 'malformed' : 'missing', ceilings: config.ai.ceilings, modelOverrideRejected: config.ai.modelOverride !== null, operatorEnabled: config.ai.enabled, verification: { ...verification, fingerprint: undefined, label: verificationLabel(app.context, verification) }, availability: availability(app.context), settings: loadSettings(app.context) }, null, 2)}
`)
          return
        }
        if (what !== 'check') throw new Error('Use: ai status | ai check --live')
        // The connection test makes ONE REAL, PAID request (a few tokens) to the provider, so it never runs by accident: it needs --live.
        if (!args.includes('--live')) {
          process.stdout.write(
            [
              'This is the live smoke test: it sends ONE real request (a few tokens, a fraction of a cent) to Claude Haiku 5.5 with the key in the environment.',
              'Nothing was sent. Run "ai check --live" to do it on purpose.',
              '',
            ].join('\n'),
          )
          process.exitCode = 2
          return
        }
        // The connection test: one minimal request to the required model; records the result; never switches the assistant on.
        const result = await app.context.assistant.connectionTest(null)
        process.stdout.write(`${JSON.stringify(result, null, 2)}
`)
        if (!result.ok) process.exitCode = 1
        return
      }
      case 'erase': {
        const [email] = args
        if (!email) throw new Error('Give the e-mail address to erase.')
        const confirm = await prompt(`Delete every message, request, booking, client account and delivery record held for ${normalizeEmail(email)}? Type yes: `, false)
        if (confirm.trim().toLowerCase() !== 'yes') throw new Error('Cancelled.')
        process.stdout.write(`${JSON.stringify(eraseByEmail(app.context, email), null, 2)}\n`)
        return
      }
      default:
        process.stdout.write('Commands: migrate, seed, check, admin create|password|disable|enable|list, backup, maintenance, erase, ai check|status. See server/src/cli.ts.\n')
        process.exitCode = command ? 2 : 0
    }
  } finally {
    db.close()
  }
}

run().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
