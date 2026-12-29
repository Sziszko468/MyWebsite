# Automation Center (PROMPT 41)

The Automation Center is the administration's screen for **automations**: a fixed list of checks and reminders the server runs for the owner, plus one automation that *prepares
proposals* for a person to approve. It lives at `/admin/automation-center` and in the API under `/api/admin/automation-center`.

It is built on what already exists, not next to it:

| Need | What it uses |
| --- | --- |
| Business checks | the analytics alert rules (PROMPT 32, `server/src/modules/analytics/alerts.ts`) |
| Visitor checks | the first-party analytics sections and observation rules (PROMPT 39 and 40) |
| Reminders | the project tasks and milestones (PROMPT 26), the e-mail delivery log, the PROMPT 33 proposals |
| Anything that would change data | a PROMPT 33 proposal (`ai_actions`), approved one by one on the existing Automation page |
| Timing | the existing daily maintenance (`runMaintenance`), plus an administrator's "Check what is due now" |
| History | its own append-only `automation_events` table, mirrored into the existing `audit_log` |
| Figures | a new `automation` section of the existing business analytics |

**What it is not.** It is not a scheduler process, a job queue, a rule engine or a workflow builder. No automation writes to a customer, changes money, deletes data, changes
roles or settings, publishes content or calls an external service. No model is called by the Automation Center.

## Documents

- [ARCHITECTURE.md](ARCHITECTURE.md): modules, tables, the run pipeline, the screens.
- [AUTOMATION_CATALOG.md](AUTOMATION_CATALOG.md): every type, what it reads, its settings, its risk class; and what is never automated.
- [TRIGGER_AND_EXECUTION_MODEL.md](TRIGGER_AND_EXECUTION_MODEL.md): which triggers work, how a schedule is evaluated, idempotency, retries, time limits, concurrency, recursion.
- [PERMISSIONS_AND_APPROVALS.md](PERMISSIONS_AND_APPROVALS.md): roles, the approval bound to a version and fingerprint, the life cycle.
- [SECURITY.md](SECURITY.md): validation, redaction, audit, what cannot happen and why.
- [TEST_RESULTS.md](TEST_RESULTS.md): what was run and what it showed, and what was not verified.
- [LAUNCH_CHECKLIST.md](LAUNCH_CHECKLIST.md): what the owner decides or does before relying on it.
- [RELEASE_READINESS.md](RELEASE_READINESS.md): whether it can be deployed and recovered: findings, compatibility matrix, backup and restore, deployment and recovery sequences.
- [INTEGRATION_PLAN.md](INTEGRATION_PLAN.md): how to integrate it with the production line and deploy it: branches, migrations, conflicts, steps, recovery (a plan, not executed).

## Where the code is

- Server: `server/src/modules/automation/` (`registry.ts`, `schedule.ts`, `checks.ts`, `redact.ts`, `store.ts`, `lifecycle.ts`, `engine.ts`, `lock.ts`, `views.ts`, `routes.ts`),
  `server/src/modules/analytics/automation.ts`, migrations `server/src/db/migrations/0021_automation_center.sql`, `0022_automation_pending_slots.sql` and `0023_automation_evaluation_lock.sql`. Wired in `server/src/app.ts` and
  `server/src/modules/system/maintenance.ts`; `server/src/modules/ai/automation/lifecycle.ts` accepts `origin: 'automation'` for proposals.
- Admin: `src/admin/pages/AutomationCenterPage.tsx`, `AutomationEditPage.tsx`, `AutomationCenterDetailPage.tsx`, `AutomationRunPage.tsx`, `src/admin/automationCenter/`,
  `src/admin/api/automationCenter.ts`, `src/admin/i18n/automationCenter.ts` (Hungarian, English, Dutch), `src/admin/styles/automationCenter.module.scss`.
- Tests: `server/test/automationCenter.test.ts`, `server/test/automationLock.test.ts` (the evaluation lock, with two contexts on one file and a real second process), `server/test/automationKit.ts`, `src/admin/automationCenter/automationCenter.test.ts`; browser:
  `tools/e2e/automation-center-journey.cjs`, `tools/audit/audit-automation-center.cjs`.
