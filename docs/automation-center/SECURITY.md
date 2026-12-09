# Security

## The verified security architecture (TASK 45 audit)

Everything in this section is implemented and was exercised by a test or a real run in the TASK 45 audit (`server/test/automationSecurity.test.ts`, the three existing Automation Center
test files, the mutation check and the real-browser checks; see `TEST_RESULTS.md`). What is only argued from the code, or not covered, is said so under "Remaining limitations".

### Authentication and authorization boundaries

- Every route of `/api/admin/automation-center/*` is an administration route with `auth: true`: no session is a `401`; a state-changing request also needs the same origin
  (`Sec-Fetch-Site` / `Origin`), the session's CSRF token, a JSON content type and a body of at most `BODY_LIMIT_BYTES` (`403` / `415` / `400` / `413` before a handler runs). A test
  walks **every route the module registers** (so a new route cannot forget it): a visitor gets `401`, an editor `403`, and nothing in the database changes.
- The session is resolved per request from the database: the role and the account's status are read again every time (a demoted or switched-off administrator is refused from the next
  request on with the same cookie).
- The services check too, not only the routes: every life-cycle function and `evaluateDue` call `requireManager` themselves (`system:write`, and the type's own data permission where
  the move is about one type), so no other caller (a script, a future route) can use them without the right. A run never trusts the caller's role: it reads the account it acts for from
  the database at its start (`owner_missing`, `permission_lost`), and a check that makes changes asks again before each one (see below).
- The right to manage is checked before an automation is looked up, so a person without it gets the same answer for a reference that exists and one that does not.
- Refusals say a code, one short sentence and a request id. They never carry a stack, a file, a query or a database word (a test reads every kind of refusal for that).

### Permission model

Two roles exist, and the Automation Center is the administrator's alone:

| Right | Needed for | Administrator | Editor |
| --- | --- | --- | --- |
| `system:read` | every read: overview, lists, detail, runs, catalogue | yes | no |
| `system:write` | every change: create, edit, activate, approve, pause, resume, disable, cancel, run, preview, evaluate | yes | no |
| the type's data permission (`requests:read`, `requests:write`, `clients:read`, `system:read`) | create, edit, activate, approve, resume and run of that type; seeing what a run of it found | yes (all) | — |

Pause, withdraw, disable and cancel need `system:write` only: they make an automation do less. The Automation Center's audit lines are shown to an administrator and kept out of the
dashboard feed of a role that cannot open it. Because every holder of `system:*` also holds every data permission today, the separation between `system:*` and a type's data permission
is a defence in depth that no real role can reach yet; it is tested by taking one data permission away from the administrator's grant list for the length of a test.

### Automation allowlist and execution restrictions

- The catalogue is a list in code. The type must be a string that names one of its entries; nothing that reads like a name when turned into text (a list with one name in it), no
  inherited name (`constructor`, `toString`, `__proto__`) and none of the forbidden categories can become a type. The stored type is the registry's own text.
- A body has exactly the keys of its contract at the top, in `params` and in `schedule`; an unknown key, including the names every object inherits and `__proto__`, is refused by field.
  Numbers are integers within their bounds, choices are one of a fixed list, a day filter must be a day of the calendar, an idempotency key is 16 to 80 letters, digits, `-` or `_`
  (so no request can name a key the schedule uses: those contain `:`).
- A **read-only** type changes nothing outside its own run, the automation's counters and the audit log (a test runs every read-only type for real and compares every table). A
  **preview** of any type changes nothing but its own run row, and creates no proposal (a test compares every table after a preview of every type). The **proposal** type only
  creates PROMPT 33 proposals in `awaiting_approval`; no request, message or price is touched, and carrying one out is a person's approval in that system, which re-checks its own
  permission.

### Approval integrity

- An approval is bound to the **version** and the **configuration fingerprint** (type, parameters, schedule). A change to any of them is a new version, the approval no longer counts and
  the automation waits for a new one. Changing the configuration back to what had been approved does not bring the approval back (a new version again).
- A change of the **label alone** is not a change of what was approved: the approval moves with it to the new version and the automation keeps running. (Until TASK 45 a rename left an
  active automation with an approval that no longer counted: every run was skipped with `approval_not_valid` and it could not be approved again except by switching it off and on.)
- Disabling and cancelling clear the approval; switching on again needs a new one. Every real run checks the approval of the exact stored configuration again.
- Two people cannot both win: every move is one conditional update on the status and the version the person saw. An edit that lands between a person's review and their approval makes
  the approval fail (`409 state_changed`) and leaves the newer configuration unapproved; a screen that is out of date cannot overwrite a newer configuration (`409 version_changed`).
- Every step (created, approval requested, approved, approval invalidated, edited, disabled, …) is a line in `automation_events` and in `audit_log` with who did it and which version.

### Concurrency protections

Verified by the TASK 41.1 – 44.1 tests and unchanged by TASK 45: one evaluation at a time across processes (a lease with a token per acquisition, released only by its holder, renewed
before every run, recovered when its holder is gone); one running run per automation (a unique partial index); idempotency (a key per automation, one run per key, a schedule slot and its
attempt are one key); slots put off are kept in the database, at most three per automation; a run left running by a crash is closed as interrupted, is never a failed attempt and is never
run again; a stalled process that finishes a run another process already closed cannot account for it.

### Audit and sensitive data

- `audit_log` and `automation_events` get lines only by `INSERT`: no route and no source file updates or deletes them (a test reads every source file for that), and
  `automation_events` refuses it in the database too (triggers). Runs are kept 180 days and at most 500 per automation by the daily maintenance; the history and the audit log are not purged.
