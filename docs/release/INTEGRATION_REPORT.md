# Controlled integration: `integration/release-1` (TASK 48)

**An integration, not a deployment.** Nothing was merged into `main` or the deployment branch, or deployed. No hosting setting, environment variable, DNS record or secret was
changed, no production database was connected to, and no real e-mail, Gmail or Anthropic call was made. Every database used was a throw-away one with synthetic data.
Written 2026-12-29, on Windows, Node 22.23.1.

**Updated 2026-12-29:** the branch has since been pushed and a draft pull request opened ([#1](https://github.com/Sziszko468/MyWebsite/pull/1), into `deployment/render-cloudflare`), and CI
is green on Linux at `d164451`. What changed after the first version is in section 7.4.

**Status: INTEGRATION COMPLETE WITH CONDITIONS** (section 10). **Do not merge the pull request yet.**

## 1. Starting point and source branches

| Line | SHA | Migrations |
| --- | --- | --- |
| Starting point: `feature/automation-center` | `1678fce` | 1–23 |
| `origin/deployment/render-cloudflare` (the production line) | `217c6d4` | 1–8, 30 |
| `origin/feature/gmail-readonly-scope` | `ddded4d` | 1–8, 30 |
| `origin/claude/dreamy-benz-b4676c` (e-mail fixes) | `3a664da` | none added |
| `origin/claude/mystifying-yonath-4d9f74` (e-mail fixes) | `013f5d7` | none added |
| `origin/feature/consultation-booking` (operational hardening) | `e50f122` | 1–11, 40 |

Before starting, every head matched what the integration plan recorded, every worktree was clean and no integration branch existed. The same heads were read again at the end: none
had moved, and all six are contained in the integration branch.

Not merged: `origin/main` (`254a202`, one commit that duplicates `38e2374`, already contained by patch) and local `main` (`77c0df4`, fully contained). Bringing `main` up is step S-8
of the plan, after a release.

## 2. Branch and final commit

- Branch: `integration/release-1`, on `origin`, in the worktree `../MyWebsite-release`.
- Draft pull request #1 into `deployment/render-cloudflare` (not into `main`: the branch conflicts with it, and CI does not run on a conflicted pull request). Merging it may deploy to
  production (B-4).
- Last commit that changes code or tests: `d164451` (section 7.4). Before the follow-up work it was `4b4e3d3`.

## 3. Merge order and commits

All merges are real merges (`--no-ff`), nothing was squashed, rebased or cherry-picked.

| Step | Merge commit | Brought in (13 commits) |
| --- | --- | --- |
| 1 | `7cc3f99` deployment line | `7488670` Gmail OAuth foundation, `84b1d23` Gmail status in the admin, `217c6d4` incoming mail import (migration 0030) |
| 2 | `f521966` Gmail scope | `ddded4d` only the read-only Gmail permission |
| 3 | `fe6d104` e-mail fixes | `8039c16`, `8d999ab`, `99faf39`, `3a664da` (the outbox runs one at a time; test fixes) |
| 4 | `ebf327a` e-mail fixes | `2609bee`, `013f5d7` (two SMTP time limits) |
| 5 | `c508fdc` hardening line | `29f4b31` operational hardening (migration 0040), `1b5fd63` and `e50f122` (documents) |

Commits made by the integration itself, after the merges:

| Commit | What |
| --- | --- |
| `0b27c70` | snapshots and restores never touch another attempt's file (C-3, C-4) |
| `bb3c5ed` | a longer time limit for the tests that walk every administration route |
| `7e9672c` | the secret of a private page is no longer written into `sessionStorage` (found by the browser journeys) |
| `32f5b91` | the booking journey no longer depends on the hour it is run at |
| `4b4e3d3` | the analytics journey no longer depends on the date, the automation journey no longer on a race |

## 4. Conflicts and how each was resolved

### 4.1 Text conflicts

| Step | File | Resolution |
| --- | --- | --- |
| 1 | `server/src/config.ts` | both: the redacted view shows the client portal and Gmail |
| 1 | `server/src/http/rateLimit.ts` | every limiter of both sides (adds `gmailCheck`, `gmailSync`) |
| 1 | `server/src/modules/system/maintenance.ts` | `ErasureResult` has `bookings`, `customers` and `gmailMessages`; the Gmail deletion stays **before** the deletion of requests, through which it finds the messages |
| 1 | `dashboard`, `process`, `quotation` tests | the computed migration list instead of a written one |
| 1 | `reliability` test, `security` test | all six erasure counts; one zero for every limiter |
| 5 | `server/src/app.ts` | the log redaction list holds the Gmail secrets and the backup key |
| 5 | `server/src/config.ts` | both; the newer `assistant` line of this branch (the other side's was the unchanged base) |
| 5 | `server/src/modules/admin/routes.ts` | the Gmail routes and the hardening line's `systemData(…, req)` |
| 5 | `src/admin/i18n/en.ts`, `hu.ts` | both blocks |
| 5 | `server/src/cli.ts` | rewritten by hand: see C-2 |
| 5 | `server/src/modules/backups/local.ts` (added by both) | the hardening line keeps the name; the single-file backup of TASK 46.1 moved **unchanged** to `backups/singleFile.ts` |

No migration file was edited. No conflict was resolved by taking one side as a whole file, except that split.

### 4.2 Conflicts git did not show

| ID | What | Resolution |
| --- | --- | --- |
| C-1 | the hardening line demands a written permission for every admin route | 119 routes added by hand from their handlers' `requirePermission` calls (the plan estimated 117; the Gmail line has 10 routes, not 8), then confirmed against the running server: 16/16 |
| C-2 | the hardening command line migrated before `backup` | `check`, then `backup verify/decrypt/restore` (no database), then `backup <file>` and `backup create <folder>` with no migration and no snapshot, then every other command through `migrateWithSnapshot` |
| C-3 | two starts chose one snapshot name; the loser failed and deleted the winner's snapshot | a name is taken by exclusive creation, the copy is written as `.partial`, checked and renamed onto it; an attempt removes only its own files; a copy made after another process had migrated is dropped. **Differs from the plan**, which proposed a hard link: a server start must not depend on hard-link support, which is not verified on Render |
| C-4 | restore renamed onto its target, replacing a file that appeared after the checks | flushed temporary file published with a hard link; without hard links it refuses and writes nothing. A folder backup writes with the exclusive flag |
| C-5 | a test stood a made-up file in for migration 0030 | rewritten with the real file: it now also proves the deployment database is upgraded and keeps its mail |
| C-6 | on production the snapshot is named `pre-v30-to-v40` although 9–23 run too | not changed (cosmetic); noted for the restore drill |
| C-7 | the Gmail tests had never run on this code | run; two expectations updated (the schema version, and the backup configuration now says `encrypted`) |
| new | `canonicalHost` test did not accept the hyphen of `client-portal` | the pattern allows it |
| new | `journeySelectors` had no baseline for journeys the hardening line had never seen | 28 baselines recorded as they are, **not converted** to `data-testid` hooks |
| new | **a private page's secret was written into `sessionStorage`** | section 6 |

## 5. Migration lineage

`0001`–`0008` · `0009`–`0023` · `0030` · `0040`: 25 files, no number twice, no number changed. Every file is the same git blob as on every source line that has it. No new migration was
needed (a future one must be 0041 or higher).

Rehearsed with **real server processes**: the deployment line's own code wrote a database (synthetic: 46 tables, 256 rows), and copies of it were used.

| Scenario | Result |
| --- | --- |
| Fresh database | 25 migrations applied |
| Deployment database (1–8, 30) started by the integrated server | snapshot written first, 16 migrations applied, `/api/ready` current, **no old row missing or changed**, integrity ok, no foreign-key violation, schema identical to a fresh database |
| Full chain | the same schema either way |
| Second start | no migration, no new snapshot |
| Two servers started at the same moment, 3 rounds | both up every round, 25 migrations, nothing lost, both snapshots whole and at `1–8,30`, no leftover file |
| Deployment code on the upgraded database | refuses to start ("migration 9 … does not know") |
| Snapshot restored, deployment code started on it | starts, ready, nothing lost |
| A migration that fails half way (0015 broken on purpose) | rolled back; 1–14 and 30 stay applied; snapshot kept and named in the error; the deployment code refuses this state; a corrected build continues; the snapshot also works under the deployment code |
| Feature database (1–23) with an active automation, a waiting slot and a held evaluation lock | applies 30 and 40; rows unchanged; `maintenance` respects the lock |
| Four processes released together onto a deployment database, in the test suite | all start; whole snapshot; passed five further runs |

Existing API: all **135 routes** of the deployment line exist on the integrated server with the same area, sign-in requirement and limiter; 52 `GET` endpoints answered with the same status
and no response field of the deployed API is absent.

## 6. Defect found by the browser journeys

Since the scroll fix of TASK 38.1 a page opened by its address was remembered under its path. A quotation (`/quote/…`), a request status (`/request/…`), a booking and a CMS preview link
keep their **secret** in that path, so it was written into `sessionStorage`. The deployed line stores no path, so releasing the Automation Center line as it was would have weakened the
quotation links that exist today. It was already present on `feature/automation-center`; only the booking journey checked for it. The key is now a short fingerprint of the path
(`7e9672c`), with a test for each of the four kinds of link that fails on the previous code.

## 7. Tests executed

The checks of 7.1 ran on `4b4e3d3`; the journeys of 7.2 on the application code as it was then. Later runs are in 7.4.

### 7.1 Checks

| Check | Result |
| --- | --- |
| `npm ci` (clean) | ok |
| `npx tsc -b` | ok |
| `npx oxlint` | exit 0 |
| `npm test` | 4835 of 4835 passed, 216 files, none skipped (on `4b4e3d3`) |
| `npm run i18n` (check and validate) | ok: 0 errors, no unknown word (HU 6111, EN 2727, NL 3559). As in CI, `hunspell-asm` has to be present; it was copied from the other checkout, not saved in `package.json` |
| production build with `VITE_SITE_URL=https://szilardkiss.com`, `npm run check:seo` | ok: 131 files, 100 indexable, 31 noindex (on `4b4e3d3`) |
| `npm run check:deploy` | every step passed (run after the hardening merge) |

By area (test files / tests, all passing): Automation Center 7 / 241 · evaluation lock and concurrency 2 / 43 · release readiness 3 / 60 · backup, restore, snapshot 5 / 69 ·
e-mail and Gmail 14 / 405 · booking 8 / 136 · quotes and shop 14 / 321 · projects, feedback, communication 31 / 609 · client portal 8 / 140 · AI 15 / 435 ·
administration sign-in and routes 8 / 215 · SEO, languages, CMS 11 / 196.

### 7.2 Browser journeys and audits

Real Chrome against the built site and the integrated server, a new database for each run, the `file` e-mail provider, a local stand-in instead of Anthropic.

| Journey or audit | Result |
| --- | --- |
| `journeys` 72/72 · `portal` 29 · `work` 24 · `feedback` 30 · `communication` 25 · `booking` 46 | passed |
| `quote` 20 · `quote-lifecycle` 33 · `quote-languages` 55/55 · `shop` 41/41 · `shop4` A to E 31/31 | passed |
| `cms` 22/22 · `cms22` 19/19 · `growth` 17/17 · `conversion` 13/13 · `analytics` 16/16 · `motion` 25/25 | passed |
| `automation-center` 24 and its audit (480 views, no finding) | passed |
| `ai` 47/47 · `discovery` 38 · `assistant` 30 · `ai-automation` 17/17 | passed |
| `security-probe` 95/95 | passed |
| `localization` 37/37 (two servers, one with the country header) | passed |
| `demos` 26/26 · `archive` 21/21 · `lab2` 37/37 · `playground` 26/26 (development server) | passed |
| accessibility, public site (192 views; both themes, three languages) | 0 axe violations; 11 structural remarks (for example one link text leading to two places) |
| language audit (32 pages in three languages) · keyboard audit | no finding · no problem |
| analytics audit (450 views) | no finding |
| administration audit (1368 views) | **108 findings, all there before the integration**: 109 on `1678fce`, in the same four groups (two axe rules on `/admin/ai`, sideways scroll and small targets on `/admin/media`) |
| structure audit | exit 1 before and after; the integration adds three platform variables (`GIT_COMMIT`, `RENDER_GIT_COMMIT`, `RENDER_SERVICE_NAME`) to "read but not in `.env.example`" |

### 7.3 What failed on the way, and why

| Failure | Cause | What was done |
| --- | --- | --- |
| two new snapshot tests 3 of 4, four restore tests | the defects C-3 and C-4 on the merged code | fixed (`0b27c70`) |
| `gmailOAuth` | the backup configuration now says `encrypted` | expectation updated |
| one route test timed out once in a full run | 5 s limit, 4.4 s alone | limit raised (`bb3c5ed`) |
| `i18n` 792 spelling errors | the spell checker was missing after `npm ci` | copied; 0 errors |
| `booking` 36 passed, 10 failed | a time slot that depends on the hour, **and** the secret in `sessionStorage` (section 6) | both fixed; 46/46 |
| `ai-automation`, one step | a race in the journey; same failure on `1678fce` | journey corrected (`4b4e3d3`); 17/17 |
| `analytics`, one step | synthetic data older than the default 30 days; same failure on `1678fce` | journey corrected (`4b4e3d3`); 16/16 |
| `work`, one step; analytics audit, 30 findings | the run was set up wrongly (notification language; one seed missing) | set up as documented; passed |
| `automation-center`, one step; `ai`, one step | failed once each; the pages and the server code behind them are unchanged by the integration | both passed on a second run. The cause was not established: **treat both steps as unsteady** |

### 7.4 After the first version: the Linux runs and the follow-up commits

| Commit | What |
| --- | --- |
| `1aec5bc` | four tests made to pass on Linux (test files only) |
| `77b675c` | merge of `1ddb295`: `react-router` 8.5.1, `vite` 8.3.7, `cross-spawn` 7.1.1 |
| `d164451` | merge of `662f41f`: accessibility and layout fixes on `/admin/ai` and `/admin/media` |

CI (the `check` job: Ubuntu, Node 22.18):

| Head | Result |
| --- | --- |
| `f76c1d9` | type check and lint passed, **4 tests failed**, language checks and build skipped |
| `1aec5bc` | type check, lint, tests and language checks passed; the build step was cancelled by the next push |
| `d164451` | **every step passed**: install, type check, lint, tests, language checks, build and page check |

The four failures did not show on Windows. The changes are in the tests, not in the product:

| Test | Cause | Change |
| --- | --- | --- |
| `aiLimits`, two tests | the next request was sent before the previous answer had been read; an unread answer still counts as being written, so the limit of two per session could refuse a third request before the limit under test did | the tests read each answer first |
| `process`, restart | a handled `SIGTERM` ends with exit code 0, not by signal; Windows cannot observe this | expects 0 |
| `reliability`, redacted configuration | the admin System page shows the media folder, as the deployed line does; on Windows its backslashes hid the path from the assertion | asserts that the database file is not shown; the page was left as it is |

Locally on `d164451` (Windows, Node 22.23.1): `npm ci`, `npm audit` (0 findings), `npx tsc -b`, `npx oxlint`, `npm test` (4835 of 4835, 216 files), `npm run i18n:check`,
`npm run i18n:validate`, the build with the site address and `npm run check:seo` (131 files, 100 indexable, 31 noindex) all passed.

**Not repeated on `d164451`:** the browser journeys and audits of 7.2. Two narrower browser checks were reported by the work that made the changes: the administration audit on the
branch of `662f41f` (on top of `f76c1d9`, without the dependency update) gave 1368 views and no finding, on a scratch database with no enquiry or quotation request, so those detail
screens were not visited; after the dependency update the public pages of the built site were walked through in English, at desktop size only.

## 8. Existing features verified

"Journey" means a script driving a real Chrome against the built site and the integrated server; "tests" means the automated suite.

| Feature | Verified by | Not covered |
| --- | --- | --- |
| Public pages and navigation | `journeys`, `motion` journey, accessibility, keyboard and language audits | a real phone; Safari and Firefox |
| Hungarian, English, Dutch | `i18n` check and validate, language audit, quote and customer journeys | the administration has only Hungarian and English |
| Dark and light theme | accessibility audit (both), theme switch in `journeys`, admin audit | |
| Contact and quote forms | `journeys`, the three quote journeys, `shop`, `shop4` | |
| E-mail | e-mail and Gmail tests; journeys read the `.eml` files the `file` provider writes | no real delivery, no real Gmail account, DNS not looked at |
| Administration sign-in and permissions | route policy test (every route), tests, `journeys` | |
| CMS and portfolio | `cms`, `cms22` | |
| Booking | `booking` journey, tests | |
| Customer portal, messages | `portal`, `communication`, `feedback` | |
| Project management | `work`, tests | |
| AI assistants and budget limits | `ai`, `discovery`, `assistant`, `ai-automation`, tests | a local stand-in only: no Anthropic call |
| Automation Center boundaries | its journey and audit, tests | |
| Backup, restore, snapshot | tests, the rehearsal of section 5 | Render's disk; Google Drive |
| Cloudflare | files unchanged, worker tests | the `wrangler` journey (needs a download) |
| Render | `check:deploy`, Node version, start command | the Render dashboard itself |

## 9. Known issues and residual risks

| Risk | Severity | Note |
| --- | --- | --- |
| `npm audit`: `cross-spawn` 7.0.6, `react-router` 8.5.0, `vite` 8.3.5 | **fixed** after the first version | `1ddb295`, 0 findings on `d164451`; the deployed line and `main` keep the old versions until a release |
| `AI_DISCOVERY_ENABLED` defaults to on | decide before the release | see section 10 |
| Two processes starting at once write two snapshots | low | both are whole; the retention rule prunes them |
| The snapshot name says `v30-to-v40` while 9 to 23 are applied too | cosmetic | C-6 |
| 28 journey selector baselines were recorded, not converted to `data-testid` | low | the guard only stops them growing |
| `/admin/ai`: two moderate axe rules; `/admin/media`: sideways scroll on phone widths and small inputs | **fixed** after the first version | `662f41f` (section 7.4) |
| Two journey steps failed once and passed on the second run (section 7.3) | low | cause not established |
| Another `analytics-journey` step asks for the last 90 days of the synthetic records | test only | may start failing in February 2027 |
| Browser journeys and audits have run on Windows only | unknown | on Linux CI runs the type check, lint, tests, language checks and build (section 7.4) |

**Not run:** `l10n-journey` (needs `wrangler`, which is a download); `shop4` scenarios F and G; the per-feature audit scripts other than those in 7.2; performance measurements.

## 10. Production readiness

**Ready for a release rehearsal, not for a release.** The code is integrated and its checks pass on Windows and, in CI, on Linux. Nothing here says the deployed site will upgrade
cleanly: that needs the owner's facts and the real data.

Compatibility with what is running today:

| Point | Assessment |
| --- | --- |
| Database | the upgrade is forward-only: after it the deployed code refuses the database. Going back means restoring the copy taken before the deploy |
| HTTP API | every route of the deployed line is still there with the same guard (section 5) |
| Build | `npm run build` now runs `i18n:check` first, so a missing translation stops a deploy. It does not need the separately installed spell checker |
| Node | `>=22.18`, as before; CI passed on 22.18, the local checks used 22.23.1 |
| Start | the same start command; a start with pending migrations now writes a snapshot first and needs disk space for it |
| Settings | no new variable is required. `AI_DISCOVERY_ENABLED` is **on** by default: set it to `false` in production for the first release unless the assistant is meant to be live |
| Cloudflare | `worker/` and `wrangler.jsonc` come from `feature/automation-center` unchanged; its builds were already failing before this task, still fail on `d164451`, and the cause is only in Cloudflare's log |

Blockers (the identifiers are the integration plan's). B-3 is cleared; the other four are open:

| ID | Blocker |
| --- | --- |
| B-1 | which migrations production has applied has not been read |
| B-2 | no verified backup of production and no restore rehearsed on its data |
| B-3 | **cleared**: the integrated code exists, and CI is green on Linux at `d164451` (section 7.4) |
| B-4 | what Render follows and runs (branch, auto-deploy, commands, disk path) is not verified |
| B-5 | whether Render's disk makes hard links is not known (probe D-4) |

## 11. Next steps

1. **S-0, facts from Render** (no code): followed branch, auto-deploy, build and start commands, disk mount, `DATABASE_PATH`, `MEDIA_DIR`, instance count, deployed commit, free disk space, database size.
2. **S-5, rehearsal on real data** (D-1 to D-3 of the plan): back up production with the code now running, verify the copy, take it off the host, start the integrated build on a copy and the deployed code on another.
3. **D-4**, the hard-link probe on the Render disk.
4. **S-6, Linux: done** (section 7.4). The pull request stays a draft until the steps above are through.
5. **S-7**, release in a quiet hour, following section 7 of the plan. The deployment branch moves only then.
6. Separately: the three dependencies `npm audit` reported are updated (`1ddb295`): **done**.

Before using `cp` in step D-5, note that it replaces an existing file without asking: use `cp -i`.
