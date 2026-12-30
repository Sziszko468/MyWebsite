# Architecture

## What existed before (inspected for PROMPT 41)

- **No persistent scheduler.** `server/src/main.ts` runs `runMaintenance` with `setInterval(…, DAY)`: the first run is a day after start and the timer restarts with every
  deploy or restart. The notification outbox has its own short timer; backups have their own. There is no job queue, broker or cron.
- **Deterministic business checks** already existed as the analytics alerts (PROMPT 32): overdue milestone, project on hold, blocked task, unanswered customer message, pending
  customer approval, quotation waiting long, request not reviewed, consultation requiring attention.
- **Visitor analytics** (PROMPT 39, 40): sections built by `buildSectionFor`, the observation rules with minimum samples, `collectionInfo`.
- **Controlled automation** (PROMPT 33): proposals in `ai_actions`, approved one by one, bound to a payload hash, re-checked at execution, five closed action types.
- **Permissions**: two roles, `admin` and `editor`; `system:read` / `system:write` are the administrator's only.
- **Audit**: `audit(app, actor, action, entityType, entityId, detail)` writes `audit_log`.

The Automation Center reuses all of these. It adds no timer, no queue and no second approval system.

## Modules (`server/src/modules/automation/`)

| File | Role |
| --- | --- |
| `registry.ts` | The closed list of types (`TYPES`), their category, execution class, permission, parameters (strictly checked), dependencies; `UNSUPPORTED` (never automated). |
| `schedule.ts` | Reading a schedule (`none`, `daily HH:MM`, `weekly weekday HH:MM`) and computing slots in the business time zone (DST-safe). |
| `checks.ts` | One function per type. Each reads through an existing rule; every query is bounded; returns codes, counts, references, dates. |
| `redact.ts` | Keeps only codes, counts, public references, dates and administration paths from a check's result. |
| `store.ts` | Rows, references (`AUT-…`, `RUN-…`), the configuration hash, history events (mirrored to `audit_log`). |
| `lifecycle.ts` | Create, edit (new version), request approval, approve, withdraw, pause, resume, disable, cancel, automatic pause after failures. |
| `engine.ts` | Runs one automation (manual, preview, or a schedule slot), evaluates what is due, recovers interrupted runs, purges old runs. |
| `lock.ts` | The evaluation lock (TASK 44): a lease in the database, shared by every process on the database file: acquire, renew (also the ownership check), holds, release, by token. |
| `views.ts` | What the API sends: summaries, details with abilities, runs (findings hidden from a role that may not read them). |
| `routes.ts` | The HTTP API (below). |

`server/src/modules/analytics/automation.ts` builds the `automation` section of the business analytics.

## Tables (migrations `0021_automation_center.sql`, `0022_automation_pending_slots.sql` and `0023_automation_evaluation_lock.sql`, additive)

- `automations`: type, label, status, pause reason, `version`, `params_json`, `config_hash` (sha256 of the canonical configuration), schedule, the approved version and hash,
  owner (whose permissions a scheduled run uses), `active_since`, failure counter, last run and success.
- `automation_runs`: version and hash used, trigger (`manual` | `schedule`), `simulated` (preview), slot and attempt, `idempotency_key` (unique per automation), status
  (`running` | `completed` | `skipped` | `failed`), reason code, redacted outcome, counts, who pressed, whose permissions it ran with, times, duration. A unique partial index allows
  one `running` run per automation.
- `automation_events`: the append-only history (triggers refuse UPDATE and DELETE; only `actor_id` may become NULL when an account is deleted).
- `automation_pending_slots` (`0022`): the slots that were due while a run of their automation was going and are waiting for a later evaluation: automation, slot (the same ISO instant as `automation_runs.slot`), the configuration hash it was due under, when it was put off; primary key (automation, slot), deleted with the automation. A note is never a run. How they are kept and run: TRIGGER_AND_EXECUTION_MODEL.md, "Slots that wait".
- `automation_evaluation_lock` (`0023`): the evaluation lock. At most one row (`id` is always 1): a random `token` (unique per acquisition), `acquired_at`, `expires_at` (the end of the lease, after which the lock may be taken over). Empty whenever no evaluation is going. It replaces the variable in one process's memory with a lease that every process on the database file sees; how it is taken, renewed, released and recovered: TRIGGER_AND_EXECUTION_MODEL.md, "The evaluation lock".

