# Launch checklist

Nothing here is done by the code; these are the owner's decisions and steps. The feature is on branch `feature/automation-center` and, integrated with the other lines, on
`integration/release-1` (TASK 48: [INTEGRATION_REPORT.md](../release/INTEGRATION_REPORT.md); draft pull request #1). It is **not in `main` or the deployment branch, and not deployed**.
The reasons, the exact conflict resolutions, the commands and the recovery steps are in [INTEGRATION_PLAN.md](INTEGRATION_PLAN.md) (TASK 47; verdict: **ready with conditions** for
integration, **not** for deployment).

## Decide before integrating

- [ ] Release everything on the branch (migrations 9 to 23 and 40: the Automation Center cannot be released alone), or stage it. TASK 48 integrated everything.
- [x] Include the operational hardening line (migration 0040), the Gmail scope fix and the six e-mail fixes (included in TASK 48).
- [ ] `AI_DISCOVERY_ENABLED` is **on** unless set to `false`: decide for the first release.
- [ ] Check that the privacy notice covers what will go live.

## Read from production first

- [ ] Render: followed branch, auto-deploy, build and start commands, disk path, `DATABASE_PATH`, `MEDIA_DIR`, one instance, deployed commit. Until then treat any push to the deployment branch as a release.
- [ ] The admin system page: schema version and pending migrations (expected 30 and 0). If it is something else, stop: the plan's assumption is wrong.
- [ ] Free space on the disk and the size of the database.

## Integrate (plan, section 6)

- [x] `integration/release-1` from this branch; merge the deployment branch, then the e-mail fixes, then the hardening line. **Do not merge `main` in place of the deployment branch: it has no Gmail migration.**
- [x] After the hardening merge: `backup` must not migrate; both `local.ts` modules kept; the snapshot name race fixed; restore publishes without overwriting; every admin route has a policy line.
- [x] Full checks on the final head (`npm ci`, `npx tsc -b`, `npx oxlint`, `npm test`, `npm run i18n`, `npm run build`, `npm run check:seo`), journeys and accessibility audits on a scratch server.
- [x] CI green on Linux (draft pull request): green at `d164451`, 2026-12-29.

## Before deploying (plan, section 7)

- [ ] Backup with the code that is running; check the copy; take it and `media/` off the disk.
- [ ] Restore drill on your computer with that copy, on the integrated build and on the deployed code.
- [ ] Hard-link probe (plan, section 7, D-4) on the folder backups will be written to: it must print `VERIFIED` and exit 0. If not, the new `backup` command fails there on purpose; no
      copy or rename in its place, and no deploy without a verified way to back up the released database.
- [ ] A `restore-ready.sqlite` copy beside the live database, the deployed commit id written down.
- [ ] Repeat the backup, its check and the copy immediately before the deploy.

## Scheduling and operation

- [ ] **Scheduling expectations.** Scheduled automations run only when the daily maintenance runs or someone presses "Check what is due now". The daily maintenance runs a day
      after each server start, so frequent deploys or restarts delay it. Decide whether that is enough, or whether a real scheduler should be added later (not part of PROMPT 41;
      it would need its own verification).
- [ ] The evaluation lock coordinates processes on **one machine** that share the database file (the server and `cli.ts maintenance`). If the platform ever runs several instances on
      different hosts, this is not enough (see TRIGGER_AND_EXECUTION_MODEL.md, "The evaluation lock"). After a crash with the lock held, evaluations are refused for up to ten minutes.
- [ ] **The proposal type** (`stale_request_triage`) needs `AI_AUTOMATION_ENABLED=true` in production (the PROMPT 33 switch). Decide whether to switch it on; until then its real
      runs are skipped with a clear reason and its preview still works.
- [ ] **Visit measurement** must be on (and consented visits must arrive) for the analytics types to report anything; otherwise they say "unavailable", never zero.
- [ ] Decide which automations to create first. Suggested start: `overdue_tasks` and `quotes_awaiting_decision` daily, `maintenance_reminders` weekly; all read-only.
- [ ] The business time zone used for schedules is the booking settings' zone. Check it is right.

## After deploying

- [ ] `/api/health` and `/api/ready`; system page: current 40 (30 without the hardening line), pending 0.
- [ ] Old requests, quotations and projects are there; Gmail status; a test enquiry's e-mail arrives.
- [ ] Open `/admin/automation-center`, create one read-only automation, switch it on, press "Preview", then "Run now", and read the run page.
- [ ] Press "Check what is due now" once and check the "Last checked" line.
- [ ] Check the business analytics "Automations" section shows the run.
- [ ] Confirm an editor account cannot open the Automation Center.
- [ ] After a day, check that the daily maintenance evaluated the scheduled automations ("Last checked" changes without anyone pressing the button).
- [ ] The overview shows "Times waiting for the next check…" only while a due time is waiting because a run was still going; it should disappear after the next check (TASK 43). If it stays, look at the automation's runs for one that is stuck "running".
- [ ] Make a backup with the new code (`npm run server:backup -- <dated file>`), check it, download it.

## If it goes wrong

- [ ] The older build refuses an upgraded database. Going back means restoring the backup, which **loses everything written after it** (new requests, quotes, bookings, runs), not only
      the Automation Center's rows. Follow the plan, section 10.

## Not done by this work

- No merge into `main` or the deployment branch, no deploy or production access; no real e-mail, Gmail, Anthropic or Google call.
- The integrated code has not been tried with real data or on Render; the browser journeys have run on Windows only (CI covers the automated checks on Linux).
