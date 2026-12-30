# Release readiness and operational safety (TASK 46)

An evidence-based audit of TASK 41 to 45 (migrations 0021, 0022, 0023, the evaluation lock, waiting slots, the daily maintenance) for one question: **can this branch be deployed to,
and operated on, a Render service with a SQLite file on a persistent disk, and can it be recovered when something goes wrong?** Everything below was run on throw-away databases in a
temporary folder, on a Windows development machine. No production database, production configuration, secret, customer record, deployment or push was touched (see "What was not done").

Where a statement comes from reading the code and not from a test, it says so ("by reading"). Where a number is from a test, the test file is named. `TEST_RESULTS.md` has the
commands and counts; this file has the reasoning, the matrix and the procedures.

> **Since TASK 48** (`integration/release-1`, see [INTEGRATION_REPORT.md](../release/INTEGRATION_REPORT.md)) the single-file backup of TASK 46.1 is in
> `server/src/modules/backups/singleFile.ts`, unchanged; `backups/local.ts` there is the operational hardening line's folder backup and restore. File and line references below are
> to the feature branch as it was audited.
>
> **Since TASK 48.1** the folder backup and restore of `local.ts` prepare and check everything in a staging folder, publish the manifest (backup) or the database (restore) last, and
> take back what a failed attempt made. A restore now refuses a pictures folder that exists, even an empty one. What is and is not guaranteed:
> [RESTORE_DRILL.md](../operations/RESTORE_DRILL.md). It changes nothing in the verdict below: nothing was verified in production or on Render's disk (the test suite has passed on Linux in CI).
>
> **Since TASK 48.2** `.backup-incomplete` decides: `backup verify` rejects and `backup restore` refuses a folder that holds it, whatever else is in it, and also when it cannot be
> checked. Removing it is the last step of making a backup, and a marker that will not go fails the backup. Still open, and not resolved by this: Render's filesystem is unverified,
> no restore drill has run in production and the real Google Drive is unverified. (The Cloudflare `Workers Builds` failures seen then came from preview builds of branches other than
> `main`, turned off on 2026-12-30; see the repository's README.)

## Verdict

**READY WITH CONDITIONS.** The Automation Center itself (the three migrations, the lock, the waiting slots, the maintenance step) is safe to deploy to a single SQLite instance:
the migrations are additive and transactional, the runner refuses what it must refuse, the lock and the runs recover without a duplicate run after a killed process, and a backup
taken with the fixed command restores into a working application. The conditions are about the **deployment around it**, not about the feature:

1. **The migration lineages must be merged first, if production has migration 30.** This branch refuses to start on a database that records a migration it does not have
   (`deployment/render-cloudflare` has `0030_gmail_messages.sql`). Whether production has it is not known to this audit (production was not inspected). See "Compatibility and rollback".
2. **A verified backup is taken before the first start of the new build** and a restore drill is done once on a scratch path (procedure below). Since TASK 46 the backup command is
   correct for that purpose; before it was not (finding 1). The folder it writes to must support hard links (finding 15): run it once on the instance to see that it succeeds there.
3. **One instance at a time.** The lock and SQLite coordinate processes on one machine and one disk. Do not run two instances on two hosts.
4. **The owner knows what "forward only" means here:** going back is "restore the backup", and everything written after the backup is lost. An older build never reverses a migration;
   it refuses to start on a newer database.
5. **The frequent-restart limit is accepted** (scheduled automations run from the daily maintenance, which restarts its day at every start). Already a documented owner decision in
   `LAUNCH_CHECKLIST.md`.

It is **not ready** to be deployed, unchanged, onto a production database that has migration 30 or any other number this branch does not contain.

## Findings

Severities are for operating the system, not for security (the security audit is `SECURITY.md`). "Fixed" means fixed in this commit with a regression test that fails without the fix
(see the mutation check in `TEST_RESULTS.md`).

| # | Severity | Where | What | Status |
| --- | --- | --- | --- | --- |
| 1 | **High** | `server/src/cli.ts` (`backup`, before the change at line 176 of HEAD) | The command line backup opened the database through the same path as every other command, which **applies pending migrations first**, then copied. The documented update sequence ("pull the new code, `npm run server:backup`, restart") therefore backed up the already-upgraded database: the "backup before the upgrade" did not exist, and restoring it after a bad upgrade restored the new schema. Reproduced by a probe: a database at schema 21 was migrated to 23 by `backup`, and the copy was 23. | **Fixed.** `backup` is handled before the database is opened for migration, applies none, and says so (`cli.ts:120-135`). Tested with the real command line tool. |
| 2 | Medium | `server/src/modules/system/maintenance.ts` | The maintenance reported `failed: true` for a refused evaluation (another one holds the lock: nothing is wrong) and for a failed one alike, and the removal of old runs sat in the same `try` as the evaluation, so a refused or failed evaluation also skipped the purge. | **Fixed.** Two separate `try` blocks; `reason: 'already_evaluating' \| 'error' \| null` tells them apart; the message of an error is never logged, only its kind (`maintenance.ts:55, 66-87`). |
| 3 | Low–Medium | `VACUUM INTO` target in the CLI backup | A `VACUUM INTO` that is killed or fails (full disk) leaves a **partial file at the target name** (probe: 5,050,368 bytes of a 246,382,592-byte database), and nothing checked the copy. A partial file named like a backup is the worst kind of backup: it looks like one. | **Fixed.** `server/src/modules/backups/local.ts`: written to `<target>.<random>.partial`, opened read-only and checked (`integrity_check` exactly one row `ok`, `foreign_key_check` empty, `schema_migrations` present), compared with the source's migration count and highest version, and given the target name only then (by a hard link, finding 15); on any failure the partial and its `-wal`/`-shm`/`-journal` are removed (`local.ts:114-139`). A `DATABASE_PATH` that points at no database is refused (an empty database used to be created and backed up). |
| 4 | Low–Medium | `server/src/db/migrate.ts` | Two starts at once on one file: the loser read the list of applied migrations before the winner committed, tried to apply migration 1 again and reported "Migration 1 (init) failed and was rolled back: table admin_users already exists", a **misleading message** that looks like a broken migration (probe P2). The data was never at risk (the transaction rolled back). | **Fixed.** Inside the migration's own transaction (`BEGIN IMMEDIATE`) the runner asks again whether that version is recorded: same checksum, skip; other checksum, refuse with "another process applied it with different contents" (`migrate.ts:97-121`). |
| 5 | **High, if production has migration 30; none otherwise** | migration lineage | `main` has 0001–0008; `deployment/render-cloudflare` has 0001–0008 and `0030_gmail_messages.sql` (no common migration after 0008); `feature/consultation-booking` has `0040_…`; this branch has 0001–0023. This branch alone refuses a database that has 30. A merged chain applies 9–23 after 30 (the runner applies what is missing, in order, and does not require the numbers to be contiguous; tested). | **Documented, owner decision.** Merge before deploying; never renumber or edit an applied migration. |
| 6 | Medium | `maintenance.ts:60-66` | The steps before the Automation Center step (expired sessions, tokens, assistant purge, proposals) are not isolated: an exception in one of them aborts the whole run, including the Automation Center step. `main.ts:82-89` catches it and logs "maintenance failed", and the next run is a day later. | **Documented.** Not changed: those steps belong to other features and have not failed; the Automation Center can still be evaluated by the button. |
| 7 | Medium | `main.ts:82-89` | The daily timer is `setInterval(…, DAY)`: the first run is a day after the start and every restart resets it. A service that is restarted or redeployed more often than daily never runs the maintenance. No catch-up. | **Documented** (already an owner decision in `LAUNCH_CHECKLIST.md`). The button and `cli.ts maintenance` do the same work. |
| 8 | Medium | `server/src/modules/backups/googleDrive.ts:116-147` | The Google Drive backup is not covered by the new checks: the snapshot is not verified before it is uploaded; the day's folder has no completion marker, so a half-uploaded day looks like a backup; an upload first deletes the file of the same name (`googleDrive.ts:84-86`), so a failed repeat on the same day leaves that day without it; the retention prune runs only after a successful run (good: old copies are kept while new ones fail), so partial days can accumulate while it keeps failing; the snapshot is read whole into memory (about the size of the database) and `VACUUM INTO` is synchronous, so the process answers no request while it runs. Not changed (outside the Automation Center; no real Google call is allowed here). | **Documented.** |
| 9 | Low–Medium | `server/src/db/database.ts:72-73` | `journal_mode = WAL` with `synchronous = NORMAL`: a crash of the **process** loses nothing that was committed, but a power cut or an operating-system crash can lose the last few commits (WAL is not synced at each commit). For the Automation Center that means a run's completion could be lost and the slot run once more after such a crash. A repeated run of the read-only types is harmless; the proposal type skips a request that already has an open proposal (`checks.ts:222`), so it does not propose the same thing twice. | **Documented.** Not changed (a global durability trade-off of the whole application, not this feature's to make). |
| 10 | Low | whole design | One machine and one disk only (see "Single or several instances"). | **Documented.** |
| 11 | Low | `automation_events`, `audit_log` | Append-only and not bounded (triggers refuse UPDATE and DELETE on the events). Growth is small (one run row is bounded by the purge; one or two audit lines per run), but there is no policy. | **Documented**, policy proposed below; nothing is deleted automatically. |
| 12 | Low | `engine.ts:29`, `engine.ts:367` | One evaluation can run 20 checks of up to 5 seconds each, synchronously, in the one Node process: up to about 100 seconds in which the server answers no request. Checks are bounded reads and take milliseconds in the tests; the bound is the worst case. | **Documented.** |
| 13 | Low | `GET /overview`, `GET /runs` | Reads that call `recoverInterrupted` and so may write (close a run that has been "running" for more than ten minutes). Idempotent and conditional. | **Documented.** |
| 14 | Low | waiting slots | A slot that waited runs as its first attempt in the next evaluation after its automation is free (at most one per automation per evaluation); with a daily maintenance it can be a day late. Never run twice. | **Documented** (already in `TRIGGER_AND_EXECUTION_MODEL.md`). |
| 15 | Medium | `server/src/modules/backups/local.ts` (TASK 46.1, found reviewing TASK 46) | The publication of TASK 46 looked for the target and then renamed onto it. The two steps are not one: of two backups writing to the same name, both could find it free, and the second `rename` **silently replaced** the first backup (on NTFS and on POSIX `rename` replaces a file that is there). The same gap would replace any file created at that name in between. | **Fixed (TASK 46.1).** The verified copy is flushed to disk and published with a hard link, which is atomic and fails when the name is taken; there is no fallback (`local.ts:90-99`). See "How the copy gets its name". |

