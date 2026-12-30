# Test results

Branch `feature/automation-center`, base `ee2336a` (`feature/marketing-conversion`). Windows 11 laptop, Node with `node:sqlite`, system Chrome through Playwright. **Development
verification only**: throw-away databases, the `file` e-mail provider, no deployment, no real customer, no external service, no model call.

## Automated checks (commands actually run, on the final code)

| Command | Result |
| --- | --- |
| `npx vitest run` (the whole suite, alone) | **194 files, 4291 / 4291 passed** (after TASK 45; 4259 after TASK 44.1, 4253 after TASK 44, 4229 after TASK 43, 4213 after PROMPT 42, 4205 after PROMPT 41.1, 4201 after PROMPT 41; PROMPT 40 ended at 190 files, 4130 tests) |
| `npx vitest run server/test/automationCenter.test.ts` | 67 / 67 (39 + four of PROMPT 41.1 + eight of PROMPT 42 + sixteen of TASK 43, below) — the registry (closed list, effects per class, nothing that must never be automated, strict settings, canonical configuration hash, lifecycle moves), schedules (daily / weekly in the business time zone across summer time, latest slot, missed slots counted), what a run may keep (redaction), the API (administrators only, strict drafts, one run per idempotency key, preview without counting, stale-version refusal, pause / resume / switch off / cancel, append-only history, one run at a time and interrupted runs, no recursion, time limit, pause after three failures, lost role or disabled owner, approval bound to version and configuration, paging and filters, the analytics counts), the analytics before the first automation, scheduled evaluation (once per slot, nothing before switching on, at most two attempts, editor refused, audit line), the proposal type with PROMPT 33 switched on, migration 0021 on an existing and a fresh database |
| `npx vitest run server/test/automationLock.test.ts` | 30 / 30 (24 of TASK 44 and six of TASK 44.1, below) — the evaluation lock across processes: two independent contexts on one database file, two full servers on one file, a real second process (`cli.ts maintenance`), migration 0023 on an existing and a fresh database |
| `npx vitest run src/admin/automationCenter` | 31 / 31 — every server code (types, states, run results, reasons, event kinds, permissions, field errors) has its words in HU / EN / NL, the three dictionaries have the same keys and placeholders, no Hungarian or Dutch text left in English, schedule / duration / value words in the screen's language, safe links only inside the administration, no text written into the JSX, the navigation item and routes, the analytics section's words and permission |
| `npx vitest run src/admin/analytics` and `server/test/analytics.test.ts` | pass (the section list and permission map have the new `automation` section) |
| Mutation check (scratch script: 16 deliberate faults in `automation/lifecycle.ts`, `engine.ts`, `routes.ts`, `checks.ts`, `analytics/automation.ts` and the client's `automationCenter/model.ts`; each run of both test files above; files restored and checked with SHA-1) | **16 / 16 caught** — approval fingerprint, edit withdraws the approval, switching off clears it, a run re-checks it, recursion, permissions re-read, active owner, time limit, pause after repeated failures, no slot before switching on, two attempts per slot, only an active automation runs for real, a preview creates no proposal, analytics count real runs only, analytics say "unavailable" before the first automation, links only inside the administration |
| `npx tsc -b` | exit 0 |
| `npx oxlint` | exit 0, no finding |
| `npm run i18n` | OK — 0 errors, 0 warnings; Hunspell HU / EN / NL: 0 words not found |
| `npm run build` (no build variables) | exit 0 — 130 pages prerendered, as before (the Automation Center is in the administration, not on the public site) |
| `npm run check:seo` | OK — 131 files, 100 indexable, 31 noindex, as before; sitemap, hreflang reciprocity, canonicals, structured data and headers verified |

Existing tests that had to change, each because the administration legitimately has more now: the analytics sections' permission map (`server/test/analytics.test.ts`: the new
`automation` section, system permission only), the analytics journey's tab list (`tools/e2e/analytics-journey.cjs`: *Automations* after *AI usage and cost*; an editor must not see
it) and the analytics audit's default sections (`tools/audit/audit-analytics.cjs`). No assertion was weakened.

## Browser (the built administration served by the real backend, throw-away database)

| Command | Result |
| --- | --- |
| `tools/e2e/automation-center-journey.cjs` (scratch backend with `AI_AUTOMATION_ENABLED=true`, `RATE_LIMITS=false`, an administrator and an editor) | **24 / 24**, three times (the last two on the final build). Earlier runs stopped early, twice, on the script's own locators (`getByLabel('At')` matched five fields; an exact label missed the required marker), then 21 / 24 (three script errors: focus compared by text although the button holds a hidden loading label; a scheduled run expected although the time had passed before the automation was switched on, which the engine rightly does not run; the counts that followed from it). None of the earlier failures was a defect of the product |
| `tools/audit/audit-automation-center.cjs` (after the journey on the same server: overview, automations, runs, approvals, catalogue, the form, one automation per state, one run per kind, the analytics section; 1440, 1024, 768, 390, 320 × dark / light × hu / en / nl) | First run: **480 views, 112 findings**, all the same 21 px link (see below), fixed. **Final run on the rebuilt administration: 480 views, 1 finding**: one `net::ERR_NO_BUFFER_SPACE` console line on one view (nl, dark, 1024 × 768, overview), the machine running out of socket buffers during the long run; that combination on a fresh server after the journey: **16 views, 0 findings**. No axe violation, no sideways scrolling, no raw code or key, every state with its word, in any run |
| `tools/e2e/analytics-journey.cjs` (PROMPT 32, regression on the final build, synthetic data) | **16 / 16**; no error in the server log |

What the journey proves, step by step: the overview says how scheduled automations run (no claim of a separate scheduler); the catalogue lists 14 types and the 10 things never
automated; a draft is created from the form and an out-of-range setting is refused by the server with the field's own message; switching on records who it runs as; a preview is
marked as a preview, writes no audit line and no e-mail; "Run now" asks first and the run page explains the run; pausing removes "Run now" and the server refuses a run (409
`not_active`) while the preview stays; Escape in a confirmation is "no" and focus returns to the button; the proposal type waits for an approval of its exact version, the button
needs the explicit confirmation, and an approval with another fingerprint is refused; changing the settings makes version 2, withdraws the approval and says so; switching off
asks first and keeps the history; "Check what is due now" reports honestly ("checked: 1 … not due: 1") and no scheduled run is written for a time before switching on; the runs
and automations views filter through the address; the analytics section shows the real counts; Hungarian is kept when picked; a 390 px phone has no sideways scroll and the
dialog can be answered; an editor is refused by the screen and the server (403); nothing was e-mailed and nothing went to the console.

