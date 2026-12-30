# Triggers and execution

## Triggers that work

| Trigger | Stored as | When |
| --- | --- | --- |
| "Run now" | `trigger = manual`, `simulated = 0` | an administrator presses it on an **active** automation (otherwise `409 not_active`) |
| "Preview" | `trigger = manual`, `simulated = 1` | any automation that is not cancelled; same check, nothing counted, no proposal created, no audit line of a run |
| A schedule (`daily HH:MM`, `weekly weekday HH:MM`) | `trigger = schedule` | **only when scheduled automations are evaluated**: by the daily maintenance, or when an administrator presses "Check what is due now" |

**Not supported:** event triggers (a new request, a message), intervals shorter than a day, cron expressions, chains of automations. The configuration API refuses any other
schedule kind.

### Honest scheduling

There is **no scheduler process**. `runMaintenance` runs once a day from `main.ts` (`setInterval`, first run a day after the server starts, restarted with every deploy). So:

- a daily 07:30 automation runs at the first evaluation after 07:30 (business time zone), which may be hours later;
- if the server restarts often, the daily maintenance may not happen for a while; the `maintenance_reminders` type and the screen's "Last checked" line show when automations
  were last looked at;
- the screen and the documents never say that scheduled automations run continuously.

## Evaluating a schedule

`evaluateDue` first takes the **evaluation lock** (below, TASK 44): one evaluation at a time across every process that uses the database file. A call while another evaluation holds an unexpired lock gets `409 already_evaluating`. That is about the evaluation as a whole, not about one automation being busy (`409 already_running`, see step 4). Then:

