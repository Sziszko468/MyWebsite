# Security

## What cannot happen, and why

| Risk | Why it cannot happen |
| --- | --- |
| An automation messages a customer, decides a quotation, touches money, deletes data, changes roles or settings, publishes, calls an external service | No such type exists. The registry is code; each check reads only. The one writing type creates PROMPT 33 proposals of one action (`quote_request.triage_status`) that a person approves one by one. |
| An administrator's input becomes a query, a script or an instruction | The type is chosen from the registry; parameters are checked against the type's spec (exact keys, integer bounds or a fixed choice); unknown keys are refused by field; the label is plain text (control characters and invisible direction overrides removed, at most 80 characters) shown escaped. All SQL is parameterised; every query is bounded. |
| A model is called or money is spent | The Automation Center calls no model. The proposal type writes its proposal in code. `AI_AUTOMATION_ENABLED` must be on for its real runs; nothing calls Anthropic. |
| An approved automation runs a changed configuration | The approval is bound to the version and the sha256 fingerprint; any change withdraws it; every run re-checks it. |
| A run acts with more rights than its owner has now | The owner's account and role are re-read before every run (`owner_missing`, `permission_lost`). |
| The same press runs twice; two runs at once; a run starts a run | Idempotency key unique per automation; a unique partial index allows one running run; a nesting guard refuses a run inside a run. |
| A slow or broken check holds the server | 5-second budget checked between steps; at most 20 runs per evaluation; at most 200 scheduled automations looked at; one evaluation at a time across every process that uses the database (a lease in the database with a token per acquisition, ten minutes, renewed before every run; an evaluation that loses it starts nothing more and never releases another's lock); interrupted runs closed as failed and never re-run; an automation that already has a run going is deferred (nothing written to its runs, not a failure) while the others are still looked at; a deferred slot is noted in the database (at most three per automation, the oldest kept), run once as its first attempt, and dropped if the automation is switched off and on, or changed. |
| A failing automation keeps running | Three failed real runs in a row pause it (by the server, recorded); only a person resumes it. |
| Personal data ends up in the run history | `redact.ts` keeps only codes, counts, public references, dates, severity and administration paths, each in its expected shape; at most 50 items. Failed e-mails are counted per kind, never by address. Provider or exception text is never stored (only a reason code). |
| A stored path becomes a link elsewhere | The server keeps only administration paths of a fixed shape; the screen checks again before making a link (`safePath`). |
| The history is rewritten | `automation_events` is append-only by database triggers; the audit log has every move and every real run. |
| An editor or a visitor uses it | Every route needs an administrator session with CSRF and same origin; reading needs `system:read`, changing `system:write`; tested for each route. |
| A hand-edited address asks for something odd | The screen reads only known values from the address; the server refuses an unknown filter (`422`). |

## Simulated versus real

A **preview** runs the same check with `simulated = 1`: it is labelled "Preview" everywhere, it updates no counter, writes no audit line of a run, creates no proposal (the proposal
type only lists what it *would* propose) and is not counted in the analytics.

## Secrets

The Automation Center stores and shows no secret. Configuration values it reports (e-mail provider configured or not, backups on or off) are reported as yes/no codes, never as
values. The run's duplicate-guard key of a manual press is not shown.

## Analytics accuracy

The `automation` section of the business analytics counts real runs only; a proposal is counted as a proposal, never as a completed action; before the first automation existed
every figure is "unavailable" with its reason, never zero; no time or money saved is estimated.