## PROMPT 41.1: an interrupted scheduled run is not run again

A run a crash cut short is closed as `failed` with the reason `interrupted` (there is no status of its own). `evaluateDue` counted such a run as a failed attempt, so the next evaluation ran its slot again (attempt 2) — against the documented rule. A slot with an interrupted run is now settled: it is not run again by any evaluation (the next slot is a new chance). One condition in the `done` query of `evaluateDue` (`server/src/modules/automation/engine.ts`); retry limits, intervals and the rest of the lifecycle are unchanged.

| Check | Result |
| --- | --- |
| Four tests in `server/test/automationCenter.test.ts` ("scheduled runs left behind by a crash"): the slot is not run again, however often it is evaluated (also by the daily maintenance) and the next slot runs as usual; an interrupted run is not the third failure that pauses an automation and the next genuine failure still is; a genuinely failed slot is still retried once and the retry can complete; an interrupted manual run belongs to no slot and does not stop a scheduled one | Before the change: **2 of the 4 failed** (the slot was run again: `ran: 1`), the other two (behaviour that must not change) passed. After: **43 / 43** |
| Mutation check (scratch script, three faults in that condition: interrupted no longer settles the slot; every failed run settles it; any failed run with a reason counts as interrupted; file restored and checked with SHA-1) | **3 / 3 caught** |
| `npx vitest run` (whole suite), `npx tsc -b`, `npx oxlint`, `npm run build`, `npm run check:seo` | 192 files, **4205 / 4205**; exit 0; exit 0; exit 0 (130 pages); OK (131 files, 100 indexable) |

**Found, not changed there (it is not about retrying interrupted runs; fixed in PROMPT 42, below):** when an automation's slot is due while a run of the same automation is still going (a manual run younger than ten minutes), `evaluateDue` stops with `409 already_running` for the whole evaluation: the automations after it in the list are not looked at in that evaluation and the evaluation time is not stored. The daily maintenance catches it and reports the evaluation as failed. Checked once with a throw-away test (deleted).

## PROMPT 42: an automation that already has a run going does not stop the evaluation

Before: when a due slot met an automation with a run still going (a manual run, a preview, under ten minutes old), `runAutomation` refused with `409 already_running` and nothing in `evaluateDue` caught it. The whole evaluation stopped: the automations after it in the list were not looked at, the evaluation time was not stored, and the daily maintenance reported the evaluation as failed and skipped the purge of old runs (they share one `try`).

Now `evaluateDue` looks first (`isRunning`) and **defers** that automation: nothing is written for it (no run row, so no failed attempt, no skipped run, no used-up slot), it is counted as `deferred`, and the loop goes on. If another run gets in between the look and the start, the database still refuses the second running run and the same handling applies (`isBusy` recognises `already_running` only; `already_evaluating`, the lock against a second evaluation, is a different reason and is unchanged). Missed times are counted only for a slot that is run, so a deferred slot does not count them twice. `Evaluation` has one new field, `deferred`; the Automation Center shows it in its own sentence (Hungarian, English, Dutch) only when it is above zero. No migration.