1. closes runs left `running` for more than 10 minutes as `failed` (`interrupted`); they are never re-run, and a scheduled slot they belonged to is not tried again by any later evaluation. It also drops the notes of waiting slots (below) of automations that are not active or no longer scheduled;
2. for each active scheduled automation (at most 200), takes the **latest** slot whose local time has passed, in the business time zone (the booking settings' zone), DST-safe;
3. skips it when that slot is before `active_since` (switching on does not run a time that was already past), was already completed or skipped, was cut short by a crash (interrupted), or failed twice;
4. **defers it** when a run of that automation is going (a manual run, a preview): the slot is noted as waiting (see "Slots that wait"), it is counted in `deferred` ("put off until the next check because a run was still going"), nothing is written to the automation's runs, so it is neither a failed attempt nor a skipped run, and the automations after it are still looked at. The same applies if another run gets in just after the look (the database refuses a second running run);
5. before the latest slot, runs **one** waiting slot of that automation (the oldest one older than the latest), as its first attempt, counted in `resumed` ("run now, after being put off earlier");
6. counts earlier missed slots without running them ("{n} earlier times were missed"), for the slots it runs. A slot that is waiting is not missed;
7. runs at most 20 slots per evaluation ("not all due automations were run in one go"). A run that turns out to have been closed as interrupted by another process before this evaluation could finish it (see "Finishing late" below) is counted on its own in `interrupted`, not as ran, skipped or failed, and counts towards the 20. Before every scheduled run it checks that it still holds the lock and extends the lease; if it does not, it stops there (`lockLost`, see "The evaluation lock");
8. stores the time of the evaluation (`automation.last_evaluation`), only while it still holds the lock; an administrator's evaluation writes an audit line. The daily maintenance reports the evaluation as it is (with `deferred`, `resumed`, `interrupted`, `lockLost`; the audit line adds `interrupted` when it is more than zero); `failed` there means that the evaluation could not run or the old runs could not be removed, and `reason` says which case it was (TASK 46): `already_evaluating` (another evaluation holds the lock; nothing is wrong) or `error`. The two parts are independent: a refused or failed evaluation still removes the old runs, and a failed removal keeps the evaluation's result;
9. releases its own lock, whatever happened.

## Slots that wait (TASK 43, migration 0022)

A slot that is due while a run of its automation is going must not be lost just because a newer slot becomes the latest one before the next evaluation, and it must not be written as a run either (a run row of any kind settles a slot). So it is **noted** in its own table, `automation_pending_slots`: the automation, the slot (an ISO instant, written exactly as `automation_runs.slot`), the configuration hash it was due under, and when it was put off. The note says that a slot is waiting; it never says that anything ran.

- **What makes a slot waiting:** at an evaluation the slot is due and open (not completed, skipped, going, interrupted or failed twice) and the automation has a run going. Slots waiting stay waiting through further evaluations in which the automation is busy again.
- **Where it is kept:** in the database, written in one statement, so a restart of the server loses nothing. Nothing is kept in memory.
- **How many:** at most three notes per automation; the oldest are kept and a newer slot never takes the place of an older one (a fourth is not noted, and is treated as before: only the latest slot is looked at, the earlier ones are counted as missed). A slot is noted once (the slot is the key).
- **How it is chosen and run:** per automation and evaluation, in this order: the oldest waiting slot that is older than the latest slot (one at most, so a backlog is drained one slot at a time and never in one go), then the latest slot. That is at most two runs per automation per evaluation, and still at most 20 slots per evaluation in all. A waiting slot is run as attempt 1 with the key `schedule:<slot>:1`, the same key it would have had if it had run on time, so the same slot cannot run twice (a repeated key returns the run that exists).
- **When a note goes away:** when the slot has been run (any run row of that slot exists: from then on the ordinary retry rules decide), when the automation is no longer active or scheduled, when it was switched on after the slot (`active_since`: a time from before switching on is never run), or when its configuration (type, parameters, schedule) is not the one the slot was due under. A change of the label alone does not drop it.
- **Newer slots:** they are run as the latest slot as before. If the automation is busy again, they are noted too (up to the limit).
- **Interrupted runs:** unchanged: a slot whose run a crash cut short is never run again by itself, whether or not an older slot was waiting. The older waiting slot still runs.
- **Shown to the administrator:** the overview says how many times are waiting for the next check; the result of "Check what is due now" says how many were put off and how many were run after waiting. The daily maintenance returns the same numbers (`deferred`, `resumed`).
- **Remaining limits:** waiting slots are only looked at when automations are evaluated (the daily maintenance or the button), so a slot that waited may run hours or a day late. A waiting slot has no expiry of its own: it runs at the first evaluation in which the automation is free unless one of the reasons above removed it, even after a long stop of the server. A check works on the data as it is when it runs, so a slot that ran late and the latest slot run right after it report on the same data.

## The evaluation lock (TASK 44, migration 0023)

**What can start an evaluation.** Four paths, all through `evaluateDue`: the daily timer in `main.ts` (`runMaintenance`), an administrator's "Run maintenance" (`POST /api/admin/system/maintenance`), an administrator's "Check what is due now" (`POST /api/admin/automation-center/evaluate`), and the operator's `node server/src/cli.ts maintenance`. The last one is a **second process** that shares nothing with the server but the database file, and nothing prevents an operator from running it while the server is up (the `backup` command of the same tool is documented as safe to run that way), so more than one process can evaluate at the same time.

**The risk before.** "One evaluation at a time" was a variable in the memory of one process (and shared by every application context in it, so it even refused an evaluation on a different database). Two processes could both look at the same due slots. What already stopped a slot from running twice was the idempotency key (`schedule:<slot>:<attempt>`, unique per automation) and the one-running-run index, so no slot ran twice; but both evaluations counted the same run, the budget of 20 runs could be used twice, and both handled the same waiting slots.

**The design.** One table with one row (`automation_evaluation_lock`: `token`, `acquired_at`, `expires_at`), a lease:

- **Acquire** is one statement that inserts the row, or takes over the row only if its lease is over (`expires_at <= now`); an unexpired lock is never taken. SQLite serialises the writers of all processes on the machine, so two processes cannot both succeed. Every acquisition gets a new random token. A refusal is the existing `409 already_evaluating`.
- **Ownership** is the token. Before every scheduled run the evaluation renews the lease in one statement that matches the token and an unexpired lease (the new end is the later of the old end and now + 10 minutes, so a clock that steps back never shortens a lease). If that changes nothing, the lock is lost for good: an expired lock is not given back to its old holder even when nobody has taken it.
- **Release** deletes the row only where the token is the caller's own, in a `finally`, so it also happens when the evaluation throws. A failure to release is logged and does not change the evaluation's result (the lease ends by itself).
- **Stale locks.** A process that crashed leaves its row; once `expires_at` has passed, the next evaluation takes it over (and logs that it did, without the token). The time is the application's clock (`app.clock`), not the system clock, so tests move time.
- **Why ten minutes.** An evaluation runs at most 20 runs of at most 5 seconds each (about 100 seconds), and the lease is renewed before every run, so what has to fit in one lease is one run. Ten minutes is six times the whole nominal evaluation, and it is the same ten minutes after which a run left `running` is taken for a crash's, so after a crash the dead evaluation's run and its lock become recoverable together. A healthy evaluation is never overtaken: its lease always ends at least ten minutes after the last renewal. A lease that was too short would only make an evaluation stop early (never run twice); one that is too long only delays recovery after a crash. There is no heartbeat and no timer: the renewal happens where the work already pauses.

**When an evaluation loses the lock** (its lease ran out, for instance after a stall of more than ten minutes, and another evaluation may have taken over): it starts no further scheduled run, it keeps every run it already finished exactly as it ended (a completed run stays completed; nothing is marked failed because of the lock), it does not write the last-checked time (the evaluation that holds the lock does), it does not release the lock of the newer owner (its release matches its own token only), and it returns the evaluation so far with `lockLost: true`. The Automation Center shows a sentence for it in Hungarian, English and Dutch; the daily maintenance returns it inside `evaluation`. The audit line of an administrator's evaluation says `lockLost`.

**What is guaranteed across processes that share one database file:** at most one valid holder at a time; a slot is never run twice (the lock, then the slot's state, the idempotency key and the one-running-run index, each of which holds on its own); the waiting slots of TASK 43 stay durable and keep their slot, hash and order; a second evaluation is told `already_evaluating`, never `already_running`; a busy automation still does not stop the others; the lock is free again after a crash once the lease is over (tested with a restart on the same file).

**Remaining limits:**
- **One machine.** SQLite coordinates processes on one host that share the file (the write-ahead log needs shared memory, and SQLite is not supported over a network file system). Several instances on different hosts are not covered, and not claimed: that needs a client/server database, where this lock becomes a row lock or an advisory lock behind the same three functions.
- **Not a fence at the write.** The ownership check is made just before a run starts, and it has just extended the lease by ten minutes, so the lease cannot end in the few statements that follow. A process that is frozen for more than ten minutes at exactly that moment (a stopped virtual machine, a debugger) could still start one more run of a slot a newer evaluation also looks at; the idempotency key and the one-running-run index then still stop a second run of the same slot (the second finds the run that exists, or finds the automation busy).
- **Recovery takes up to ten minutes.** After a crash with the lock held, evaluations are refused with `already_evaluating` until the lease is over, the daily maintenance included (it then reports `failed: true, reason: 'already_evaluating'`, and the next day's maintenance or the button does the work).
- **Only the evaluation is locked.** "Run now" and "Preview" are not blocked by it (they are protected per automation by the one-running-run index), and the purge of old runs in the maintenance is outside it.
- **Clock.** A large forward step of the system clock during an evaluation can end a healthy lease early; the evaluation then stops (safe) and the next one carries on.

## A run

- **Idempotency:** each run has a key unique per automation. "Run now" sends a fresh random key per press (a double click or a retried request is the same run). A scheduled
  run's key is `schedule:<slot>:<attempt>`.
- **Duplicates and concurrency:** a unique partial index allows one `running` run per automation in the database, whatever process starts it; the second gets
  `409 already_running`. A manual run that meets it gets that answer; an evaluation does not stop for it (see "Evaluating a schedule", step 4).
- **Finishing late (TASK 44.1):** a process that is stalled for longer than ten minutes while its check runs (a stopped virtual machine, a long pause) can find its run already closed as `failed` / `interrupted` by another process's recovery. The recovery only closes the run: it does not count a failure of the automation, so an interrupted run is never a failed attempt, never counts towards the three failures, and its slot is settled and not run again. When the stalled process finishes its check, its update of the run (`WHERE status = 'running'`) changes no row, and it then does **nothing else**: the automation's last run and last success, the failure count, the pause rule and the audit log are left as the recovery wrote them (a stale success must not reset the count, a stale failure must not raise it or pause the automation), and the run it returns is the one that is stored, so a repeated request gets the same run. The check itself may already have done what it does: a read-only check wrote nothing, but a run of the proposal type may have created proposals that its own run record does not show (they are real proposals in the PROMPT 33 queue and still need a person's approval).
- **Rights while it runs (TASK 45):** the account a run acts for is read from the database when the run starts (`owner_missing`, `permission_lost`), and a check that makes changes reads it again before each change: the proposal type asks before every proposal, and when the role or the account is gone it stops, keeps the proposals made before and says `permissionLost` (or, when none was made, ends `unavailable` with the reason `permission_lost`). A read-only check does not ask again; it finishes in at most five seconds and keeps only what redaction allows. `evaluateDue` called by a person refuses a caller without `system:write` (the daily maintenance passes no person).
- **Recursion:** a run that would start another run is stored as skipped (`nested_run`).
- **Time limit:** 5 seconds, checked between the steps of a check; over the limit the run fails with `time_limit`. Every query is bounded (`LIMIT`).
- **Retries:** a failed scheduled slot is tried again at a later evaluation, at most twice in total, as long as it is the latest slot. A slot that waited and then ran follows the same rules: waiting uses up no attempt, and if its first attempt fails while a newer slot is already the latest, it is not tried again (an older slot never is). A slot whose run was interrupted (the server stopped while it was running) is not a failed attempt to retry: the run may have done part of its work, so the slot is left, and the next slot is a new chance. An interrupted run does not count towards the three failures that pause an automation. A manual run is not retried by the server.
- **Failure states:** `skipped` (a condition was not met: the reason is stored), `failed` (`time_limit`, `internal_error`, `interrupted`). Three failed real runs in a row pause
  the automation (`repeated_failures`, a history line by the server); it never resumes by itself.
- **Writes:** a read-only check writes nothing but its run row. The proposal type creates PROMPT 33 proposals through `createProposal` (which checks its own switch, limits and
  duplicates) and nothing else.
- **Time zone:** schedules are local times in the business time zone; runs and history are stored in UTC and shown in the screen's language.

## Retention

Runs older than 180 days are removed by the daily maintenance (the latest real run of each automation stays), and no automation keeps more than 500 runs. The history
(`automation_events`) and the audit log are never shortened by this.
