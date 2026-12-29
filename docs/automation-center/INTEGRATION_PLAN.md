# Automation Center: integration and deployment plan (TASK 47)

**A plan, not an action.** Nothing described here has been done: no branch was created, nothing was merged, rebased, cherry-picked, pushed or deployed, no application code or
migration was changed, no hosting setting was touched and no production system was connected to. Written 2026-12-29 against `feature/automation-center` `e3756bf`; the hard-link check (D-4) was corrected the same day (TASK 47.1).

Evidence tags: **[E]** executed for this plan (read-only git commands, or throwaway databases and files outside the repository) · **[R]** read in the repository ·
**[P]** from an earlier report or a public source, not re-checked against the live system · **[A]** an assumption or a prediction.

> **Carried out in TASK 48 (2026-12-29).** The integration of section 6, steps S-1 to S-4, exists on the branch `integration/release-1`; what was done, tested and found is in
> [INTEGRATION_REPORT.md](../release/INTEGRATION_REPORT.md). This plan is kept as written before it. Where it differs from what was done: C-3 was fixed without a hard link; C-1 needed
> 119 policy lines; section 6 did not foresee the secret of private pages in `sessionStorage`, found by the browser journeys. Step S-6 was done the same day (branch pushed, draft pull
> request #1, CI green on Linux), so blocker B-3 is cleared. B-1, B-2, B-4, B-5 and steps S-5 and S-7 are open. Nothing was merged or deployed.

## 0. Verdict: READY WITH CONDITIONS

**The integration can start** once the owner has made the decisions of section 11. **The deployment must not start** until the blockers below are cleared.

| # | Deployment blocker | Cleared by |
| --- | --- | --- |
| B-1 | Which migrations production has applied has not been read. Earlier behaviour says 1–8 and **30** [P] | step S-0 |
| B-2 | No verified backup of production exists here, and no restore has been rehearsed on real data | section 7, D-1 to D-3 |
| B-3 | The integrated code does not exist yet, so nothing has tested it. CI has **never** been green (one run in the repository's life, failed) and this code has only run on Windows | section 6, S-4 and S-6 |
| B-4 | What Render follows and runs (branch, auto-deploy, start command, disk path) is not verified | step S-0 |
| B-5 | Whether Render's disk makes hard links (the new backup command needs them) is not known | section 7, D-4: the probe says `VERIFIED`, or a separately verified way to back up the released database exists |

The five things most likely to be got wrong:

1. **`main` is not production and has no Gmail migration.** `0030_gmail_messages.sql` is on `deployment/render-cloudflare`, not on `main`. Merging `main` alone changes almost nothing.
2. **The Automation Center cannot be released alone.** It depends on the features before it. Integrating it releases everything since the common base: migrations **9–23**, the client
   portal, project management, feedback, communication, the AI features, analytics, booking, marketing pages and the Lab work.
3. **Deploying this branch as it is would stop the service**: it refuses a database that has migration 30 [E].
4. **The older build cannot read an upgraded database.** Rollback means restoring the backup, and losing what was written after it.
5. **A naive merge of the hardening line reintroduces two data-safety defects** (section 4, C-2 and C-3).

## 1. Branch topology [E]

`git fetch` was run; all SHAs are as of 2026-12-29.

| Line | Tip | Migrations | Against `feature/automation-center` (only there / only on the feature branch) | Merge base |
| --- | --- | --- | --- | --- |
| `feature/automation-center` (local = `origin`) | `e3756bf` | 1–23 | | |
| `origin/deployment/render-cloudflare` (**production** [P]) | `217c6d4` | 1–8, **30** | 3 / 42 | `a75fa42` |
| `origin/feature/gmail-readonly-scope` | `ddded4d` | 1–8, 30 | 4 / 42 (the 3 above and one fix) | `a75fa42` |
| `origin/feature/consultation-booking` (operational hardening) | `e50f122` | 1–11, **40** | 3 / 30 | `46d4652` |
| `origin/claude/dreamy-benz-b4676c` and `origin/claude/mystifying-yonath-4d9f74` (e-mail fixes) | `3a664da`, `013f5d7` | none added | 6 commits together / 13 | `46ba3d8` |
| `origin/main` (the default branch) | `254a202` | 1–8 | 1 / 52 | `e9b9469` |
| `main` (local) | `77c0df4` | 1–8 | 0 / 40 (fully contained) | `77c0df4` |

```
e9b9469 ─┬─ 254a202                                                          origin/main (1 commit, a duplicate of 38e2374)
         └─ … 38e2374 … a75fa42 ─┬─ 3 Gmail commits ──────────────────────── deployment/render-cloudflare 217c6d4 ── ddded4d (scope fix)
                                 └─ 77c0df4 (main) … 46d4652 ─┬─ 29f4b31 … e50f122   hardening (0040)
                                                              └─ … 46ba3d8 ─┬─ 6 e-mail fixes (claude/*)
                                                                            └─ … ee2336a … e3756bf   feature/automation-center
```

The working tree was clean. Two further worktrees belong to the other lines (`MyWebsite-ops`, `MyWebsite-gmail`, `MyWebsite-render`) and were not touched.

## 2. Commit integration map

### 2.1 Only on the feature branch (40 commits on top of local `main`, no merge commits)

| Commits | What | Migrations |
| --- | --- | --- |
| `e071b82` … `4f6540f`, `ce5a2e9` | audit documents, shop tests, quotation checklist, media and profile pages, Lab, localization engine | 9 (`2e734a4`), 10 (`07769fd`) |
| `46d4652`, `d47ebe1` | consultation booking and its launch readiness | 11 |
| `f685cee`, `f8db684`, `8c377ad`, `12e26dd` | client portal, project management, feedback and approval, communication | 12–15 |
| `f0d10bf`, `419795d`, `c64cf75` | AI activation, AI project discovery, AI admin assistant | 16–18 |
| `7756d72`, `f8b1655`, `cd55249` | business intelligence | none |
| `4761c8e` | controlled AI automation | 19 |
| `bf83a7d` … `46ba3d8`, `93b385a`, `7d60581` | Lab 2.0, project demos, design system, command center and archive, motion | none |
| `88daf17`, `ee2336a` | analytics and growth, marketing and conversion | 20 |
| `80137a6`, `a80f9af`, `f4f7733`, `cdbb09a`, `9949b84`, `77489c1`, `c83e230`, `171dc3c`, `e3756bf` | **Automation Center, TASK 41 to 46.1** | 21 (`80137a6`), 22 (`cdbb09a`), 23 (`9949b84`) |

**Unrelated work:** yes. Only the last row is the Automation Center; everything above it has never been released.

### 2.2 Only on `main`

`origin/main` has one commit, `254a202`. It has the same patch id as `38e2374`, which is in the feature branch [E], so **nothing on `origin/main` is missing**. It still conflicts in 20
files in a merge, because both sides "added" those files and the feature branch changed them afterwards. Local `main` has nothing the feature branch lacks. (Local `main` is 12 commits
ahead of `origin/main` and 1 behind: it was never pushed.)

### 2.3 Cherry-picking is not safe

- The Automation Center's checks read tables created by migrations 11, 12, 13, 14, 15 and 19 (bookings, client projects, tasks, deliverables, conversations, AI actions) [R].
- Its code imports the AI automation and analytics modules, which `main` does not have [R].
- A simulated cherry-pick of `80137a6` alone onto `main` gives **17 conflicts**; 11 files it modifies do not exist there [E].

Do not cherry-pick TASK 41–46.1. The unit of integration is the branch.

## 3. Migration lineage (critical)

### 3.1 The files [E]

| Number | `main` | Deployment | Hardening | Feature branch |
| --- | --- | --- | --- | --- |
| 0001–0008 | yes | yes | yes | yes |
| 0009–0011 | | | yes | yes |
| 0012–0023 | | | | yes |
| 0030 `gmail_messages` | | yes | | |
| 0040 `operations_hardening` | | | yes | |

- **No number is used twice**, and every file that exists on several lines is **byte-identical** (same git blob). No historical file needs editing or renumbering.
- **Dependencies:** `0030` references only `inquiries` and `quote_requests` (both from `0001`), with `ON DELETE SET NULL`. `0040` is self-contained. No migration of one line needs a
  table or index of another. No two migrations create an object of the same name, except the deliberate rebuilds of `email_deliveries` and of `client_project_events` on the feature line.
- **Rebuilds:** 9, 11, 12, 13, 14 and 15 rebuild `email_deliveries` with `foreign-keys-off`, then check foreign keys. No rebuild touches a table `0030` refers to.
- **The runner** (`server/src/db/migrate.ts`) applies every pending file in number order, whatever is already applied; numbers need not be consecutive. It refuses a database that records
  a migration it does not have, and a file whose checksum changed. The deployment and hardening lines have `main`'s runner; the feature branch's adds one fix (two processes starting
  together no longer fail).
- **`current` means "highest applied", not "complete".** On production it says 30 before 9–23 have run. Read `pending`, or the list.

**Is a new migration needed? No.** If integration work ever needs one, number it **0041 or higher**: it must sort after 0040, or a fresh database and an upgraded one would apply it in a
different order.

### 3.2 Upgrade rehearsal [E]

The feature branch's runner with the union of all files (1–23, 30, 40) in a scratch folder. The "production-like" database was written by the **deployment line's own code** (synthetic
data: requests, a sent quotation, synced Gmail messages, projects, administrators). This is not a copy of production.

| Scenario | Result |
| --- | --- |
| Fresh database | 25 migrations; integrity ok, no foreign-key problem |
| Deployment database (1–8, 30; 45 tables, 249 rows) | applies 9–23 and 40; **no old row changed**; schema identical to the fresh one |
| `main` database (1–8) | applies 9–23, 30, 40; same result |
| Feature database (1–23) with an automation, a run "running", a waiting slot and a held evaluation lock | applies 30 and 40; those rows unchanged |
| Hardening database (1–11, 40) | applies 12–23 and 30; same result |
| 10 provider events tied to e-mail deliveries, through the six rebuilds | unchanged |
| Four processes released from a barrier onto a deployment database, 10 rounds, **runner alone** | no failed start, no duplicate, every database complete |
| The same **with the hardening line's pre-migration snapshot** | **23 of 40 starts failed**; in 3 of 10 rounds no snapshot file was left (finding C-3) |
| Deployed code on the upgraded database | refuses ("migration 9 … does not know"), database unchanged |
| Deployed code on the backup taken before the upgrade | starts, schema up to date |

### 3.3 Which code starts on which database [E]

| Database \ code | Deployment | Feature branch | Hardening | Integrated (1–23, 30, 40) |
| --- | --- | --- | --- | --- |
| 1–8 (`main`) | starts | starts | starts | starts |
| 1–8, 30 (production [P]) | starts | **refuses** | **refuses** | starts, upgrades |
| 1–23 | refuses | starts | refuses | starts, upgrades |
| 1–11, 40 | refuses | **refuses** | starts | starts, upgrades |
| Upgraded (all) | refuses | **refuses** | refuses | starts |

## 4. Conflict inventory

Found with `git merge-tree` (computed in memory; no branch, index or file changed) [E]. "Keep both" means both sides added something next to each other and both are needed.

### 4.1 Step 1: the deployment line into the feature branch (8 files)

| File | Conflict | Resolution and why |
| --- | --- | --- |
| `server/src/config.ts` | the redacted configuration view: `clientPortal` and `gmail` | keep both: each feature shows its state without values |
| `server/src/http/rateLimit.ts` | the limiter table | keep every limiter of the feature branch and add `gmailCheck`, `gmailSync`; a missing one fails at run time |
| `server/src/modules/system/maintenance.ts` | `ErasureResult` and the return of `eraseByEmail` | keep `bookings`, `customers` **and** `gmailMessages`. The Gmail deletion merged above the deletion of requests; **keep it there**: it finds messages through request ids, which `ON DELETE SET NULL` would clear |
| `server/test/dashboard.test.ts`, `quotation.test.ts` | hard-coded list `…, 8, 30` against the computed list | take the computed form; it includes 30 by itself |
| `server/test/process.test.ts` | the same, for the command line's output | take the computed form |
| `server/test/reliability.test.ts` | the expected erasure counts | one object with all six keys |
| `server/test/security.test.ts` | how "every limiter is empty" is asserted | take the deployment line's form (one zero per `LIMITS` entry); it is stricter than a minimum count |

Ten more files changed on both sides and merge by themselves (`app.ts`, `context.ts`, `main.ts`, `admin/routes.ts`, the admin dictionaries, endpoints and types, `.env.example`, the
backend README). No dictionary key, type name, configuration key, limiter or environment variable name is added twice [E].

### 4.2 Step 2: the e-mail fixes

No conflict, and no file in common [E]. Six commits: `8039c16`, `8d999ab`, `2609bee`, `013f5d7`, `99faf39`, `3a664da` (the outbox runs one at a time; two SMTP time limits; three test
fixes). Recommended: they fix duplicate sending and hanging connections.

### 4.3 Step 3: the hardening line (3 files with text conflicts, and design work)

| File | Conflict | Resolution and why |
| --- | --- | --- |
| `server/src/config.ts` | one import; the redacted view | keep both |
| `server/src/cli.ts` | both rewrote the `backup` command and the migration call | the order must be: `check`; `backup verify/decrypt/restore` (no database); then **`backup <file>` and `backup create <folder>` without any migration or snapshot**; then `migrateWithSnapshot` for every other command (C-2) |
| `server/src/modules/backups/local.ts` | **both added a file of this name** with different functions | keep the hardening line's `local.ts` (folder backups, restore). Move `backupDatabase`, `verifyBackup`, `BackupError`, `NODE_STEPS` to a new `modules/backups/singleFile.ts`, unchanged; update the two imports (`cli.ts`, `releaseReadiness.test.ts`) and the line references in `RELEASE_READINESS.md` |

Conflicts between the hardening line and the Gmail line appear in this step too, on top of the three: `app.ts`, `rateLimit.ts`, `admin/routes.ts`, `maintenance.ts`, the five tests and the
two admin dictionaries [E]. All are "keep both"; the exact set depends on step 1's resolutions.

### 4.4 Conflicts git will not show

| ID | What | Effect | What to do |
| --- | --- | --- | --- |
| C-1 | The hardening line's `adminRoutes.test.ts` requires a hand-written access level for every admin route. It lists 113; the feature branch registers 222, so **109 are missing**, plus 8 Gmail routes [E] | the test fails | classify all 117 by hand, from the code's `requirePermission` calls; do not generate them from behaviour without reading |
| C-2 | The hardening line's command line migrates **before** `backup` | "back up, then upgrade" would back up the upgraded database (TASK 46 finding 1 again) | the order in 4.3; `releaseReadiness.test.ts` covers `backup <file>`; add the same test for `backup create` |
| C-3 | `db/snapshot.ts` picks a name, then `VACUUM INTO`; on failure it removes that name. Two processes in the same second choose the same name: the loser fails **and deletes the winner's snapshot** [E] | failed starts, and an upgrade with no snapshot | write to a unique temporary name, verify, publish with a hard link (as the backup does), remove only what this run created; add a two-process test. On Render with a disk two instances do not overlap [P], but a shell command during a start would |
| C-4 | `restoreBackup` in the hardening line looks for the target, then `rename`s onto it | the same defect TASK 46.1 fixed: a file appearing in between is replaced | publish with a hard link; low risk (a person runs it), cheap to fix |
| C-5 | `releaseReadiness.test.ts`, "treats a database from another lineage", writes a **stand-in** 0030 | fails once the real 0030 is in the chain (checksum) | rewrite it with the real file, and use an unused number for "unknown" |
| C-6 | Snapshot names say `pre-v30-to-v40` on production although 9–23 run too | confusing only | note it in the restore drill, or name the snapshot after the pending list |
| C-7 | The Gmail tests run against the feature branch's `helpers.ts` and behaviour for the first time | unknown until run | run them after step 1 |

### 4.5 Other files the brief asks about

| Area | Finding |
| --- | --- |
| `db/database.ts` | identical on every line [E] |
| `db/migrate.ts` | only the feature branch changed it; no conflict |
| `main.ts` (start-up order) | merges by itself: configuration, Gmail warning, **snapshot then migrations** (hardening), app, seed, listen; the backup scheduler gets a catch-up run a minute after start (hardening) |
| `server/src/modules/automation/`, `lib/`, `auth/` | changed only on the feature branch |
| `package.json`, lock file | the feature and hardening lines carry the same new devDependencies (dictionaries); the hardening line adds `check:deploy`, `smoke:ready`; the deployment line changed neither. **The build now runs `i18n:check`**: run `npm run build` on the merged result before anything else sees it |
| Workflows | the deployment line has **none**. The hardening line's `ci.yml` also runs on the deployment branch and adds `smoke-ready.yml`; take it. `ciWorkflow.test.ts` keeps it in step with `check:deploy` |
| Letter case of imports (Linux builds) | 6481 relative imports checked, none wrong [E] |
| Cloudflare "Workers Builds" | **failing** on all seven recent commits checked (feature, deployment and hardening lines), `e3756bf` included; `254a202` succeeded [E, GitHub]. The cause is only in Cloudflare's log. Production is served by Render [P], so it is not a blocker, but find out why |

### 4.6 Environment variables and defaults

New names, all optional: from the feature branch `CLIENT_SESSION_HOURS`, `CLIENT_IDLE_MINUTES`, `CLIENT_LINK_MINUTES`, `CLIENT_INVITE_HOURS`, `PREVIEW_ORIGINS`, `COUNTRY_HEADER`,
`AI_CEILING_*`,
`AI_MAX_CONCURRENT_REQUESTS`, `AI_CONNECT_TIMEOUT_MS`, `ANALYTICS_COLLECTION`, `ANALYTICS_RETENTION_DAYS`, `ANALYTICS_DAILY_EVENT_LIMIT`, build-time
`VITE_PREVIEW_ORIGINS` (also read by the code but **missing from `.env.example`**: `AI_ADMIN_*`, `AI_AUTOMATION_*`,
`AI_DISCOVERY_ENABLED`); from the deployment line `GMAIL_*` (already set in production [P]); from the hardening line `BACKUP_ENCRYPTION_KEY`,
`MIGRATION_SNAPSHOT_DAYS`, `MIGRATION_SNAPSHOT_DIR`, `CANONICAL_REDIRECT`. No name collides [E].

**What is on by default after the upgrade** [R]: `AI_DISCOVERY_ENABLED` (**on**: if the assistant is active in production, visitors get the discovery panel), `SEED_ON_START` (adds the
suggested consultation types, all switched off), migration snapshots (hardening). **Off by default:** analytics collection, the AI admin assistant, AI automation; booking stays closed
until opened; no automation exists until someone creates one and switches it on. The new public pages (marketing, Lab, demos, design system, command center) are visible at once.

## 5. Automation Center integrity

| Behaviour | Lives in | Touched by another line? | Proven by (run again on the merged result) |
| --- | --- | --- | --- |
| Closed registry and allow-list; forbidden categories; read-only and proposal-only classes | `automation/registry.ts`, `lifecycle.ts` | no | `automationCenter.test.ts`, `automationSecurity.test.ts` |
| Admin permissions, approval bound to version and hash | `automation/routes.ts`, `auth/permissions.ts` | no; routes need policy lines (C-1) | `automationSecurity.test.ts` |
| Audit history and redaction | `automation/redact.ts`, `system/audit.ts`, `lib/logger.ts` | `app.ts` registers more secrets (Gmail, backup key) | `automationSecurity.test.ts`, `security.test.ts` |
| Scheduled evaluation, maintenance isolation | `engine.ts`, `system/maintenance.ts` | **yes**: the erasure conflict in the same file | `automationCenter.test.ts`, `releaseReadiness.test.ts` "the daily maintenance" |
| Pending slots, evaluation lock, stale and interrupted runs, retry and pause | `engine.ts`, `lock.ts`, `store.ts` | no | `automationCenter.test.ts`, `automationLock.test.ts`, `releaseReadiness.test.ts` |
| Command line `maintenance` sharing the lock | `cli.ts` | **yes** (step 3) | `automationLock.test.ts` "a real second process" |
| Atomic, no-overwrite backup | `backups/local.ts` | **yes** (step 3, name clash) | `releaseReadiness.test.ts` "publishing the backup" |

No check reads Gmail or backup records; the AI tools cannot read imported mail. `backup_not_configured` keeps reading the same switch.

## 6. Integration strategy

| | A. Merge `main` into the feature branch, then integrate | B. New branch from `main`, cherry-pick | **C. New branch from the feature head; merge the production line into it** |
| --- | --- | --- | --- |
| Advantages | few commands | a short history | real merges; every applied migration keeps its file and number; the result contains production's tip, so releasing is a fast-forward; the feature branch stays as it is |
| Risks | `main` is stale and lacks Gmail: the real problem stays; changes the feature branch itself | breaks dependencies (2.3); 40+ commits by hand; history diverges from every other branch | one branch with a large first release |
| Migrations | 30 still missing | easy to apply migrations without their code, or code without them | union of the files, proven in 3.2 |
| Commit dependencies | kept | **broken** | kept |
| Testing | full, then again after adding Gmail | full after every pick | full after each of three merges |
| Undo before release | reset a shared branch | delete the branch | delete the branch, or return to the previous merge |

**Recommendation: C.** Branch `integration/release-1` (the name the owner chose on 2026-11-17 [P]; it does not exist yet).

### Ordered steps (not executed)

**Stop conditions for every step:** a conflict not listed in section 4; any failing test, type, lint, i18n, build or SEO check that is not understood and fixed; an edit to a migration file
that exists; anything that would require touching `deployment/render-cloudflare` before step S-7.

- **S-0 Owner facts (no code).** On Render: followed branch, auto-deploy on or off, build and start commands, disk mount path, `DATABASE_PATH`, `MEDIA_DIR`, instance count, deployed commit.
  In the signed-in admin: the system page's schema values. Expected: 30 current, nothing pending. **Until then treat any push to the deployment branch as a release.**
- **S-1 Branch and Gmail.** `git switch -c integration/release-1 e3756bf`; `git merge --no-ff origin/deployment/render-cloudflare`; resolve 4.1; add `git merge origin/feature/gmail-readonly-scope`
  if chosen (it needs only a narrower permission; a token granted more still works [R]). Fix C-5. Full validation. Commit.
- **S-2 E-mail fixes.** `git merge origin/claude/dreamy-benz-b4676c`; `git merge origin/claude/mystifying-yonath-4d9f74`. Full validation.
- **S-3 Hardening line.** `git merge --no-ff origin/feature/consultation-booking`; resolve 4.3; fix C-1 to C-4. Full validation. If it cannot be made green, leave it out: release from S-2's
  head and integrate hardening later (migration 0040 applies then).
- **S-4 Validation on the final head.** `npm ci`, `npx tsc -b`, `npx oxlint`, `npm test`, `npm run i18n`, `npm run build`, `npm run check:seo` (with the production address:
  `VITE_SITE_URL`, `EXPECTED_SITE_ORIGIN`), the browser journeys and accessibility audits of the features being released, on a scratch server.
- **S-5 Rehearse on real data** (section 7, D-1 to D-3).
- **S-6 Linux.** With the owner's word, push `integration/release-1` and open a **draft** pull request (into `main` or the deployment branch): CI runs on `ubuntu-latest`, which also proves the
  hard-link publication on Linux. A push to this branch also starts a Cloudflare build.
- **S-7 Release** (section 7). Only then fast-forward the deployment branch to the integration head.
- **S-8 Afterwards, bring `main` up.** On the integration branch, after `git cherry HEAD origin/main` shows `-` for `254a202`: `git merge -s ours origin/main` (records the duplicate without
  changing a file; safe **only** because of that check), then a pull request into `main`.

## 7. Deployment and recovery

Facts about Render used here [P, `render.com/docs/disks`, read 2026-12-29]: a service with a disk has one instance and no zero-downtime deploy (the old one stops before the new one
starts); the disk is not available to build commands, pre-deploy commands or one-off jobs; disk snapshots are daily and kept seven days, and restoring one loses everything after it.
**So migrations can only run when the new service starts, and a start that fails is an outage.**

Commands below are for Render's shell (Linux); `/var/data` is the disk path the owner reported [P]. Replace dates and paths with the real ones.

| Step | What | Stop if |
| --- | --- | --- |
| **D-1 Backup with the code now running** | `npm run server:backup -- /var/data/backups/pre-release.sqlite` (the deployed command makes a consistent `VACUUM INTO` copy; it does not verify it; it would first apply pending migrations, of which the running code has none). Then copy `media/`, and take both **off** the disk (SCP, or `wormhole send`) | the command fails, or the copy cannot be taken off the host |
| **D-2 Verify the copy** | the command under this table | integrity is not `ok`, any foreign-key problem, or the versions are not exactly production's (expected `1,…,8,30`) |
| **D-3 Restore drill, on your computer** | copy the downloaded file to a scratch path; start the integrated build on it (`DATABASE_PATH`, another `PORT`); watch it apply the migrations; `/api/ready` current; compare record counts in the admin. Then start the **deployed** code on another copy of the same file: it must start. Delete the copies: they hold customer data | a migration fails, data is missing, or the drill needs a step not written here |
| **D-4 Hard links on the real disk** | run the probe below this table on the folder the backups will be written to | it does not print `VERIFIED`, or exits with anything but 0: see "If the probe does not say VERIFIED" |
| **D-5 A way back that needs no shell** | on the disk, **in the same folder as the live database**: `cp /var/data/backups/pre-release.sqlite /var/data/restore-ready.sqlite`. Note the deployed commit id | there is not room on the disk for the database three times over (backup, copy, snapshot) |
| **D-6 Deploy** | **repeat D-1, D-2 and D-5 immediately before** (a rollback loses everything after the copy used); quiet hour; announce a short outage; one instance; `MIGRATE_ON_START` not `false`; fast-forward the deployment branch; read the start-up log: snapshot written, `migrations applied`, listening | any `could not start` or migration error: go to section 10, do not retry blindly |
| **D-7 Health** | `/api/health`, `/api/ready` (database ok, migrations current), the admin system page (current 40, or 30 without the hardening line; pending 0) | anything else |
| **D-8 Smoke test** | sign in; an old request, quotation and project are there; Gmail status; send one test enquiry and see its e-mail arrive | missing data, or e-mail does not leave |
| **D-9 Automation Center** | an editor cannot open it; create one read-only automation, preview, run now, read the run; "Check what is due now"; next day "Last checked" moved by itself | a run fails or stays "running" |
| **D-10 Backup with the new code** | `npm run server:backup -- /var/data/backups/after-release.sqlite`, then D-2's check (versions now up to 40); download it | it fails: the release stands, but there is no new-code backup until fixed; do not substitute a copy or a rename (D-4) |
| **D-11 Keep** | keep the pre-release backup (off the host) and the deployed commit id at least until a daily maintenance and a daily backup have succeeded; delete `restore-ready.sqlite` then | |

The check of a copy (read-only; works in bash and PowerShell):

```
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true});console.log(db.prepare('PRAGMA integrity_check').get(),db.prepare('PRAGMA foreign_key_check').all().length,db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(r=>r.version).join(','))" /var/data/backups/pre-release.sqlite
```

### D-4: the hard-link probe

The backup command publishes with `link` and relies on a taken name being refused with `EEXIST`. The probe shows exactly that, on the folder it is given (put the backup folder in
place of `/var/data/backups`; it must exist, D-1 makes it). It works inside a new folder of its own, which it removes, and opens no existing file. Paste the whole block into the shell:

```bash
node - /var/data/backups <<'PROBE'
const fs = require('node:fs')
const path = require('node:path')

const folder = process.argv.at(-1)
const expect = (ok, problem) => {
  if (!ok) throw new Error(problem)
}
let work = null
let proven = null

try {
  expect(path.isAbsolute(folder), 'give the absolute path of the folder the backups will be written to')
  expect(fs.statSync(folder).isDirectory(), `${folder} is not a folder`)
  // A folder of its own, with a new name: nothing that is already there is opened, written or removed.
  work = fs.mkdtempSync(path.join(folder, '.hardlink-probe-'))
  const source = path.join(work, 'source')
  const link = path.join(work, 'link')
  const body = `hard link probe ${process.pid} ${Date.now()}`
  fs.writeFileSync(source, body, { flag: 'wx' })

  fs.linkSync(source, link)
  const one = fs.statSync(source, { bigint: true })
  const two = fs.statSync(link, { bigint: true })
  expect(one.ino !== 0n, 'the filesystem reports no inode number, so the two names cannot be compared')
  expect(one.dev === two.dev && one.ino === two.ino, 'the link is not the same file as the source')
  expect(one.nlink === 2n && two.nlink === 2n, `the link count is ${one.nlink} and ${two.nlink}, not 2`)

  // The guarantee the backup rests on: a name that is taken is refused, with this error and no other.
  let refusal = null
  try {
    fs.linkSync(source, link)
  } catch (error) {
    refusal = error
  }
  expect(refusal !== null, 'a second link onto a taken name succeeded')
  expect(refusal.code === 'EEXIST', `the second link failed with ${refusal.code}, not EEXIST`)

  const after = fs.statSync(source, { bigint: true })
  expect(after.dev === one.dev && after.ino === one.ino && after.nlink === 2n, 'the source changed')
  expect(fs.readFileSync(source, 'utf8') === body && fs.readFileSync(link, 'utf8') === body, 'the content changed')
  proven = `VERIFIED: hard links work in ${folder} (device ${one.dev})`
} catch (error) {
  process.exitCode = 1
  console.error(`NOT VERIFIED: ${error.message}`)
} finally {
  if (work !== null) {
    // Only the three things made above, by name; the folder is removed only if it is then empty.
    for (const step of [() => fs.rmSync(path.join(work, 'link'), { force: true }), () => fs.rmSync(path.join(work, 'source'), { force: true }), () => fs.rmdirSync(work)]) {
      try {
        step()
      } catch (error) {
        process.exitCode = 1
        console.error(`CLEAN-UP FAILED (${error.code}): look at ${work}`)
      }
    }
  }
}
if (proven !== null && !process.exitCode) console.log(proven)
PROBE
echo "exit status $?"
```

It passes only with the line `VERIFIED: hard links work in …` **and** `exit status 0`. Run `df /var/data/backups` as well and check that the folder is on the persistent disk, not on
the instance's own filesystem. A probe that was killed can leave a folder `.hardlink-probe-…` holding only its own two files; it can be deleted.

### If the probe does not say VERIFIED

- The new `backup <file>` **fails closed** in that folder: nothing is written at the target name and its temporary copy is removed. That is intended. **Do not replace it with a
  `rename`, `mv` or `cp` onto the target name:** none of these has been verified here to leave an existing file alone.
- Backups must be made on a filesystem where the probe says VERIFIED, and then downloaded. (A folder outside the persistent disk, for example under `/tmp`, does not survive a restart
  or a deploy: run the probe there too, download the copy at once and delete it.)
- Otherwise they need a **separately verified backup procedure**: one that has been run on this host, refuses an existing target, and whose output passes the check of a copy above.
  None is verified for the released code: D-1's command is there only until the deploy, and the Google Drive backup has not been run against Google in any check.
- **D-6 stays blocked** until one of these two exists. D-1 is not affected: the code now running uses no hard link.

## 8. Test matrix

"Exists" means a test or rehearsal ran for this plan or TASK 46.1 on **this branch** (Windows). Nothing has run on an integrated tree, because there is none.

| Scenario | Expected | Exists | Still to run after integration |
| --- | --- | --- | --- |
| Fresh database | all migrations apply | `releaseReadiness.test.ts` (1–23); rehearsal with 25 files | the same test on the merged chain |
| Existing `main` or production database | upgrade without data loss | rehearsal 3.2 (synthetic data, scratch script, not committed) | D-3 on real data; add a committed upgrade test from 1–8 + 30 |
| Database with 0021–0023 | correct combined lineage | rehearsal 3.2 | add to the upgrade test |
| Concurrent start | no duplicate migration | `releaseReadiness.test.ts`; rehearsal (runner: pass; with snapshot: **fail**, C-3) | a two-process test of the merged start-up with snapshot |
| Existing automation records | preserved | `automationCenter.test.ts`, `releaseReadiness.test.ts` | full suite |
| Pending scheduled slots | preserved | "slots that were put off" tests | full suite |
| Evaluation lock | correct ownership and recovery | `automationLock.test.ts`, SIGKILL test | full suite, on Linux too |
| Interrupted execution | no stale completion | `automationLock.test.ts` (TASK 44.1) | full suite |
| Backup with WAL | consistent snapshot | `releaseReadiness.test.ts` "the backup" | full suite; the same for `backup create` |
| Backup target exists | never overwritten | "publishing the backup" (four real processes) | full suite; the same for restore (C-4) |
| No hard links | fails safely | injected errors `EPERM`, `ENOTSUP`, `EXDEV` | D-4 on the real disk |
| Application rollback | documented recovery | refusal tests; rehearsal of restore with the deployed code | D-3 |
| Gmail after integration | unchanged behaviour | the deployment line's tests (not run here) | step S-1 |
| Admin route policy | every route classified | hardening line's test (would fail today) | step S-3 |

Last full run on this branch (TASK 46.1): 4327 of 4327 tests; journey 24/24; accessibility 480 views, 0 findings.

## 9. Production compatibility

| Statement | Status |
| --- | --- |
| Production runs `217c6d4` with migrations 1–8 and 30 | **assumption from evidence** of 2026-11-17 [P]: routes that exist only there answered, and `/api/ready` reported nothing pending; no commit id or table row was read |
| One instance, a persistent disk at `/var/data` | **owner-reported** [P], not verified |
| 9–23 (and 40) apply on top of 1–8 + 30 without changing existing rows | **rehearsed** on synthetic data [E]; not on production's data or size |
| Existing tables affected | `email_deliveries` is rebuilt six times (rows copied, its indexes recreated); `media`, `ai_requests` and `ai_tool_calls` gain columns; no other existing table is changed |
| Migration time on production data | **unknown**; the outage lasts as long as start-up takes |
| Disk space | needed for the database, the snapshot (1.5 times the size must be free) and the copies of D-5 |
| Rollback needs a restored backup | **yes**, confirmed [E] |

Evidence needed before D-6: the system page's schema values (or the version list of a downloaded copy), the deployed commit id, the free disk space, and the size of the database.

## 10. Rollback and recovery

**Before the deploy:** delete or reset the integration branch; nothing else is affected.

**After a failed or bad deploy.** Migrations run one file at a time, each in a transaction: if file N fails, files before N **stay applied**, and then neither the old code nor the new one
starts. So:

1. Do not retry with edits to migration files.
2. In Render, turn auto-deploy off, deploy the previous commit **and** set `DATABASE_PATH` to `/var/data/restore-ready.sqlite` (D-5). Keep it in the same folder, or set `MEDIA_DIR` explicitly: its default is
   `media` next to the database file. This needs no shell; it was not tried on Render [A].
3. If a shell is available instead: stop writes, move the broken database and its `-wal`, `-shm` aside (do not delete), copy the backup to the old path, deploy the previous commit.
4. **Everything written after the backup is lost** (requests, quotations, messages, runs). Say so before doing it; keep the broken file to read what is missing.
5. A Render disk snapshot is the last resort: it is a day old at worst and loses everything after it [P].

If the service starts but a feature misbehaves, prefer switching it off (the flags of 4.6; pause or disable automations) and fixing forward over restoring.

## 11. Decisions for the owner

| # | Decision | Recommendation |
| --- | --- | --- |
| O-1 | Release **everything** on the branch at once (migrations 9–23), or staged releases at earlier commits? The decision of 2026-11-17 ("current line only") was taken before most of this work existed | one release; staging repeats the whole procedure per stage and the later fixes live only at the head |
| O-2 | Include the hardening line (step S-3)? | yes: its snapshot and verified backups are most useful for exactly this upgrade, once C-1 to C-4 are done |
| O-3 | Include the Gmail scope fix and the six e-mail fixes? | yes |
| O-4 | `AI_DISCOVERY_ENABLED` at first release | `false` until it has been tried with the real model |
| O-5 | Privacy notice: does it cover imported Gmail messages and the new features? | check before release |
| O-6 | Why do the Cloudflare builds fail, and is that Worker needed? | read its log |

## 12. What was done for this plan, and what was not

Done [E]: `git fetch`; read-only git on the refs; `git merge-tree` dry runs; the rehearsals of 3.2 and the command-line drill on databases created outside the repository with synthetic
data (the deployment line's code unpacked into a scratch folder); a count of admin routes from the running code in memory; public GitHub data about checks and CI runs; one public Render
documentation page.

**TASK 47.1.** The first version of D-4 was wrong: its `! ln …` accepted any failure as proof of support, it used fixed file names that could overwrite and then delete existing files, and
its exit status was that of the final `rm`. The probe that replaces it was run on Windows NTFS with Node 22.23, for real and with forced failures. **It has not been run on Linux or on
Render**: no Linux environment was running.

Not done: no integration, merge, rebase, cherry-pick, push, deploy, branch or pull request; no change to application code, migrations or configuration; no production request, database,
log or dashboard; no e-mail, Gmail, Google or Anthropic call; the integrated tree was not built or tested.