| Check | Result |
| --- | --- |
| Eight tests in `server/test/automationCenter.test.ts` ("a scheduled slot whose automation already has a run going"): the busy automation is left alone, the run that was going is untouched, the next automation runs in the same evaluation and the evaluation time is stored; the deferred slot runs as its first attempt after the run has finished; a preview that is going defers too; a slot that a skip (owner no longer usable) would have used up is not used up; a deferral does not use up an attempt and genuine failures are still retried at most twice; a run that gets in after the look defers and the missed times are counted once; a second evaluation is still refused while one is going; the daily maintenance reports `deferred`, not a failed evaluation | With the original defect in place (the third mutant below: neither the look nor the handling) **7 of the 8 fail** (the `409` escapes `evaluateDue`; the maintenance says `failed: true`); the lock test passes, as the guard it is. With the change: **51 / 51** |
| Mutation check (scratch script, six faults in `engine.ts`: no look before the start; no handling of a run that gets in after the look; neither, which is the original defect; missed times counted before the run; a busy automation counted as failed; no evaluation lock; file restored and checked with SHA-1) | **6 / 6 caught** |
| `npx vitest run` (whole suite), `npx tsc -b`, `npx oxlint`, `npm run i18n`, `npm run build`, `npm run check:seo` | 192 files, **4213 / 4213**; exit 0; exit 0; OK; exit 0 (130 pages); OK (131 files, 100 indexable) |
| Spelling (the project's Hunspell engine, scratch script) over the Automation Center's own dictionary, which `npm run i18n` does not read | The new `scheduling.deferred` sentence has no finding in Hungarian, English or Dutch. The 28 findings the script lists are older words in untouched texts ("automations", "Automatiseringen", the language names), not part of this change |
| `tools/e2e/automation-center-journey.cjs` | 24 / 24 steps passed (unchanged text for a check with nothing deferred) |
| `tools/audit/audit-automation-center.cjs` (1440, 1024, 768, 390, 320 × dark / light × hu / en / nl) | 480 views, **0 findings** (axe, overflow, contrast, tap targets, text size) |
| Scratch check in a real Chrome (not in the repository): "Check what is due now" while a due automation has a run going, in English and Hungarian, then after the run has finished | 12 / 12 points passed: with one automation holding a manual run and a second one due, the check showed "Scheduled automations checked: 2. Ran: 1, skipped: 0, failed: 0, not due: 0." plus the deferred sentence, with no error; the run that was going was untouched, nothing was written for the deferred slot, the other automation ran, no failed run and no failure count; the same sentence appeared in Hungarian; after the run finished the next check ran the deferred slot once, as its first attempt; no console error |

**Daily maintenance:** it now reports what `evaluateDue` reports, with `deferred`; `failed: true` means only that the evaluation itself could not run (a second evaluation was going, or an unexpected error), and the purge of old runs shares that `try`. A busy automation no longer causes either.

**Limits that remain (the one about a newer slot is removed by TASK 43, below):** a deferred slot is looked at again by the next evaluation only. With no scheduler of its own, the next one may be the next day's maintenance. (PROMPT 42 said that by then a newer slot has usually come and only the newest runs; since TASK 43 the deferred slot is kept and runs as well.) A run that stays `running` after a crash blocks its automation for up to ten minutes (then it is closed as interrupted, PROMPT 41.1).

## TASK 43: a slot that was put off is kept until it can run

Before (the limit PROMPT 42 documented): a slot deferred because its automation had a run going was written nowhere. If a newer slot had become the latest one before the next evaluation, the older one was counted as missed and never ran.

Now such a slot is **noted in the database** (migration `0022_automation_pending_slots.sql`, one new table, no existing table changes, starts empty). A note is never a run: nothing is written to `automation_runs`, so there is no failed attempt, no skipped run and no used-up slot. At the next evaluation in which the automation is free, per automation: first the oldest waiting slot that is older than the latest (one per evaluation, so a backlog is drained one slot at a time), as its first attempt with its own key `schedule:<slot>:1`, then the latest slot as before. At most three notes are kept per automation (the oldest; a newer slot never takes the place of an older one). A note goes away when a run of its slot exists, when the automation is no longer active or scheduled, when it was switched on after the slot, or when its configuration hash is not the one the slot was due under. The ordinary retry rules (two attempts, interrupted runs never re-run, three failures pause) are unchanged. The engine keeps the global evaluation lock, the one-running-run index and the idempotency keys. `Evaluation` has one new field, `resumed`; the overview has `waitingSlots`; the Automation Center shows a "waiting" line and a "run now, after being put off earlier" sentence (Hungarian, English, Dutch). How it works: TRIGGER_AND_EXECUTION_MODEL.md, "Slots that wait".

| Check | Result |
| --- | --- |
| Sixteen tests in `server/test/automationCenter.test.ts` (a slot is noted with the run that was going untouched, and costs nothing; it is **not lost when a newer slot has become due first (the exact limit of PROMPT 42)**, the waiting slot runs first and the latest after it, each as its first attempt; both are kept when the automation is busy again and the newer never replaces the older; at most three are kept and one is run per evaluation, the backlog drains one at a time and every slot runs once; slots that were never put off are still counted as missed; at most two attempts per slot and an older slot is not retried; a failure that pauses the automation stops further runs for it; an interrupted run is not retried and does not stop the waiting slot; a second evaluation in the middle is refused, the same key returns the same run, a note whose slot already has a run is dropped; other automations run in the same evaluation; a note is forgotten after pause and resume, or a changed configuration; the daily maintenance reports `deferred` and `resumed`; the overview says how many are waiting; **a restart of the server on the same database file keeps the note and runs the slot once**; two migration tests: an upgrade from the migrations before `0022` with data in place, and the constraints of a fresh database) | **67 / 67** with the change. With the engine of PROMPT 42 put back (no durable note) **13 of the 67 fail** |
| Mutation check (scratch script, fourteen faults in `engine.ts` plus the whole engine of PROMPT 42: nothing is noted; every note dropped at the next look; the notes of a busy automation dropped; a note whose slot has a run kept and run again; the waiting slot also taken as the latest; waiting uses up an attempt; a busy automation counted as failed; the newest waiting slot first; the latest run before the waiting one; every waiting slot run in one evaluation; more than three notes kept; waiting slots counted as missed; no stop after a pause; no lock against a second evaluation; file restored and checked with SHA-1) | **15 / 15 caught** |
| `npx tsc -b`, `npx oxlint`, `npm run i18n`, `npm run build`, `npm run check:seo` | exit 0; exit 0; OK (0 words not found in HU, EN, NL); exit 0; OK |
| `npx vitest run` (whole suite, alone) | 192 files, **4229 / 4229** |
| Spelling (the project's Hunspell engine, scratch script) over the Automation Center's own dictionary, which `npm run i18n` does not read | The two new sentences (`scheduling.waiting`, `scheduling.resumed`) have no finding in Hungarian, English or Dutch. The 28 findings the script lists are the same older words in untouched texts as in PROMPT 42 |
| `tools/e2e/automation-center-journey.cjs` | 24 / 24 steps passed (the text of a check with nothing waiting is unchanged) |
| `tools/audit/audit-automation-center.cjs` (1440, 1024, 768, 390, 320 × dark / light × hu / en / nl) | 480 views, **0 findings** (axe, overflow, contrast, tap targets, text size) |
| Scratch check in a real Chrome (not in the repository) | 15 / 15 points passed on the built administration and the real backend: with one automation holding a manual run and a second one due, the check showed the put-off sentence and ran the other automation; the overview showed "Times waiting for the next check…" (also after a reload: it comes from the database); one note was stored with the automation's configuration hash and nothing was written to its runs; with the noted time moved a day older (the real clock cannot be moved) and the run finished, the next check, in Hungarian, said "Korábbi halasztás után most lefutott: 1", ran the waiting time first and the latest after it, each once as its first attempt, left no note, and another check ran nothing again; no console error |

**Daily maintenance:** it returns what `evaluateDue` returns, now with `deferred` (slots waiting because an automation was busy) and `resumed` (slots run after waiting); `failed: true` still means only that the evaluation itself could not run. A busy automation causes neither.

**Limits that remain:**
- Waiting slots are looked at only when automations are evaluated (the daily maintenance or the button), so a slot that waited may run hours or a day late. There is still no scheduler.
- A waiting slot has no expiry of its own: it runs at the first evaluation in which the automation is free, unless one of the reasons above removed the note, even after a long stop of the server. A check works on the data as it is when it runs, so a slot that ran late and the latest slot run right after it report on the same data.
- More than three slots can only wait if the automation is busy at four evaluations in a row (a run older than ten minutes is closed as interrupted at the start of an evaluation, so this needs a new run each time). The newest is then not noted and is treated as before.
- A label change keeps the note; any change of parameters or schedule drops it (the slot belonged to the old configuration).
- A restart is tested with the server code and a database file, not with the real process manager or a deployed platform.
- Migration 0022 is forward only, like every migration here: an older build refuses to start on a database that has it. Not verified on a copy of a production database.

## TASK 44: one evaluation at a time across processes

Before: "one evaluation at a time" was a variable in the memory of one process. An evaluation can be started by the daily timer, by an administrator's "Run maintenance", by "Check what is due now", and by the operator's `node server/src/cli.ts maintenance`, which is a **second process** on the same database file. A slot was still never run twice (the idempotency key and the one-running-run index held), but two evaluations could count the same run, use the budget of 20 runs twice and handle the same waiting slots. By reading the code (not reproduced by a test) the same variable also made two application contexts in one process, on different databases, refuse each other.

Now the lock is a lease in the database (migration `0023_automation_evaluation_lock.sql`, one new table, no existing table changes, empty whenever nothing is evaluating): acquired in one statement that inserts the row or takes over an **expired** one, with a random token per acquisition; renewed (the ownership check) before every scheduled run, only for the holder's token and an unexpired lease; released by token in a `finally`; ten minutes long, on the application clock. An evaluation that has lost the lock starts nothing more, keeps what it ran (nothing is marked failed), does not write the last-checked time and returns `lockLost: true`. How it works and why ten minutes: TRIGGER_AND_EXECUTION_MODEL.md, "The evaluation lock".

| Check | Result |
| --- | --- |
| `npx vitest run server/test/automationLock.test.ts` (new file: 24 tests. **Lock itself, two independent contexts on one file:** taken by one context with a ten-minute lease on its own clock; a second context refused and the row unchanged; a new token per acquisition; released only by its own token; not takeable one millisecond before the lease ends, free at the boundary, and the take-over is logged; recovered from a holder that crashed; renewal only for the holder, never shortens, never gives an expired lock back to its old holder; the lease covers the longest evaluation and equals the interrupted-run threshold. **Migration 0023:** an upgrade with automations, runs and waiting slots in place, and the constraints of a fresh database. **Two full servers on one file:** refusal with `already_evaluating`, not `already_running`; released after success and after an unexpected exception; an evaluation that lost its lease stops, keeps its completed run, does not write the last-checked time and says so; it cannot release the lock of the one that took over; the lease is renewed before every run (two runs of six minutes keep the lock); a second evaluation in the middle of the first does not run the slot twice and the slot put off survives, durably, and runs once as its first attempt; the one-running-run index still holds; a busy automation still lets the others run; waiting slots survive a lost lock; the daily maintenance reports `failed: true` while another evaluation holds the lock and normally after; the lock is free after a server that held it is gone, only once the lease is over. **A real second process (`node server/src/cli.ts maintenance`, spawned from the test, real clock):** it is refused while this process evaluates (`failed: true`) and works afterwards; when its lease was over it takes over and runs the other automation's slot while this process stops: each slot once, this process's run still completed, `lockLost: true`) | **24 / 24** (the first run of the file had 1 failing test out of 23: the test, not the product, assumed an idempotency key to be unique across automations, while it is unique per automation; the assertion was corrected to compare the pair) |
| `npx vitest run server/test/automationCenter.test.ts` (unchanged file) | 67 / 67 with the change |
| Mutation check (scratch script, 23 faults in `lock.ts` and `engine.ts` plus the whole engine of TASK 43; each run of both test files; files restored and checked with SHA-1): an expired lock never taken over; an unexpired lock stolen; boundary off by one; a one-minute lease; the system clock instead of the application clock (taking, renewing); an expired lock renewed by its old holder; a renewal that shortens the lease; the same token every time; any token renews; the check at the end ignoring the token; any token releases; the engine deleting the lock whoever holds it; the lock never released; released only when nothing was thrown; no ownership check before a run; a check that does not extend the lease; the last-checked time written after a lost lock; a lost lock not reported; the reason `already_running`; no lock at all; a different idempotency key every time; a slot with a run going taken for open and the busy check removed | **24 / 24 caught** (the whole engine of TASK 43 fails 12 of the 91 tests; the mutant "no lock at all" fails 6; "the check at the end ignores the token" is caught only by the real second-process test) |
| `npx tsc -b`, `npx oxlint`, `npm run i18n`, `npm run build`, `npm run check:seo` | exit 0; exit 0; OK (0 errors, 0 warnings; 0 words not found in HU, EN, NL); exit 0 (130 pages prerendered); OK (131 files, 100 indexable, 31 noindex) |
| `npx vitest run` (whole suite, alone) | 193 files, **4253 / 4253** (192 files and 4229 tests before: the new file and its 24 tests) |
| Spelling (the project's Hunspell engine, scratch script) over the Automation Center's own dictionary | The new sentence (`scheduling.lockLost`) has no finding in Hungarian, English or Dutch. The script lists 28 findings, the same older words in untouched texts as before (for example "klantgoedkeuringen") |
| `tools/e2e/automation-center-journey.cjs` | 24 / 24 steps passed, in the full run and again on the server of the browser re-run (the text of a check that did not lose its lock is unchanged) |
| `tools/audit/audit-automation-center.cjs` (1440, 1024, 768, 390, 320 × dark / light × hu / en / nl) | 480 views, **0 findings** (axe, overflow, contrast, tap targets, text size) |
| Scratch check in a real Chrome (not in the repository) | 12 / 12 points passed on the built administration and the real backend, with the lock row written into the database file as another process would: with an unexpired lock held, "Check what is due now" is refused with the existing message in English and in Hungarian, the other evaluation's lock is untouched and nothing ran; with that lock's lease over, the same button runs the check and reports its result, the evaluation releases its own lock (no row left) and does not say it lost it; the sentence for a check that lost its lock is shown in English, Hungarian and Dutch (**with a stubbed answer**, it cannot be provoked through the page); no console error. The first run of this script stopped at its fourth part on the script's own language handling (an init script reset the language on every load), not on the product; the corrected script was run again on a fresh server |

**Daily maintenance:** it returns what `evaluateDue` returns, now also with `lockLost`. While another process holds an unexpired lock it reports `{ evaluation: null, purgedRuns: 0, failed: true }` exactly as it did for the process-local lock; the rest of the maintenance is done.

**Limits that remain:**
- **One machine.** SQLite coordinates processes on one host that share the file. Several instances on different hosts are not covered and not claimed.
- **Not a fence at the write:** the ownership check is just before a run starts and extends the lease by ten minutes, so the lease cannot end in the statements that follow; a process frozen for more than ten minutes at exactly that moment could start one more run of a slot another evaluation also looks at, and the idempotency key and the one-running-run index would still stop a second run of that slot.
- After a crash with the lock held, evaluations (the daily maintenance included) are refused for up to ten minutes.
- The lock covers the evaluation only: "Run now", "Preview" and the purge of old runs are outside it.
- A forward step of the system clock larger than the remaining lease during an evaluation ends a healthy lease early; the evaluation stops (safe) and the next one carries on.
- The lost-lock sentence cannot be provoked through the page; it was checked in the browser with a stubbed answer. The refusal and the take-over of an expired lock were checked against the real backend.
- Real processes were tested on one Windows machine with the command line tool; not on the deployed platform. Migration 0023 is forward only, like every migration here, and not verified on a copy of a production database.

## TASK 44.1: a stalled process cannot account for a run another process closed as interrupted

The defect (found in a read-only review of the TASK 44 commit; the new tests fail both on that commit's engine and on the new engine with only the conditional removed, see the mutation check below): a scheduled run starts and is `running`; its process is suspended for longer than ten minutes; another process takes the expired evaluation lock and `recoverInterrupted()` closes the run as `failed` / `interrupted`; the first process resumes and finishes its check. Its conditional update of the run (`WHERE status = 'running'`) changed no row, but `runAutomation()` went on to update the automation's statistics and write the audit line from its own local result. That left contradictory state: the run `failed / interrupted`, the automation with a successful run and its failure count reset (or raised, and the automation paused, after a stale failure), and an audit line saying the run completed.

Now the run update's affected-row count decides: only when exactly one row changed does the same transaction update the automation (last run, last success, failure count) and write the audit line, and only then can the pause rule run. When no row changed the process records nothing but a warning and returns the run as it is stored. The evaluation counts such a run in a new field, `interrupted` (not ran, skipped or failed; it counts towards the 20), and the audit line of an administrator's evaluation adds `interrupted` when it is more than zero. An interrupted run was already never a failed attempt, never counted towards the three failures, and settles its slot (so it is not retried); those rules are unchanged. The Automation Center shows a sentence for the count in Hungarian, English and Dutch.

| Check | Result |
| --- | --- |
| `npx vitest run server/test/automationLock.test.ts` (six new tests, with two independent contexts on one database file; the stall is simulated by moving the clocks inside the check, no sleeps. **A run that another process closed as interrupted:** the run starts normally, the other context takes the expired lock, calls `recoverInterrupted()` (1 run), the first process finishes its check; the run stays `failed / interrupted` with no result and the recovery's time, the automation keeps its two earlier failures, its last run and last success (no reset), no `automation.run` audit line exists, no pause event, a warning is logged, the evaluation reports `interrupted: 1` and not `ran` or `failed`, and the next evaluation does not retry the slot; the same with a check that throws (a stale failure does not raise the count to three and does not pause, and the run stays `interrupted`, not `internal_error`); the pause rule is not run on a stale failure even when the count is already three; a stale manual run and a stale preview return the stored state and the same request again returns the same run. **Unchanged behaviour:** an ordinary successful run resets the count, sets the last success and writes the `completed` audit line; a genuine failure raises the count, pauses at the third, writes the `failed` audit line and the `auto_paused` event) | **30 / 30** (24 of TASK 44 and the six new ones). The new tests fail without the fix: see the mutation check |
| `npx vitest run server/test/automationCenter.test.ts` (unchanged file) | 67 / 67 with the change |
| Mutation check (scratch script, eight faults in `engine.ts` plus the whole engine of TASK 44; each run of both test files; file restored and checked with SHA-1): completion not conditional on the transition; the stale process writing its audit line and statistics (only the pause guarded); the pause rule on the stale local result; the run update no longer requiring `running`; the returned run being the stale local state; the evaluation counting an interrupted run as failed; the recovery counting an interrupted run as a failure; an interrupted run no longer settling its slot | **9 / 9 caught.** The three faults that remove or weaken only the conditional completion fail 4, 4 and 1 of the 97 tests; the whole engine of TASK 44 fails 6 (part of them only because it has no `interrupted` field, so the isolating faults are the proof that the behaviour is caught); an interrupted run counted as a failure by the recovery fails 14 |
| `npx tsc -b`, `npx oxlint`, `npm run i18n`, `npm run build`, `npm run check:seo` | exit 0; exit 0; OK (0 errors, 0 warnings; 0 words not found in HU, EN, NL); exit 0 (130 pages prerendered); OK (131 files, 100 indexable, 31 noindex) |
| `npx vitest run` (whole suite, alone) | 193 files, **4259 / 4259** (4253 before: the six new tests). **The first full run had one failure outside the Automation Center**: `server/test/email.test.ts`, "says what the administrator wrote about timing…" did not find the Hungarian confirmation among the delivered mails (the e-mail outbox's timing under load, an instability the project has seen before). That test file and the e-mail module are untouched by this change; the file passed 3 / 3 when run alone, and the whole suite run again passed 193 / 193 files, 4259 / 4259 tests |
| Spelling (the project's Hunspell engine, scratch script) over the Automation Center's own dictionary | The new sentence (`scheduling.interrupted`) has no finding in Hungarian, English or Dutch. The script lists 28 findings, the same older words in untouched texts as before |
| `tools/e2e/automation-center-journey.cjs` | 24 / 24 steps passed. The audit was not run again: its views do not change (the new sentence appears only after an evaluation that has an interrupted run) |

**Limits that remain:**
- The check of a stalled process may already have done what it does. A read-only check writes nothing, but a run of the proposal type may have created proposals; its run record does not show them (they are real and wait for a person's approval, as all proposals do).
- The protection is the run's own conditional update: it holds for every process that uses the database file, but it is a recording rule, not a way to stop a stalled check from running; nothing can stop a process that is suspended.
- No test reaches the budget of 20 runs with interrupted runs in it; the sum that includes them is covered by reading the code only.
- Tested with two application contexts on one file and a test clock, not with a real suspended operating-system process.

## TASK 45: security and permissions audit

A security-focused review of every route, service, the registry, the approval, the run pipeline, the lock, the audit log, the redaction and the screens. Each suspected weakness was
first reproduced with a throw-away probe test; only reproduced ones were fixed. Seven were real (none critical or high); the rest of what was checked behaved correctly and was left
alone (the verified protections are listed in `SECURITY.md`).

| # | Severity | Where | What was wrong | Fix |
| --- | --- | --- | --- | --- |
| 1 | Medium | `admin/dashboard.ts`, `system/activity.ts` | The dashboard's recent-activity feed (readable with `requests:read`) listed every audit line, including `automation.*` lines (references of automations, versions, states) that an editor cannot open in the Automation Center | The feed leaves the Automation Center's lines out for a role without `system:read` |
| 2 | Low–Medium | `automation/engine.ts`, `checks.ts` | The proposal type read the actor's rights once at the start of a run; if the role or account was changed while it was creating proposals, it went on creating them | The check asks again before each proposal and stops (`permission_lost` / `permissionLost: true`) |
| 3 | Low | `automation/lifecycle.ts` | Renaming an approved automation (label only) changed its version but dropped the approval's version: every run was skipped with `approval_not_valid` | A valid approval moves to the new version when the fingerprint is unchanged (the label is not part of it) |
| 4 | Low | `automation/engine.ts` | `evaluateDue` checked no right when called with a person (only the route did) | `requireManager` at the start when a person asks |
| 5 | Low | `automation/lifecycle.ts`, `registry.ts`, `routes.ts` | Input strictness: a `type` that is not a string (`['overdue_tasks']`) was accepted by string coercion; inherited names (`constructor`, `toString`) counted as parameters; `__proto__` passed the unknown-key check | The type must be a string; parameters are checked with `Object.hasOwn`; keys are read with `Object.fromEntries` |
| 6 | Low | `automation/routes.ts` | `from` / `to` filters such as `2026-02-31` passed the shape check and ended in a `500` | A real calendar day is required (`422`) |
| 7 | Low | `automation/routes.ts` (run route) | A run request by a role without the right answered `404` for an unknown reference and `403` for a known one (existence oracle); the other routes already answered `403` for both | The right is checked before the automation is looked up |

Found while testing and also fixed: a run of a type that the registry no longer has showed what it found to every `system:read` holder (now hidden, as a run of a type the role may not
read).

| Check | Result |
| --- | --- |
| `npx vitest run server/test/automationSecurity.test.ts` (new, 32 tests, injected clocks, no sleeps) | 32 / 32. Covers: every registered route (visitor `401`, editor `403`, nothing changed), CSRF / origin / content type / size / URL length, a demoted or switched-off administrator with the same cookie, direct service calls without a right, invalid and forbidden types, unknown and inherited keys, bounds, paging and filters, identifier shapes, approval binding, invalidation and the label-only carry rule, approve-versus-edit races (a competing edit committed between the review and the approval), disable / re-enable, permission loss while a run is going, preview and simulation isolation for every type (every table compared), audit and history protection (no route changes them; no source file updates or deletes), redaction (a check that returns names, addresses, free text or a secret; an exception message with a secret), the data-permission separation, a retired type, and the dashboard feed |
| `npx vitest run server/test/automationCenter.test.ts`, `automationLock.test.ts` (unchanged files) | 67 / 67 and 30 / 30 |
| Mutation check (scratch script: 23 deliberate faults in `engine.ts`, `checks.ts`, `lifecycle.ts`, `registry.ts`, `routes.ts`, `views.ts`, `dashboard.ts` and `activity.ts`, plus the whole of those eight files as they were before TASK 45; each run of the three test files above; files restored and compared byte for byte) | In the first run 20 of 21 killed; **one survived** (a run keeping what the check returned instead of what redaction allows), which showed that no test went through the engine with a leaking check. A test was added (redaction through the engine) and that mutant, with the three faults added for the later tests (retired type shown, data permission not required to manage a type, run detail shown to a role without the data permission), was killed in a second run: **4 of 4**. The other 20 were not run again against the added tests (the sources were identical; the tests only grew) |
| `npx tsc -b` | exit 0 |
| `npx oxlint` | exit 0, no finding (the first run warned about two imprecise number literals in the new test; removed, and the file's 32 tests re-run) |
| `npm run i18n` | OK — 0 errors, 0 warnings; Hunspell HU / EN / NL: 0 words not found. No screen text was changed in TASK 45 |
| Spelling of the Automation Center's own dictionary (scratch script) | 28 findings, exit 1 — the same 28 that were there before (Dutch compounds and Hungarian forms the dictionaries do not know); none new |
| `npm run build` (API build for the scratch server, then the plain build) | exit 0; 130 pages prerendered |
| `npm run check:seo` | OK — 131 files, 100 indexable, 31 noindex |
| `npx vitest run` (whole suite, alone) | 194 files, **4291 / 4291** (4259 before: the 32 new tests); no flaky failure this time |
| `tools/e2e/automation-center-journey.cjs` (scratch backend) | 24 / 24; no error in the server log |
| `tools/audit/audit-automation-center.cjs` (480 views: 16 pages, 3 widths, light and dark, 3 languages, with axe) | 0 findings |
| Real-browser check (scratch script, Chrome, HU / EN / NL): an editor opens the Automation Center and every sub-page (including a hand-typed address of an existing automation, `/new`, `/edit` and a run) | The screen says that the role may not do this, in all three languages, shows nothing of the automations and offers no control but "Try again". 9 requests built by hand from the editor's own page (cookie and CSRF token included: read, list, create, edit, activate, approve, run, evaluate, unknown reference) were all `403`; a change without the CSRF token `403`; the dashboard feed had no `automation.*` line; the database was unchanged (row counts before and after). For an administrator a cancelled automation offers no action in the three languages, a live one has its controls |

What these checks do **not** show is under "Remaining limitations" in `SECURITY.md` (self-approval is allowed; rights are read at the start of a run and before each proposal, not
continuously; a narrow cross-process window between reading an automation and inserting its run; unauthorized attempts are not written to the audit log; `audit_log` has no database
trigger).

## TASK 46: release readiness and operational safety audit

The audit, findings, compatibility matrix and procedures are in `RELEASE_READINESS.md`. Four defects were fixed (the CLI backup applied migrations first; a partial backup file could be
left at the target name and nothing checked the copy; two simultaneous starts reported a misleading migration error; the maintenance mixed up a refused and a failed evaluation and tied
the purge to it). The two lock assertions in `automationLock.test.ts` now include the new `reason` field.

| Check | Result |
| --- | --- |
| `npx vitest run server/test/releaseReadiness.test.ts` (new, 26 tests: the migration chain on fresh, upgraded, failing, raced, newer and other-lineage databases; two real `main.ts` start-ups; backup and restore into a new application while a server has the file open, WAL and uncommitted data, partial files, the real command line tool; a real process killed with `SIGKILL`; waiting slots through a restart; the maintenance's outcomes; no scheduler in the module) | **26 / 26**. The first runs of the new file had two failing tests: one was the test's own mistake (a sign-in that had expired under the moved clock), the other showed a real gap (a failed copy left its `-wal` and `-shm` behind), fixed in `local.ts` |
| Mutation check (scratch script: 19 deliberate faults in `migrate.ts`, `local.ts`, `cli.ts`, `maintenance.ts`, `engine.ts` and `lock.ts`, plus the three changed files as they were before; each run of `releaseReadiness`, `automationLock` and `database` tests; sources restored and compared byte for byte) | **20 / 20 caught.** Two earlier attempts stopped at the final restore on a Windows file lock and gave no result; the script now retries the write. After the later change of the command's output the two command line faults were run again: 2 / 2 caught |
| `npx vitest run` (whole suite) | First run: **4315 / 4317**, two failures. `server/test/process.test.ts` caught a real regression of this task (the command's first output line had changed); the line is as before again and the new information is on a second line. `server/test/email.test.ts` is the outbox timing instability seen earlier (the e-mail module is untouched; it passed run alone). Second run: **195 files, 4317 / 4317** (4291 before: the 26 new tests) |
| `npx tsc -b`, `npx oxlint` | exit 0, exit 0 |
| `npm run i18n` | OK: 0 errors, 0 warnings; Hunspell HU, EN, NL: 0 words not found. No screen text changed |
| Spelling of the Automation Center's own dictionary (scratch script) | 28 findings, the same as before (Dutch compounds and Hungarian forms the dictionaries do not know) |
| `npm run build` (API build for the scratch server, then the plain build), `npm run check:seo` | exit 0, 130 pages prerendered; OK: 131 files, 100 indexable, 31 noindex |
| `tools/e2e/automation-center-journey.cjs` (scratch backend) | 24 / 24; no error in the server log |
| `tools/audit/audit-automation-center.cjs` (480 views with axe) | 0 findings |

The journey and the audit ran before the last change of the command's output line, which neither of them calls. What TASK 46 did not verify is listed in `RELEASE_READINESS.md`, "What was
not done": no production or real database, no Render behaviour, no power cut or operating-system crash, no real Google Drive call, no second browser engine.

## TASK 46.1: the backup takes its name atomically and never replaces a file

The defect (found in a read-only review of the TASK 46 commit): `backupDatabase` looked for the target and then renamed the verified copy onto it. Between the two, another backup could
publish under the same name, and the `rename` replaced it without a word (checked here on NTFS: `rename` onto an existing file succeeds and its content is gone; `link` onto it fails
with `EEXIST`). Now the copy is flushed to disk and published with a hard link; there is no fallback. The mechanism, its filesystem requirement and what remains open are in
`RELEASE_READINESS.md`, "How the copy gets its name".

| Check | Result |
| --- | --- |
| New tests in `server/test/releaseReadiness.test.ts` (10: two publications interleaved in one process; **four separate processes** released from a barrier after all four have written and checked their copies; an existing file kept byte for byte; a file that appears after verification, with only the loser's own files removed and another run's `.partial` left alone; a filesystem without hard links, three error codes; the flush before the name and its failure; a temporary name that cannot be removed; the successful publication) | **36 / 36** in the file (26 before). No sleeps decide anything: the processes wait on a signal file |
| Mutation check (scratch script, 10 faults in `local.ts`: publication by `rename`; the old look-then-rename; a `rename` fallback; a taken name reported as unsupported; the name given before verification; no flush; the temporary name kept; a failed copy kept; a clean-up that throws; the side files not cleaned; file restored and compared byte for byte) | **10 / 10 caught** |
| Release readiness, command line process, migration (`database`), evaluation lock, Automation Center, security and Drive backup test files together | 7 files, **198 / 198** |
| `npx tsc -b`, `npx oxlint` | exit 0, exit 0 |
| `npm run i18n` | OK: 0 errors, 0 warnings; Hunspell HU, EN, NL: 0 words not found (the Automation Center dictionary's own script still lists its 28 older findings; no screen text changed) |
| `npm run build` (API build for the scratch server, then plain), `npm run check:seo` | exit 0, 130 pages; OK: 131 files, 100 indexable, 31 noindex |
| `npx vitest run` (whole suite) | 195 files, **4327 / 4327** on the first run (4317 before: the 10 new tests); no flaky failure this time |
| `tools/e2e/automation-center-journey.cjs`, `tools/audit/audit-automation-center.cjs` | 24 / 24; 480 views, 0 findings |

Not verified: the hard link publication on Linux, ext4 or Render's disk (Windows NTFS only; no Linux environment was available), a power cut between the flush and the name, and a real
filesystem without hard links (the refusal is tested with an injected error).

## TASK 48.1: a restore and a folder backup that fail leave nothing that looks finished

On `integration/release-1`, Windows 11 (NTFS), Node 22. Two defects, both reproduced on `cc3175c` by injecting a write error: `restoreBackup` published the database before the pictures, so a failure left a database with missing pictures and blocked the retry; `writeBackupToDirectory` left a half-written backup folder. Both now stage, check and then publish; the guarantees and their limits are in [RESTORE_DRILL.md](../operations/RESTORE_DRILL.md).

| Check | Result |
| --- | --- |
| New `server/test/backupFailureSafety.test.ts`: an injected failure at every step of a restore and of a backup, names appearing in the middle, two attempts at once (in one process and in three released from a barrier), a process killed half way, the command's arguments. No test waits a fixed time and hopes | **78 / 78** |
| Deliberate faults (scratch script, 12: database before pictures; nothing taken back; each of the three verifications removed; manifest first; publication by `rename`; an existing pictures folder accepted; snapshot name from the clock; live `-wal` unprotected; no marker; a half-written file forgotten) | **12 / 12 caught** (one only after a test was added for it) |
| Backup, restore, reliability and Drive test files together | 4 files, **129 / 129** |
| Release readiness; the two migration snapshot files; Automation Center, lock, security, assistant and client files | **36 / 36**; **18 / 18**; 7 files, **241 / 241** |
| `npx vitest run --maxWorkers=6` (whole suite) | 217 files, **4913 / 4913** |
| `npm test` (default parallelism), same day, other programs busy on the machine | three runs with failures: 6, 82 and 8, all 5 s timeouts or lock-lease timing. The 82 included this change's own tests, which have had a 30 s budget since |
| `npx tsc -b`, `npm run lint` | exit 0, exit 0 |
| `npm run i18n` | OK: 0 errors, 0 warnings; Hunspell HU, EN, NL: 0 words not found |
| `npm run build` (with and without `VITE_SITE_URL`), `npm run check:seo` | exit 0; OK: 131 files, 100 indexable, 31 noindex |
| Restore drill with real processes and a server booted on the restored copy | passed (output in [RESTORE_DRILL.md](../operations/RESTORE_DRILL.md)) |
| GitHub CI, `check` job on `ubuntu-latest`, commit `82ef03f`: typecheck, lint, `npm test` (the whole suite, with the new tests), language checks, build and checks of the built pages | passed |

Not run: browser journeys and accessibility audits (no screen changed). Not verified: Render's disk or any other production filesystem, the restore drill on Linux (CI runs the tests there, not the drill), the real Google Drive, a really full disk, a second filesystem, a filesystem without hard links (those three are injected errors), power loss. The Cloudflare `Workers Builds` check still fails; its log is only in the Cloudflare dashboard and was not read.

## TASK 48.2: a folder that is marked as unfinished is not a backup

On `integration/release-1`, Windows 11 (NTFS), Node 22. The gap (found reading TASK 48.1): `verify` did not look at `.backup-incomplete`, so a process stopped after the manifest was placed and before the marker was removed left a folder that verified and restored; and a marker that would not go was only a warning beside `Backup written to …`. Now the marker decides ([RESTORE_DRILL.md](../operations/RESTORE_DRILL.md)), and removing it is the last step of making a backup.

| Check | Result |
| --- | --- |
| New tests in `server/test/backupFailureSafety.test.ts`, run on the code before the fix | 17 failed, which is the gap |
| The same file after the fix | **97 / 97** (78 before) |
| Deliberate faults (scratch script, 9: the marker not looked for; an inspection error taken as absent; only a warning; ignored when other problems exist; removal left to the clean-up; removed before the manifest; a late flush failure undoing the backup; restore not using the given inspection; the marker listed as an ignored file) | **9 / 9 caught** |
| `backupRestore`; reliability and Drive; release readiness and migration snapshot files | **16 / 16**; **35 / 35**; **54 / 54** |
| `npm test` (whole suite, default parallelism) | 217 files, **4932 / 4932** |
| `npx tsc -b`, `npm run lint` | exit 0, exit 0 |
| `npm run i18n` | OK: 0 errors, 0 warnings; Hunspell HU, EN, NL: 0 words not found |
| `npm run build`, `npm run check:seo` | exit 0; OK: 131 files, 100 indexable, 31 noindex |
| Restore drill with real processes, with a marked copy of the backup added | passed |

Linux: after the commit was pushed, the CI `check` job on ubuntu-latest passed on `52b58d7` (`npm ci`, typecheck, lint, `npm test`, language checks, build with its page checks). There is no local Linux environment, and the test counts of that run were not read. Not run: browser journeys and accessibility audits (no screen changed). Not verified: Render's disk, a production restore drill, the real Google Drive, power loss. The Cloudflare `Workers Builds` check failed on that commit too and is unresolved.

## Defects found and fixed during verification

| Found by | Defect | Fix |
| --- | --- | --- |
| `npm run i18n` | Dutch words used Hungarian quotation marks („…”) | “…” in the Dutch dictionaries |
| Review of the words | Hungarian used two words for the same thing (*automatizálás* and *automatizmus*) | *automatizmus* everywhere |
| Review of the screens | Permission codes (`requests:read`, …) shown as they are on the catalogue and detail pages | Words in three languages (`t.permissions`); a test requires them |
| Client tests | Durations were always written the British way | `durationWords` takes the screen's language |
| Review of the words | English and Dutch sentences with counts read wrongly for 1 ("1 proposals") | Counts written as "Label: {n}" |
| `oxlint` | A control-character regex for the label; a state reset inside an effect in the form | `cleanLine` from `server/src/lib/text.ts`; choosing a type now resets its settings in the handler |
| `audit-automation-center.cjs`, first full run (480 views, 112 findings) | Every finding was the same: the link that heads a line in the short lists (an automation's name on the overview and the approvals tab, a `RUN-…` reference in an automation's history) was 21 px tall — a target of its own, not a word in a sentence (WCAG 2.5.8). No axe violation, raw code, sideways scrolling or console error | The line's head link is at least 24 px tall (`automationCenter.module.scss`, the same rule as the administration's other short lists) |

## Not verified

* No deployment, no production database: migration 0021 was applied to throw-away databases and checked by the tests only.
* No continuous scheduler exists and none is claimed: scheduled automations run only when the daily maintenance runs (first run a day after the server starts) or when an
  administrator presses "Check what is due now". A scheduled run that is due was exercised by the server tests with a test clock, not in a real browser over a real day.
* No real e-mail, no Anthropic call (the proposal type writes its proposal by code), no external service.
* Only Chrome (Chromium via Playwright); no Safari, Firefox, physical phone or screen reader.
* The Hungarian and Dutch words were spell-checked, not read by a native speaker.
* TASK 45: no real attacker, penetration test or external review; the audit is a code review with reproducing tests. No production database, no production configuration, no real
  Anthropic call, no real e-mail. The cross-process behaviour was tested with two application contexts on one database file and a test clock (and a real second process for the
  evaluation lock in TASK 44), not with a real suspended operating-system process. Rights lost during a read-only run (at most five seconds) are not re-checked inside the check.
  The 20 mutants of the first mutation run were not run again after the last tests were added (the sources were identical and the tests only grew).