A fresh database and an upgraded one (copied from the migrations before `0021`, before `0022` and before `0023`) are both tested. Like every migration here it is forward only: an older build refuses to start on a
database that has it; going back means restoring the backup taken before the upgrade.

## The run pipeline

1. `runAutomation(app, automationId, request)`: an existing run with the same idempotency key is returned as it is.
2. The account a run acts for is read from the database here (a manual run: the person who asked; a scheduled run: the automation's owner), not taken from the caller. Refusals are stored as **skipped** runs with a reason: a run inside a run (`nested_run`), an unknown type, a cancelled, paused, disabled or not active automation (real runs),
   an approval that no longer matches (`approval_not_valid`), an owner who no longer exists or lost a permission (`owner_missing`, `permission_lost`), the AI automation switch off
   (`ai_automation_off`, real runs of the proposal type).
3. A `running` row is inserted (the unique index stops a second concurrent run: `409 already_running`; an evaluation checks first and defers the busy automation instead of failing).
4. The check runs with a 5-second budget checked between its steps; the result is redacted and stored in one statement with the final status. That statement is conditional (`WHERE status = 'running'`).
5. Only if that statement changed exactly one row, the same transaction updates the automation's last run/success and failure counter and writes an audit line, and three failed real runs in a row then pause the automation (`repeated_failures`). If it changed no row (TASK 44.1), the run had already been closed by another process's recovery (`failed`, `interrupted`, after a stall of more than ten minutes): the process does not account for it in any way (no statistics, no failure count, no pause, no audit line; it logs a warning) and returns the run as it is stored. A stale process cannot finalize or account for a run that another process has already marked interrupted.

## API (`/api/admin/automation-center`, cookie session + CSRF + same origin, like the rest of the administration)

| Method and path | What |
| --- | --- |
| `GET /config` | types (with whether this role may manage each), unsupported list, zone, last evaluation, switches, limits, `scheduling: 'maintenance_and_on_request'` |
| `GET /overview` | counts by state, failing, pending approvals, upcoming, attention, recent failed runs |
| `GET /automations`, `GET /automations/:reference` | list (status, type, search, page) and detail (with history, runs, abilities) |
| `POST /automations`, `PUT /automations/:reference` | create (draft) and edit (new version; `version` required) |
| `POST /automations/:reference/{activate,withdraw,pause,resume,disable,cancel}` | life-cycle steps with the `version` the person saw |
| `POST /automations/:reference/approve` | `{ version, configHash, confirm: true }` |
| `POST /automations/:reference/run` | `{ idempotencyKey, simulated? }` |
| `POST /evaluate` | "Check what is due now" |
| `GET /runs`, `GET /runs/:reference` | runs (status, type, trigger, from, to, automation, reference search, page) and one run |

Reading needs `system:read`; every change needs `system:write`, and the type's own data permission where it applies. The right to manage is checked before an automation is looked up, and the services (`lifecycle.ts`, `evaluateDue`) check it themselves, so the route is not the only protection. Bodies and filters are strict: an unknown key (also `__proto__` and the names every object inherits), a type that is not a string, a number out of bounds, an idempotency key outside 16 to 80 `A-Za-z0-9_-` characters, or a day that is not on the calendar is refused with `422`. The security architecture, the permission model and what remains open are in `SECURITY.md`.

## The screens

`/admin/automation-center` with five tabs (Overview, Automations, Runs, Approvals, What it can do), `/new` and `/:reference/edit` (the form), `/:reference` (an automation),
`/runs/:reference` (a run). Filters live in the address. The screen speaks Hungarian, English or Dutch (the pick is shared with the PROMPT 33 screen). Destructive or stopping steps
ask in the shared confirmation dialog; the approval needs an explicit confirmation of the version on screen. Technical details of a run are folded away (`<details>`).
