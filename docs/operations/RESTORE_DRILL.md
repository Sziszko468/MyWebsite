# Restore drill

A backup is only a backup once it has been restored. This page is the procedure, in the order to run it, what a restore guarantees, and the evidence from the last drill (2026-12-29). Run it again after any change to the backup code, and at least once a quarter on a backup downloaded from the real Drive folder.

The restore commands **never** write to the live database, never overwrite a file that exists, and refuse a backup that does not pass its own checks. They are safe to run on the server's machine; they are still best run on a different one.

## The procedure

You need: a downloaded backup folder (from Drive: one run's folder, the newest that has a manifest, with `database.sqlite[.enc]`, `manifest.json[.enc]` and `media/`), the repository checked out at the same version or newer, Node 22, and, if the backup is encrypted, the key.

```bash
# 1. Is the backup whole? Sizes and SHA-256 of every file; the database opens and passes SQLite's own checks.
BACKUP_ENCRYPTION_KEY=<the key> npm run server:backup -- verify <backup folder>

# 2. Restore into NEW paths: neither the database file nor the media folder may exist. It verifies again first.
BACKUP_ENCRYPTION_KEY=<the key> npm run server:backup -- restore <backup folder> <new database file> --media <new media folder>

# 3. Prove it: boot a throw-away server on the restored copy and ask whether it is ready.
DATABASE_PATH=<new database file> MEDIA_DIR=<new media folder> APP_SECRET=<32+ random characters> PORT=8872 npm run server:start
curl -s http://127.0.0.1:8872/api/ready      # expect {"data":{"status":"ready","checks":{"database":"ok","migrations":"current",…}}}
```

Leave out the key when the backup is not encrypted. The key is read from the environment, never from the command line, so it does not end up in a shell history.

### To really recover (the live site lost its data)

Only after the three steps above succeeded on the copy you are about to use, and with the owner's go-ahead:

1. Stop the service (Render: suspend it, so nothing writes while you work).
2. Keep what is there. Do not delete the old database file: move it aside (`app.sqlite` to `app.sqlite.broken-<date>`) or take a copy.
3. Put the restored database where `DATABASE_PATH` points and the pictures where `MEDIA_DIR` points. On Render that is the persistent disk (reported as `/var/data`, **not verified**), through the shell of the service.
4. Start the service. `/api/ready` must say ready; sign in to the administration; open the System page: migrations current, disk space sensible.
5. Anything created between the backup and the loss is gone. Say so to the people it concerns. E-mails already sent cannot be unsent.
6. Run a backup by hand, or wait for the next one, and check the System page shows it.

### Going back after a bad migration

A snapshot is a plain SQLite file named `pre-v<from>-to-v<to>-<time>.sqlite` in `MIGRATION_SNAPSHOT_DIR` (default: `migration-snapshots` beside the database). With the service stopped, copy it to a new file, check it with `PRAGMA integrity_check`, point `DATABASE_PATH` at it (or move it into place as in the steps above), and deploy the previous version of the code that matches that schema. [INCIDENT_RUNBOOK.md](INCIDENT_RUNBOOK.md) has the full order.

## What a restore does, and what it guarantees

In this order:

1. **Refuses unsafe paths**, before reading anything: the live database and its `-wal`, `-shm`, `-journal` files; anything inside the backup folder; a database and a pictures folder that are the same place or inside one another; a database path where something is (also a left-over `-wal`, `-shm` or `-journal` beside it); **a pictures folder that exists at all, even an empty one**. The command also refuses anything after the two paths that is not `--media <folder>` (a flag typed wrong, or an empty value), instead of restoring without the pictures.
2. **Verifies the whole backup** (as `verify` does). A folder that holds `.backup-incomplete` fails here, whatever else is in it: nothing is staged and nothing is created.
3. **Stages** the database in `<database file>.restoring-<random>/` and the pictures in `<pictures folder>.restoring-<random>/`, beside where they are going, so on the same filesystem. Each file is flushed, read back and compared with the manifest's SHA-256; the staged database is opened and passes SQLite's integrity check.
4. **Creates the pictures folder** (only if nothing has the name), puts `.restore-incomplete` in it, and places each picture: a hard link, or, where the filesystem makes none, a new file that is copied into.
5. **Names the database last**, with a hard link. There is no fallback for this one step.
6. Removes the marker and the staging folders. If one will not go, the restore is still reported as done and a line on stderr names it.

What can be relied on:

- **The database file at the path you gave means the restore is complete.** Until step 5 nothing has that name.
- **A failure the program sees** (disk full, permission, a damaged write, a name that was taken in the meantime) takes back what this attempt made: no database, no pictures folder, no staging folder. What existed before is not changed. Anything it cannot remove is named in the error message.
- **Nothing is replaced.** No step renames over a name; every final file is created by a hard link or exclusively. Of two restores to one place, one succeeds and the other is refused.

What cannot:

- **Two paths cannot be published in one step.** A process that is killed, or a machine that loses power, between steps 3 and 6 can leave: the staging folders (**the staged database is a plain, decrypted copy: delete it**), a pictures folder that still holds `.restore-incomplete`, and no database. Delete those by hand and restore again, to the same or to other names. Never use a pictures folder whose database is missing.
- **Different filesystems** for the database and the pictures are fine: each has its staging folder beside it, and the order is the same.
- **The database's folder needs hard links** (NTFS and ext4 have them; FAT, exFAT and some network shares do not). There the restore fails and leaves nothing: restore somewhere else and move the file by hand.
- **Power loss:** files are flushed; folder entries are flushed only where the platform can (not on Windows).
- **Space:** beside the destinations, room for the database once, and for the pictures once (twice where there are no hard links).
- The staged database gets the integrity and migration-history checks; **foreign keys are not checked** by a folder restore (the single-file `backup <file>` checks them when it is made).

Making a backup folder (`backup create <folder>`) works the same way: everything is written to `<folder>.writing-<random>/`, has to pass `verify` there, and is then placed under its names with the manifest **last**; only then is `.backup-incomplete` removed, and that is the last step of the backup. A failed attempt leaves the destination as it was (absent, or empty), unless something there cannot be removed: the error names it, and the marker stays. A destination inside the pictures folder, or one that holds anything, is refused. A killed process can leave the `.writing-` folder (plain copies when no key is set) and a destination with the marker (below).

## A folder that holds `.backup-incomplete`

**The marker decides.** `verify` rejects the folder (exit 1) and `restore` refuses it (exit 1, nothing created), even when every file and the manifest are there and every hash is right. A process stopped after the manifest was placed and before the marker was removed leaves exactly that; so does a marker that cannot be removed. When it cannot be told whether the marker is there (a permission or disk error), the folder is rejected too. Neither command removes the marker.

What to do:

1. **Do not delete the marker and trust the folder.** Keep the folder for now.
2. Find out why it is there: the error of the `create` that failed (disk full, a file held by another program, permission), a restart, a killed process.
3. Make the backup again into a new folder (`backup create <new folder>`), or download the run's folder from Drive again, and run `verify` on it. When that passes, delete the unfinished folder and any `<folder>.writing-*` beside it.
4. Only if there is no other backup and the data is gone: copy the unfinished folder, remove the marker **from the copy only**, run `verify` on the copy, `restore` it to scratch paths, start a throw-away server on them and look at the content before using any of it. A copy that does not pass `verify` is not to be used.

## The drill of 2026-12-29

Run after the restore and the folder backup were rebuilt around staging folders (TASK 48.1), on Windows 11 (NTFS), Node 22. What it was: a **scratch** database (an empty file, migrated, seeded with the catalogue, three picture files of random bytes), never the production database and no customer data. A key was made for the run and never printed. Every step is a separate process running the real command, and the output below is its own, with the long scratch folder shortened to `<scratch>`.

```
== 1. a scratch source
Applied migrations: 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 30, 40.
Schema version 40.
Loaded 4 suggested consultation types (all switched off).
Loaded the tier comparison and the FULL EXPERIENCE offer.
Loaded 4 projects and 22 images.
Loaded 4 services, 4 packages, 8 add-ons and 6 FAQ entries.
3 picture files written

== 2. backup create (encrypted, because BACKUP_ENCRYPTION_KEY is set)
Backup written to <scratch>\backup: 4 file(s), 1962132 bytes, encrypted.
Database SHA-256 ee40df8b28d9fd88e10afc17557f821f58ed71217df62f790380738e0ffc286a
    1937445  database.sqlite.enc
        823  manifest.json.enc
       4133  media/ab/drill-picture-1.png.enc
       8229  media/ab/drill-picture-2.png.enc
      12325  media/ab/drill-picture-3.png.enc

== 3. backup verify
Backup OK: 4 file(s) checked, database 1937408 bytes, encrypted (key id 7cf33111), schema version 40, made 2026-12-29T14:38:14.805Z.

== 4. backup restore into new places
Restored the database to <scratch>\restored\app.sqlite (1937408 bytes).
Restored 3 picture(s) to <scratch>\restored\media.
Nothing that existed was changed. To use it, stop the server and point DATABASE_PATH at the restored file (docs/operations/RESTORE_DRILL.md).

== 5. the restored copy against the source
103 tables, 235 rows in the source; 0 tables differ; restored integrity_check: ok; foreign key violations: 0; 25 migrations recorded
pictures: source 3, restored 3, byte-identical: true

== 6. a server started on the restored database says it is ready
GET /api/ready -> 200 {"data":{"status":"ready","checks":{"database":"ok","migrations":"current","email":"off"}}}
(the server this drill started, PID 24956, was stopped)

== 7. what must fail
Backup NOT OK: 3 file(s) checked, database 0 bytes, encrypted (key id 7cf33111), schema version 40, made 2026-12-29T14:38:14.805Z.
PROBLEM: database.sqlite: The encrypted backup is damaged or has been changed: it cannot be authenticated.
PROBLEM: database.sqlite: The encrypted backup is damaged or has been changed: it cannot be authenticated.
The backup did not pass its checks, so nothing was restored.
<scratch>\restored\app.sqlite already exists; a restore never overwrites. Choose a new file.
<scratch>\restored\media already exists and is not empty; choose a new folder.
<scratch>\empty-media already exists; choose a new folder.
Use: backup restore <backup folder> <new database file> [--media <new folder>]
That is the live database. A restore never writes to it: restore to a new file.
That is the live database. A restore never writes to it: restore to a new file.
<scratch>\backup is not empty; choose a new folder.
PROBLEM: manifest.json: This backup was encrypted with a different key.
The backup did not pass its checks, so nothing was restored.
no file or folder was written by any refused command
the source database after all of the above: unchanged (103 tables, 235 rows)
Backup OK: 4 file(s) checked, database 1937408 bytes, encrypted (key id 7cf33111), schema version 40, made 2026-12-29T14:38:14.805Z.

```

In part 7, in order: `verify` and `restore` of a copy with one byte changed, `restore` onto the database already restored, onto a used and onto an empty pictures folder, `--media` with no folder, onto the live database and its `-wal`, `create` into a used folder, and `restore` with another key. Each ended with exit 1. Before this change the empty pictures folder was accepted, and `--media` with no folder restored the database alone and reported success.

The same checks run in the test suite on every change: `server/test/backupRestore.test.ts` (verify of a plain and an encrypted backup, changes and missing files, restore, refusals, decrypt by hand, the `backup` commands with their exit codes), `server/test/backupFailureSafety.test.ts` (every step of a restore and of a backup made to fail by an injected error; names appearing in the middle; two attempts at once, in one process and in several; a process killed half way; a folder that is marked unfinished) and `server/test/migrationSnapshot.test.ts`. Booting a server on the restored copy is part of the drill only; the tests stop at opening the restored file.

**Repeated the same day after TASK 48.2** (the same script, the same results) with one more part, a complete copy of the backup with `.backup-incomplete` added:

```
== 8. a complete backup that still holds .backup-incomplete
Backup NOT OK: 4 file(s) checked, database 1937408 bytes, encrypted (key id d8204a06), schema version 40, made 2026-12-29T15:51:10.491Z.
PROBLEM: .backup-incomplete: this folder is marked as unfinished (a backup into it did not complete), so it is not accepted. Make a new backup; do not just delete this file (docs/operations/RESTORE_DRILL.md).
PROBLEM: .backup-incomplete: this folder is marked as unfinished (a backup into it did not complete), so it is not accepted. Make a new backup; do not just delete this file (docs/operations/RESTORE_DRILL.md).
The backup did not pass its checks, so nothing was restored.
nothing was made at either destination; the folder, marker included, is unchanged
```

### What this drill does not prove

- It did not use the real Google Drive: the download step is a person's job (open the run's folder in Drive and download it) and is not exercised here. **Do it once with a real backup** after the first encrypted backup has run in production, and write the date here.
- It did not use the production database or its size. Check the free space first (the System page's Database panel).
- It did not test Render's disk, Linux or ext4. The steps above are the procedure; nobody has run them there.
- A full disk, a filesystem without hard links, a second filesystem and a permission error were **simulated by injected errors** in the tests, not produced on a real disk. Power loss was not tested at all.

| Real drill | Date | By | Backup used | Result |
| --- | --- | --- | --- | --- |
| first, from Drive | | | | |
