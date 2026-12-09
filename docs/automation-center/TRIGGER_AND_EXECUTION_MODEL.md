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

`evaluateDue` (one evaluation at a time per process; a second call while one is going gets `409 already_evaluating`. That is about the evaluation as a whole, not about one automation being busy, see step 4):

1. closes runs left `running` for more than 10 minutes as `failed` (`interrupted`); they are never re-run, and a scheduled slot they belonged to is not tried again by any later evaluation;
2. for each active scheduled automation (at most 200), takes the **latest** slot whose local time has passed, in the business time zone (the booking settings' zone), DST-safe;
3. skips it when that slot is before `active_since` (switching on does not run a time that was already past), was already completed or skipped, was cut short by a crash (interrupted), or failed twice;
4. **defers it** when a run of that automation is going (a manual run, a preview): it is counted as `deferred` ("put off until the next check because a run was still going"), nothing is written for it, so it is neither a failed attempt nor a skipped run, and the automations after it are still looked at. The same applies if another run gets in just after the look (the database refuses a second running run). A deferred slot is looked at again by the next evaluation and runs as its first attempt once the run has finished; if a newer slot has come by then, only the newest runs and the deferred one is counted as missed;
5. counts earlier missed slots without running them ("{n} earlier times were missed"), for the slots it runs;
6. runs at most 20 automations per evaluation ("not all due automations were run in one go");
7. stores the time of the evaluation (`automation.last_evaluation`); an administrator's evaluation writes an audit line. The daily maintenance reports the evaluation as it is (with `deferred`); `failed` there means only that the evaluation itself could not run (another evaluation was going, or an unexpected error).

## A run

- **Idempotency:** each run has a key unique per automation. "Run now" sends a fresh random key per press (a double click or a retried request is the same run). A scheduled
  run's key is `schedule:<slot>:<attempt>`.
- **Duplicates and concurrency:** a unique partial index allows one `running` run per automation in the database, whatever process starts it; the second gets
  `409 already_running`. A manual run that meets it gets that answer; an evaluation does not stop for it (see "Evaluating a schedule", step 4).
- **Recursion:** a run that would start another run is stored as skipped (`nested_run`).
- **Time limit:** 5 seconds, checked between the steps of a check; over the limit the run fails with `time_limit`. Every query is bounded (`LIMIT`).
- **Retries:** a failed scheduled slot is tried again at a later evaluation, at most twice in total. A slot whose run was interrupted (the server stopped while it was running) is not a failed attempt to retry: the run may have done part of its work, so the slot is left, and the next slot is a new chance. An interrupted run does not count towards the three failures that pause an automation. A manual run is not retried by the server.
- **Failure states:** `skipped` (a condition was not met: the reason is stored), `failed` (`time_limit`, `internal_error`, `interrupted`). Three failed real runs in a row pause
  the automation (`repeated_failures`, a history line by the server); it never resumes by itself.
- **Writes:** a read-only check writes nothing but its run row. The proposal type creates PROMPT 33 proposals through `createProposal` (which checks its own switch, limits and
  duplicates) and nothing else.
- **Time zone:** schedules are local times in the business time zone; runs and history are stored in UTC and shown in the screen's language.

## Retention

Runs older than 180 days are removed by the daily maintenance (the latest real run of each automation stays), and no automation keeps more than 500 runs. The history
(`automation_events`) and the audit log are never shortened by this.
