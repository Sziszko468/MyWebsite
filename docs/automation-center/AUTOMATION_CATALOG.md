# Automation catalogue

The list is closed and lives in code (`server/src/modules/automation/registry.ts`). An administrator picks a type and its few settings; nothing typed can become a query, a
script or an instruction. Every type reads through a rule that already exists in the administration.

**Execution classes**

- **Read and report** (`read_only`, low risk): reads, stores a redacted report of what it found. Changes nothing. Switching it on needs no separate approval.
- **Prepare proposals** (`proposal`, needs approval): creates PROMPT 33 proposals; each one is carried out only after a person approves it on the existing Automation page. The
  automation itself runs only while an administrator's approval of its exact version and configuration fingerprint holds.

There is no class that carries out an action on its own.

## A. Business records (the analytics alert rules, PROMPT 32)

| Type | Reads | Permission | Settings |
| --- | --- | --- | --- |
| `quotes_awaiting_decision` | alerts `request_not_reviewed` (new for more than two days), `quotation_waiting_long` (unanswered two weeks, or past validity) | `requests:read` | none |
| `consultations_attention` | alert `consultation_requires_attention` (within three days, not confirmed) | `requests:read` | none |
| `unanswered_conversations` | alert `unanswered_customer_message` (customer wrote last, more than two days ago) | `clients:read` | none |
| `project_schedule_risks` | alerts `overdue_milestone`, `blocked_task`, `project_on_hold` | `clients:read` | none |
| `customer_approvals_waiting` | alert `pending_customer_approval` (a deliverable waiting more than a week) | `clients:read` | none |

## B. First-party visit analytics (PROMPT 39, 40); need visit measurement switched on

| Type | What it does | Permission | Settings |
| --- | --- | --- | --- |
| `conversion_change` | Compares the share of visits that sent something in the latest N full days with the N days before. Reports only when both windows have at least 100 visits, at least 5 submissions in one of them, a difference of at least 3 submissions and a relative change of at least 50 %. Otherwise "not enough data" or "nothing found", with the counts. | `requests:read` | window 7, 14 or 30 days |
| `measurement_gaps` | Reports when no measured visit arrived for N days, and starting points nobody saw in the last 30 days (judged only with at least 100 visits). | `requests:read` | silent days 1–30 (default 3) |
| `growth_observations` | Lists the observation rules (PROMPT 39) that held in the last 30 days, with their sample. | `requests:read` | none |

When measurement is off the run completes with outcome "unavailable" and the reason `collection_off`; it never reports a zero for missing data.

## C. Reminders for the administrator

| Type | Reads | Permission | Settings |
| --- | --- | --- | --- |
| `upcoming_deadlines` | milestones and tasks of active projects due in the next N days | `clients:read` | days 1–30 (default 7) |
| `overdue_tasks` | open tasks of active projects past their due date | `clients:read` | none |
| `pending_approvals` | PROMPT 33 proposals and automations waiting for approval | `system:read` | none |
| `failed_jobs` | e-mails that failed, bounced or were complained about (counts per kind, never addresses), failed automation runs, failed proposals, in the last N days | `system:read` | days 1–30 (default 7) |
| `maintenance_reminders` | retention not set, e-mail not configured or paused, no owner address, backups off, scheduled automations not checked for two days | `system:read` | none |

## D. Proposals for a person

| Type | What it does | Permission | Settings |
| --- | --- | --- | --- |
| `stale_request_triage` | Finds quote requests still "new" after N days with no open proposal, and creates up to M PROMPT 33 proposals to set their internal status to "under review". A preview lists them without creating anything. Needs `AI_AUTOMATION_ENABLED=true` (the same switch as PROMPT 33); otherwise real runs are skipped with `ai_automation_off`. No model is called: the proposal is written by code. | `requests:write` | older than 2–30 days (default 3), at most 1–10 proposals a run (default 5) |

The proposal changes only the internal triage status; the customer does not see it and no e-mail is sent (PROMPT 33 rules).

## Never automated (`UNSUPPORTED`)

`customer_messages`, `quotation_decisions`, `prices_and_money`, `refunds_and_payments`, `deleting_data`, `roles_and_permissions`, `publishing_content`, `production_settings`,
`external_calls`, `ai_generated_drafts`. These are listed on the "What it can do" tab with the reason. Tests check that every registered type has only the effect its class
allows (`report` or `proposal`), that no type is named after a forbidden effect, and that the proposal type creates `quote_request.triage_status` proposals that change no
request and send nothing until a person approves them. In code, `stale_request_triage` is the only check that calls `createProposal`, and only with that action type.

## What a run keeps

Codes, counts, public references (for example `Q-…`, `T-…`, `RUN-…`), dates, severity and administration paths; at most 50 items. Never a name, an e-mail address, a message,
a note or free text (`redact.ts`).
