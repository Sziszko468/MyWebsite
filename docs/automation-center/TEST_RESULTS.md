# Test results

Branch `feature/automation-center`, base `ee2336a` (`feature/marketing-conversion`). Windows 11 laptop, Node with `node:sqlite`, system Chrome through Playwright. **Development
verification only**: throw-away databases, the `file` e-mail provider, no deployment, no real customer, no external service, no model call.

## Automated checks (commands actually run, on the final code)

| Command | Result |
| --- | --- |
| `npx vitest run` (the whole suite, alone) | **192 files, 4205 / 4205 passed** (112.5 s, after PROMPT 41.1; PROMPT 40 ended at 190 files, 4130 tests) |
| `npx vitest run server/test/automationCenter.test.ts` | 43 / 43 (39 + the four of PROMPT 41.1, below) — the registry (closed list, effects per class, nothing that must never be automated, strict settings, canonical configuration hash, lifecycle moves), schedules (daily / weekly in the business time zone across summer time, latest slot, missed slots counted), what a run may keep (redaction), the API (administrators only, strict drafts, one run per idempotency key, preview without counting, stale-version refusal, pause / resume / switch off / cancel, append-only history, one run at a time and interrupted runs, no recursion, time limit, pause after three failures, lost role or disabled owner, approval bound to version and configuration, paging and filters, the analytics counts), the analytics before the first automation, scheduled evaluation (once per slot, nothing before switching on, at most two attempts, editor refused, audit line), the proposal type with PROMPT 33 switched on, migration 0021 on an existing and a fresh database |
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

**Found, not changed (it is not about retrying interrupted runs):** when an automation's slot is due while a run of the same automation is still going (a manual run younger than ten minutes), `evaluateDue` stops with `409 already_running` for the whole evaluation: the automations after it in the list are not looked at in that evaluation and the evaluation time is not stored. The daily maintenance catches it and reports the evaluation as failed. Checked once with a throw-away test (deleted).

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