- A line has the actor, the action `automation.<step>`, the automation's reference and short codes (states, version, a reason code). The label, an e-mail address, an idempotency key and
  a run's findings are never copied into an audit line, a history line, the server log or an answer other than the run's own (a test writes such strings and reads everything back).
  What a user wrote cannot shape a line: the label is not in it.
- A run keeps only what `redact.ts` allows (codes, counts, references, dates, administration paths); the answers carry no token, secret, password or cookie.

### Remaining limitations

1. **Self-approval is allowed.** The administrator who creates an automation may approve it (a deliberate click with an explicit confirmation); there is no second pair of eyes, and with
   one owner there cannot be. The proposals it creates are approved one by one in PROMPT 33's own queue.
2. **Rights are read again at the start of a run and before each proposal, not continuously.** A read-only run that finishes after its administrator lost the right (a window of at most
   five seconds) keeps its redacted result, which only a role with the data permission can read; a proposal run stops creating proposals at the next one.
3. **A narrow cross-process window remains between reading an automation and inserting its run.** Another process that pauses, disables or edits the automation in exactly that moment does
   not stop that one run; it runs the configuration it read (which was the approved one), so an approval is never bypassed, but one extra run is possible.
4. **A stalled proposal run may already have created proposals** that its own run record does not show (TASK 44.1); they are real and wait for a person.
5. **Unauthorized attempts are refused, rate limited and counted in the request statistics, but not written to the audit log**, which records what administrators did.
6. **`audit_log` has no database trigger** (only `automation_events` has). Nothing in the application can change it; someone with access to the database file could.
7. **Two reads write.** `GET /overview` and `GET /runs` close runs left running for more than ten minutes as interrupted; the same rule the evaluation applies, time-based and idempotent.
8. **The run list shows how many findings and proposals a run had** (not what they were) to every `system:read` holder, whatever the type's data permission; the detail hides what was
   found. No role is affected today.
9. **The dashboard feed still shows other modules' audit lines** (sign-ins, client invitations, AI proposal events) to every reader of requests. Only the Automation Center's lines were kept out;
   the rest belongs to other modules and was not changed.
10. The cross-process behaviour is tested with two application contexts on one database file and a test clock, and with a real second process for the evaluation lock; not with a real
    suspended operating-system process, and not against a production database.

## What cannot happen, and why

| Risk | Why it cannot happen |
| --- | --- |
| An automation messages a customer, decides a quotation, touches money, deletes data, changes roles or settings, publishes, calls an external service | No such type exists. The registry is code; each check reads only. The one writing type creates PROMPT 33 proposals of one action (`quote_request.triage_status`) that a person approves one by one. |
| An administrator's input becomes a query, a script or an instruction | The type is chosen from the registry; parameters are checked against the type's spec (exact keys, integer bounds or a fixed choice); unknown keys are refused by field; the label is plain text (control characters and invisible direction overrides removed, at most 80 characters) shown escaped. All SQL is parameterised; every query is bounded. |
| A model is called or money is spent | The Automation Center calls no model. The proposal type writes its proposal in code. `AI_AUTOMATION_ENABLED` must be on for its real runs; nothing calls Anthropic. |
| An approved automation runs a changed configuration | The approval is bound to the version and the sha256 fingerprint; any change of the type, the parameters or the schedule withdraws it (a change of the label alone does not); every run re-checks it. |
| A run acts with more rights than its owner has now | The owner's account and role are re-read before every run (`owner_missing`, `permission_lost`), and the proposal type asks again before each proposal. |
| The same press runs twice; two runs at once; a run starts a run | Idempotency key unique per automation; a unique partial index allows one running run; a nesting guard refuses a run inside a run. |
| A slow or broken check holds the server | 5-second budget checked between steps; at most 20 runs per evaluation; at most 200 scheduled automations looked at; one evaluation at a time across every process that uses the database (a lease in the database with a token per acquisition, ten minutes, renewed before every run; an evaluation that loses it starts nothing more and never releases another's lock); interrupted runs closed as failed and never re-run; an automation that already has a run going is deferred (nothing written to its runs, not a failure) while the others are still looked at; a deferred slot is noted in the database (at most three per automation, the oldest kept), run once as its first attempt, and dropped if the automation is switched off and on, or changed. |
| A failing automation keeps running | Three failed real runs in a row pause it (by the server, recorded); only a person resumes it. |
| Personal data ends up in the run history | `redact.ts` keeps only codes, counts, public references, dates, severity and administration paths, each in its expected shape; at most 50 items. Failed e-mails are counted per kind, never by address. Provider or exception text is never stored (only a reason code). |
| A stored path becomes a link elsewhere | The server keeps only administration paths of a fixed shape; the screen checks again before making a link (`safePath`). |
| The history is rewritten | `automation_events` is append-only by database triggers; the audit log has every move and every real run. |
| An editor or a visitor uses it | Every route needs an administrator session with CSRF and same origin; reading needs `system:read`, changing `system:write`; the services check it too; a test walks every registered route (visitor `401`, editor `403`, nothing changed). |
| A hand-edited address asks for something odd | The screen reads only known values from the address; the server refuses an unknown filter, and a day that is not on the calendar, with `422`. |

## Simulated versus real

A **preview** runs the same check with `simulated = 1`: it is labelled "Preview" everywhere, it updates no counter, writes no audit line of a run, creates no proposal (the proposal
type only lists what it *would* propose) and is not counted in the analytics.

## Secrets

The Automation Center stores and shows no secret. Configuration values it reports (e-mail provider configured or not, backups on or off) are reported as yes/no codes, never as
values. The run's duplicate-guard key of a manual press is not shown.

## Analytics accuracy

The `automation` section of the business analytics counts real runs only; a proposal is counted as a proposal, never as a completed action; before the first automation existed
every figure is "unavailable" with its reason, never zero; no time or money saved is estimated.
