# Launch checklist

Nothing here is done by the code; these are the owner's decisions and steps. The feature is on branch `feature/automation-center` and is **not merged or deployed**.

## Before merging

- [ ] Review the branch and decide on the merge order with the other unmerged branches (several feature branches since PROMPT 26 are not merged; migration numbers must be
      checked against whatever is merged first: this branch adds `0021_automation_center.sql`, `0022_automation_pending_slots.sql` and `0023_automation_evaluation_lock.sql`).
- [ ] Take a database backup before the first deploy that runs migrations 0021, 0022 and 0023. The migrations are forward only: an older build refuses to start on a database that has them, and going
      back means restoring that backup, which **loses everything written after it** (new requests, quotes, bookings, runs), not only the Automation Center's rows. Restore it once on a scratch path before relying on it.
- [ ] Read production's highest migration before merging or deploying: this branch refuses to start on a database that has a migration it does not contain (the deployment branch has `0030_gmail_messages.sql`). See [RELEASE_READINESS.md](RELEASE_READINESS.md), "Compatibility and rollback" and "Safe deployment sequence".
- [ ] The evaluation lock coordinates processes on **one machine** that share the database file (the server and `cli.ts maintenance`). If the platform ever runs several instances on different hosts, this is not enough (see TRIGGER_AND_EXECUTION_MODEL.md, "The evaluation lock"). After a crash with the lock held, evaluations are refused for up to ten minutes.
- [ ] Run the full checks on the merged result (`npm test`, `npx tsc -b`, `npx oxlint`, `npm run i18n`, `npm run build`, `npm run check:seo`), and the browser journey and audit
      on a scratch server (see TEST_RESULTS.md for the commands).

## Decisions for the owner

- [ ] **Scheduling expectations.** Scheduled automations run only when the daily maintenance runs or someone presses "Check what is due now". The daily maintenance runs a day
      after each server start, so frequent deploys or restarts delay it. Decide whether that is enough, or whether a real scheduler should be added later (not part of PROMPT 41;
      it would need its own verification).
- [ ] **The proposal type** (`stale_request_triage`) needs `AI_AUTOMATION_ENABLED=true` in production (the PROMPT 33 switch). Decide whether to switch it on; until then its real
      runs are skipped with a clear reason and its preview still works.
- [ ] **Visit measurement** must be on (and consented visits must arrive) for the analytics types to report anything; otherwise they say "unavailable", never zero.
- [ ] Decide which automations to create first. Suggested start: `overdue_tasks` and `quotes_awaiting_decision` daily, `maintenance_reminders` weekly; all read-only.
- [ ] The business time zone used for schedules is the booking settings' zone. Check it is right.

## After deploying

- [ ] Open `/admin/automation-center`, create one read-only automation, switch it on, press "Preview", then "Run now", and read the run page.
- [ ] Press "Check what is due now" once and check the "Last checked" line.
- [ ] Check the business analytics "Automations" section shows the run.
- [ ] Confirm an editor account cannot open the Automation Center.
- [ ] After a day, check that the daily maintenance evaluated the scheduled automations ("Last checked" changes without anyone pressing the button).
- [ ] The overview shows "Times waiting for the next check…" only while a due time is waiting because a run was still going; it should disappear after the next check (TASK 43). If it stays, look at the automation's runs for one that is stuck "running".

## Not done by this work

- No real deploy, no production database, no real e-mail, no Anthropic call, no external service.
- No new environment variable is needed.