No Critical finding. Nothing found loses or corrupts data on the paths the Automation Center owns.

## Migration safety

What the runner does (`server/src/db/migrate.ts`): numbered `NNNN_name.sql` files; each applied inside one transaction (`BEGIN IMMEDIATE`) together with its row in
`schema_migrations` (version, name, checksum of the CRLF-normalised file, time); refuses a database that records a version the code does not have ("Refusing to start on a newer
schema", line 79) and a file that changed after it was applied; `-- migration: foreign-keys-off` for table rebuilds. `main.ts` aborts the start (exit 1, "The server could not
start: …", line 118) when a migration fails or the database is newer; with `MIGRATE_ON_START=false` and pending migrations it logs and exits 1 (lines 39-40). `/api/ready` reports
migrations as current or pending.

| Question | Answer | Evidence |
| --- | --- | --- |
| Fresh database reaches the whole chain, WAL, foreign keys on, integrity ok, nothing pending | yes | `releaseReadiness.test.ts`, "takes a fresh database file to the whole chain…" |
| Applying twice changes nothing | yes, no record changes | "does nothing the second time" |
| 0022 and 0023 are additive and the constraints work | `automation_pending_slots`: primary key (automation, slot), a CHECK on the slot's format, `ON DELETE CASCADE` from `automations`; `automation_evaluation_lock`: one row; the partial unique index allows one `running` run per automation. Tested by inserting what the constraints must refuse (second running run, slot "tomorrow", unknown automation, a duplicate slot) and by deleting an automation | "gives the Automation Center tables the foreign keys, cascades, constraints and indexes…" |
| Indexes cover the hot queries | `EXPLAIN QUERY PLAN` of eight queries of the evaluation, the lock and the recovery shows no full scan of an Automation Center table | "has an index for every query…" |
| Upgrade from the schema before TASK 43 (0021) keeps data | an automation, a run and an event survive byte for byte (`SELECT *` before and after), the new tables start empty, integrity and foreign keys ok | "upgrades a database file … from the schema before TASK 43" |
| Upgrade from before TASK 44 (0022) | covered by TASK 44's tests (`automationLock.test.ts`, "migration 0023": automations, runs and waiting slots in place) | existing file |
| A failing migration leaves the data as it was | a deliberately broken migration (creates a table, inserts, then fails) is rolled back completely (the table is gone, every Automation Center row and `schema_migrations` unchanged), the error names the migration, the status shows 1 pending, a second try behaves the same, and the fixed file then applies | "leaves a database with data exactly as it was when a later migration fails…" |
| Two starts at once | the second skips what the first applied; a different checksum is refused (finding 4). Simulated by giving the second connection the stale list the real race produces (a stale read is the only thing the race needs; the real race was reproduced once by a probe before the fix) | "lets two starts on one database both succeed…", "does the same in the middle of an upgrade…" |
| Failure is visible | a real `main.ts` process on a newer database exits 1 with "The server could not start: The database has migration 99, which this version of the server does not know", and the database is unchanged; with `MIGRATE_ON_START=false` and pending migrations it exits 1 with "pending migrations" and applies none | "the start of the server (a real process)" |

**Recovery from a failed or unwanted migration** (forward only: there is no "down"):

- **A migration fails at start.** It was rolled back; the data is as before the start. Fix the migration (a new file with a new number; **never edit an applied one**, the checksum
  refuses it) and start again. Migrations that succeeded earlier in the same start stay applied: after "22 applied, 23 failed" the old build (which does not know 22) will refuse, so
  the choices are to fix forward or to restore the backup.
- **A migration succeeded and the new build must be abandoned.** Stop the service, restore the backup taken before the upgrade onto `DATABASE_PATH` (delete the `-wal` and `-shm` files
  of the old file), start the **old** build. Everything written after the backup is lost (customers' new inquiries, quotes, bookings, runs). The old build does not reverse anything:
  it would refuse the new database ("Refusing to start on a newer schema", tested for builds without 0023, without 0022 and without 0021).
- **Do not** try to make an old build start on a newer database by deleting rows from `schema_migrations`: the tables stay, the new code's data stays, and the next start would try to
  apply the migration again onto existing tables.

## Compatibility and rollback

| # | Database | Code | Result | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Fresh file | this branch | the whole chain 0001–0023, in order | `releaseReadiness.test.ts` |
| 2 | Schema of the build before TASK 43 (0021) with automations, runs and events | this branch | applies 0022 and 0023; data identical; new tables empty | `releaseReadiness.test.ts` |
| 3 | Schema before TASK 44 (0022) with automations, runs and waiting slots | this branch | applies 0023; slots and runs untouched | `automationLock.test.ts` (TASK 44) |
| 4 | This branch's own schema (0023) | this branch, started again or by a second process | nothing applied, nothing changes | `releaseReadiness.test.ts` |
| 5 | This branch's schema (0023) | the build before TASK 44, before TASK 43, before PROMPT 41 | **refused at start**, database unchanged. An older build is not a rollback | `releaseReadiness.test.ts`, "is refused by a build that does not know the newest migrations…" |
| 6 | A database from another lineage (e.g. 0001–0008 plus `0030_gmail_messages.sql`, the deployment branch) | this branch alone | **refused at start**, database unchanged. With that file in the chain the missing 9–23 are applied after 30 and the Gmail data survives | `releaseReadiness.test.ts`, "treats a database from another lineage…" (the Gmail migration is a stand-in file with the same number, not the real one) |

What is **not** tested: a copy of the real production database (not allowed and not available); the real `0030` file and the real production data volume; migrations 9–20 on a
database with production-sized data (the chain is tested on empty tables and on the Automation Center's rows).

TASK 47 rehearsed the upgrade with the real `0030` and `0040` files on synthetic data (not a committed test) and wrote the integration and deployment plan:
[INTEGRATION_PLAN.md](INTEGRATION_PLAN.md). Where its sections 6, 7 and 10 are more precise than the sequences below, follow the plan.

The matrix answers "the current production schema" only conditionally: the production schema is **not known** here. Read it before deploying: `GET /api/ready` (migrations current or
pending) or `SELECT version FROM schema_migrations ORDER BY version` on a copy of a backup, never on the live file with a writer.

## Backup and restore

**Which file.** One file, `DATABASE_PATH`, in WAL mode: committed changes may live in `<file>-wal` and are not in `<file>` until a checkpoint. **Copying the `.sqlite` file of a running
server is not a backup** (tested: a row committed by another connection is in the WAL and not in the main file; the backup contains it). The two supported ways are
`npm run server:backup -- <file>` (`VACUUM INTO`, a consistent snapshot of committed data, taken while the server runs; uncommitted data is not in it, tested) and the Google Drive
backup (same method, finding 8). Media (pictures) are separate files in `MEDIA_DIR` and are **not** in the database backup; only the Drive backup uploads them.

**What is complete.** The copy contains everything in the file: migrations and their history, automations, versions, approvals, runs, events, waiting slots, the lock row, the audit
log, administrators and sessions. Test: with a running server, an approved automation, a manual run "in progress", a waiting slot and a held evaluation lock, the CLI backup was made
by a separate process; every one of nine tables compared row for row with the live database.

**Partial files.** A copy is written as `<target>.<random>.partial` in the target's folder and gets the target name only after the checks pass (finding 3). A `.partial` file left by a
killed backup is junk: delete it, never restore from it. Tests: a failing copy, a cut-short copy, a file that is not SQLite, a copy of another schema version, an existing target, a
database without `schema_migrations`: none leaves a file at the target or anything beside it.

**How the copy gets its name (TASK 46.1).** `VACUUM INTO` writes the partial file; it is opened read-only and checked; its data is flushed to disk (`fsync`, which SQLite does not do
for a `VACUUM INTO` copy); then `link(partial, target)` gives it the target name; then the temporary name is removed. `link` is one atomic step that fails with `EEXIST` when anything
has the name, so **of any number of backups racing for one name exactly one publishes, and no file is ever replaced**. An earlier look for the target only saves making a copy that
could not be published; the guarantee does not rest on it.

- **Requirement:** the filesystem of the target's folder must support hard links (NTFS: verified here; ext4 and other Linux filesystems support `link`, **not verified on Linux or on
  Render's disk**). FAT and exFAT do not; some network filesystems do not.
- **Where it cannot link,** the backup fails with `the filesystem did not make a hard link (<code>)`, writes nothing at the name and removes its copy. There is no weaker fallback
  (no `rename`, no copy), on purpose.
- **A loser** fails with `… already exists (it appeared while the backup was being made); it was not replaced.` and removes only its own temporary files.
- **If the temporary name cannot be removed** after a successful publication (another program holding it), the backup is still reported as made, and a line on stderr names the file
  to delete. It is a second name of the backup itself, not a second copy.
- **Remaining limits:** the folder entry is not flushed (after a power cut the name may be missing; it cannot point at half a file on a filesystem that honours `fsync`, and no power
  cut was tested); a stale `-journal` or `-wal` left beside the target name by some earlier, unrelated database is not looked for; someone with write access to the folder can still
  replace or delete the file afterwards.
- **Tests:** two publications interleaved deterministically in one process (the second completes between the first one's checks and its publication), and **four separate processes**
  held at a barrier until all four have written and checked their copies, then released together: one publishes, three are refused, the file holds the winner's data, nothing else is
  left. Also: an existing file kept byte for byte, a file appearing after verification, three "no hard links" error codes, the flush order and its failure, a failing clean-up.

**Failures are visible.** The command exits 1 with a one-line reason (`There is no database at …`, `… already exists`, `the copy failed SQLite's integrity check`, `… does not record
the same migrations`, `… did not make a hard link`); on success it prints two lines, `Backup written to <file> (<bytes> bytes).` (as before) and `The copy was opened and checked; no migration was applied (schema version N, M migrations).`
The Drive scheduler logs an error and e-mails the owner (`googleDrive.ts:165-180`) and logs success; it does not verify the snapshot.

**Retention.** The local command has none: files are the operator's to rotate (a backup holds data the application has since deleted; keep the lifetime in line with
`RETENTION_DAYS`). The Drive backup deletes folders older than `BACKUP_RETENTION_DAYS` only after a successful run (`googleDrive.ts:134-143`).

**Restore (drill done on a scratch path).** 1. Stop the service. 2. Put the copy at `DATABASE_PATH`; delete `<file>-wal` and `<file>-shm` of the old file. 3. Start the build that
matches the copy's schema, or a newer one (it applies what the copy lacks). 4. Check `/api/ready`, sign in, open the Automation Center. The test did this with the actual
implementation: the CLI backup of a server with the state above was copied to a different path and a **new application was started on it** (initialisation, migrations check, seeds
off): the migrations, the integrity and foreign keys, the administrator's sign-in, the automations and runs through the real API, the waiting slot and the lock row were all there.
The restored state is the state a crash would have left, and it recovers the same way: the lock is respected until its ten-minute lease is over, the run that was "going" is closed as
interrupted, the waiting slot runs once as its first attempt and then the latest slot, nothing twice.

**What a restore does not give back:** anything written after the backup; the media if only the database was copied; sessions (administrators sign in again if the sessions table of
the copy has expired rows).

**Disk space.** `VACUUM INTO` writes a complete second copy of the database to the target's folder, so the target's disk needs free space about the size of the database (a full disk
fails the command cleanly now). On Render the persistent disk is a single volume: a backup written to it is not off-site; copy it off the machine.

## The evaluation lock and the crash windows

The lock (`lock.ts`) is a lease row with a random token, ten minutes (`EVALUATION_LEASE_MS`), taken in one statement that inserts the row or takes over an **expired** one, renewed
before each scheduled run, released by token in a `finally`. `recoverInterrupted` (`engine.ts:193`) closes a run that has been `running` for more than ten minutes
(`INTERRUPTED_AFTER_MS`) as `failed` / `interrupted`, which settles its slot and is never counted as a failed attempt.

| Where the process dies | What is on disk | What happens next | Evidence |
| --- | --- | --- | --- |
| After taking the lock, before anything else | a lock row | other evaluations are refused (`already_evaluating`) until the lease is over, then take it over (and log it) | `automationLock.test.ts` (recovered from a holder that crashed; not takeable one millisecond early) |
| After the slot is chosen, before the run row | the lock only (nothing else was written) | as above; the slot is still the latest and is run by the next evaluation once | by reading, plus the row above |
| After the run row (`running`), before its completion | a lock row and a `running` run; completion is **in an uncommitted transaction** | the transaction is rolled back by SQLite when the next connection opens the file; the lock holds for its lease; the slot is already settled by the `running` run (not run again); after ten minutes the run is closed as interrupted with no failure counted | `releaseReadiness.test.ts`, "a process that is killed…" (a real child process, `SIGKILL`, with the completion transaction open): integrity ok, the run still `running`, the automation without a last run, the lock the dead process's; nothing run twice; failure count 0 |
| After completion, before the slot's note is deleted | a completed run and a note for the same slot | the next evaluation drops the note (its run exists) and does not run it | `releaseReadiness.test.ts`, "are dropped, not run, when their run already exists" |
| A process stalled longer than the lease, then resumes | its run closed by another process | it does not account for the run (TASK 44.1) | `automationLock.test.ts` (TASK 44.1) |
| Backup taken in the middle of an evaluation, restored | the same state as a crash | recovers as above | `releaseReadiness.test.ts`, backup test |

The clocks in these tests are injected; the only real process boundary is the killed child and the CLI. What was not done: a real operating-system crash or power cut (finding 9), a
process suspended for longer than the lease by the operating system, and the window between the ownership check and the statement that follows it (documented in TASK 44: the
idempotency key and the one-running-run index still stop a second run).

## Waiting slots: lifecycle and growth

A slot that was due while a run of its automation was going is kept in `automation_pending_slots` (migration 0022) and run, as its first attempt, when the automation is free.

- **Bounded:** one statement inserts a note only while the automation has fewer than `MAX_PENDING_SLOTS` (3); the oldest are the ones kept. Tested through the engine over five days of a
  busy automation: 1, 2, 3, 3, 3 notes, and the three oldest slots.
- **Removed:** when its run exists (see above), when its automation is no longer active or has no schedule (before anything is looked at; tested), when the automation is deleted
  (`ON DELETE CASCADE`, tested), after it ran.
- **Survives a restart** and keeps waiting while the automation is still busy (tested with a restart in between; nothing is written to `automation_runs` for a note).
- **Storage:** at most three small rows per automation. `automation_runs` is bounded by `purgeRuns` (`engine.ts:403`): runs older than 180 days go, no automation keeps more than 500,
  the latest real run of each stays. Not measured: the byte size of a run row; the bound is by count.
- **No automatic deletion of audit history.** `automation_events` (triggers refuse UPDATE and DELETE) and `audit_log` grow by a line per lifecycle step and per run. **Proposed policy
  (not implemented, the owner's decision):** keep them for as long as the owner needs to answer "who approved this and what did it do"; if the file ever has to shrink, export the rows
  older than a chosen age with a reviewed one-off script, keep the export with the backups, and only then delete, never by a timer. The file does not shrink when rows are deleted
  (SQLite keeps the pages); `VACUUM` would, and it needs the same free space as a backup.

## The daily maintenance

`runMaintenance` (`maintenance.ts:58`): called by the daily timer (`main.ts:82`), by `node server/src/cli.ts maintenance` (a second process) and by the administrator's "Run
maintenance" button. The Automation Center step:

- **Busy versus conflict is distinguishable.** `automationCenter: { evaluation, purgedRuns, failed, reason }`: `failed: true, reason: 'already_evaluating'` (another evaluation holds the
  lock; nothing is wrong; the log says "another evaluation holds the lock"), `reason: 'error'` (something failed; the log says "could not be evaluated" and the error's name, never its
  message, which may hold a path), or `reason: null`. An automation that is merely busy is not a failure at all: it is `deferred` inside the evaluation (TASK 42/43).
- **Failure isolation inside this step.** Evaluation and purge are separate; a refused or failed evaluation still removes the old runs; a failed purge keeps what the evaluation did
  (`failed: true, reason: 'error'`, the old runs stay until the next day). Tested for all three, including that the lock is released after an error and the next maintenance works.
- **Not isolated from the steps before it** (finding 6).
- **Observability.** `main.ts` logs the whole result at `info` (`maintenance`), so `reason` and the counts are in the log; the administrator's button returns it.
- **Bounded.** At most 20 runs per evaluation and 5 seconds per check; the purge is two statements. Worst case blocks the event loop for about 100 s (finding 12).
- **No new scheduler, worker or queue.** A test fails if any file of `server/src/modules/automation/` contains `setInterval`, `setTimeout`, `worker_threads`, `child_process`,
  `cluster`, `new Worker`, `queueMicrotask` or `setImmediate`, or if `main.ts` has a timer other than the one daily interval (the backup scheduler's `setTimeout` is in another file).

## Single or several instances

SQLite in WAL mode lets several **processes on one machine** share the file; the lock row and the one-running-run index work between them (tested with a real second process in TASK
44). Two instances on two hosts cannot share a SQLite file (and Render does not let a service with a persistent disk run more than one instance, as far as the documentation I know says;
**the owner should confirm this on the dashboard, it was not checked here**). If the platform ever runs several instances, the lock does not coordinate them and the whole
application, not only this feature, would need a networked database first.

A deploy that briefly overlaps the old and the new process on the same disk is the case to avoid with pending migrations. If it happens, the migration runner is safe (finding 4),
and the old process's lock and the new one's evaluation exclude each other; a new migration the old build does not know makes the old build refuse its **next start**, not stop it.

## Safe deployment sequence

1. **Decide the lineage** (finding 5): read production's highest migration; merge the branches that have migrations production has, run the full checks on the merged result.
2. **Back up the live database** before the new build starts: `npm run server:backup -- <dated file>` on the instance. Before the deploy that is the **running** build's command, which does
   not verify the copy: check it yourself (the command in INTEGRATION_PLAN.md, section 7). Copy the file **off** the persistent disk. Copy the media folder if pictures matter.
3. **Restore drill, once, on your own computer** (the new build is not on the instance before the deploy): copy the downloaded backup to a scratch path and start the new build on it; check `/api/ready`.
4. **Deploy** with a single instance; read the start-up log: `migration` lines, no "could not start".
5. **After start:** `/api/ready` current; open `/admin/automation-center`; the checks of `LAUNCH_CHECKLIST.md`; after the first day check "Last checked".
6. **Keep the backup** until the new build has run through a daily maintenance.

## Recovery sequences

| Symptom | What it means | Do |
| --- | --- | --- |
| "The server could not start: Migration N (…) failed and was rolled back" | that migration failed; data as before | fix forward (new file) or restore the backup and start the old build; do not edit an applied migration |
| "…has migration N, which this version of the server does not know" | the database is newer than the code (older build on a new database, or another lineage) | start the newer build, or restore the backup taken before the upgrade onto the old build; never edit `schema_migrations` |
| "Check what is due now" or the maintenance says another evaluation is going (`already_evaluating`) | a lock is held, by a live evaluation or a dead process | wait up to ten minutes; it is taken over automatically and the log says so. Do not delete the row by hand unless its `expires_at` is long past |
| A run stays "running" | the process died during it | after ten minutes the next evaluation, or any read of the overview or runs, closes it as `interrupted`; nothing to do |
| Maintenance log: `failed: true, reason: 'error'` | a step failed | read the log line before it (the kind of error, not its text); the evaluation and the purge fail independently; retry by the button |
| A `*.partial` file beside a backup | a backup was killed | delete it; never restore from it; run the backup again |
| `backup`: "… already exists (it appeared while the backup was being made); it was not replaced" | another backup (or something else) took that name first | nothing was lost; keep the file that is there, or run again with another name |
| `backup`: "the filesystem did not make a hard link (…)" | the target's folder cannot publish atomically | write the backup to a folder on a filesystem with hard links, then copy it where it is wanted |
| The disk is full | a backup fails cleanly; the application's own writes fail | free space; a backup needs about the size of the database |

## What was not done

No production database, production configuration, secret, customer or private record was read or changed. Nothing was deployed, merged, rebased or pushed; no other branch was
switched to or edited (other branches were read with `git show` and `git ls-tree` only). No migration was run against anything but throw-away files in the temporary folder. No
historical migration was modified. No real e-mail, Anthropic call or Google call. The scheduler, worker or queue the brief forbids were not added.

Not verified: a copy of the real production database or its size; the real `0030` file; Render's own behaviour (instances, disk, deploy overlap, restart frequency, whether the disk is
snapshotted); an operating-system crash or power cut; the hard link publication on Linux, ext4 or Render's disk (tested on Windows NTFS only); the Google Drive backup against Google;
the real maintenance over a real day; Safari, Firefox and a physical phone.

## Owner actions

1. Read production's migration list (finding 5) and decide the merge order.
2. Take and keep a verified backup before deploying; do the restore drill once; copy backups off the disk.
3. Confirm on Render that the service runs one instance with the disk, and how often it restarts.
4. Decide whether `synchronous = NORMAL` (finding 9), the Drive backup's missing completion marker (finding 8) and the unbounded audit history (finding 11) need work before or after launch.
