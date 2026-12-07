# Test results

Branch `feature/analytics-growth`, base `7d60581` (`feature/advanced-motion-visuals`). Windows 11 laptop, Node with `node:sqlite`, system Chrome through Playwright. **Development verification only**: throw-away databases, SYNTHETIC visits labelled as such, the `file` e-mail provider, no deployment, no real traffic, no external service.

## Automated checks (commands actually run)

| Command | Result |
| --- | --- |
| `npx vitest run server/test/growth src/analytics/firstParty.test.ts` | 5 files, **65 / 65** (ingest 15, forms 7, sections 22, contract 5, browser collector 16) |
| `npx vitest run server/test/growth server/test/analytics.test.ts server/test/security` | 6 files, **113 / 113** |
| `npx vitest run src/analytics src/admin/analytics src/content/privacy.test.ts src/components` | 38 files, **804 / 804** |
| Mutation check (scratch script: 8 deliberate faults in `collect.ts`, `growth.ts`, `insights.ts`, files restored byte for byte, checked with `sha1sum -c`) | **8 / 8 caught** (3 survived the first round; the tests in *what a visit did is kept on the visit* were added for them) |
| `npx vitest run` (the whole suite, alone) | **187 files, 4076 / 4076 passed** (133.5 s). No existing test failed; the earlier full run's one failure (the static SQL rule, in this work's own code) was fixed before |
| `npx tsc -b` | exit 0 |
| `npx oxlint` | exit 0, no findings |
| `npm run i18n` | OK — 4983 texts × 3 languages, 0 errors, 0 warnings, Hunspell HU / EN / NL 0 words not found |
| `npm run build` (no build variables) | exit 0 — `i18n:check` OK, 121 pages prerendered |
| `npm run check:seo` | OK — 122 files, 91 indexable, 31 noindex; sitemap, hreflang, canonicals, structured data and headers verified |
| Secret scan of `dist` (Anthropic key, private key, AWS key patterns) | nothing found |

### What the tests cover

* **Schema and abuse** (`growthIngest`): unknown event, missing / extra / wrong value, free text, an e-mail address or a token in a value, body over 16 KB, more than 20 events, malformed JSON, a private page, a page outside the site (`/other`), the same event id twice, the 200-per-visit and the daily ceiling, retention purge, configuration bounds, collection off, Global Privacy Control, Do Not Track, an administrator's and a customer's cookie (all `204`, nothing stored), another website's page refused (`403`), the rate limit.
* **Forms** (`growthForms`): a quote request, booking and message with measurement record one server event and one attribution row; a repeated submission records nothing more; without measurement, or excluded, nothing; with the measurement tables **dropped** the request is still stored and answered `201`; nothing private reaches the tables; erasing a person's address (the existing erasure) removes the arrival kept with their records.
* **Sections** (`growthSections`): every figure against known input; funnels by furthest stage; first and last touch; campaigns with qualified records (a quotation sent after the fact turns a request qualified); unavailable periods (`before_collection`, `older_than_retention`, `no_data_yet`, `collection_off`) never zero; a real zero; previous-period comparison only when covered; business time zone; language filter; the stage flags accumulate across requests; grouped visits are counted once each; the project rule counts only clicks on that project's page; observation thresholds and minimum samples; permission `requests:read`; no visit id, name, reference or e-mail in the answer or the CSV; every word the server can send exists in all three languages.
* **Contract** (`growthContract`): the browser's and the server's event lists, call-to-action ids, contact channels and forms are the same; every event as the website sends it is accepted; campaign words are kept and dropped alike; every public page of the website is stored as itself and no private one. (That the demos hold no measurement is the existing `demos` test, unchanged.)
* **Browser** (`firstParty.test`): nothing without consent; private pages never sent; repeats within 1 s dropped; batching and `sendBeacon`; `204` stops measurement on forms; withdrawal removes both stored items; campaign words, referrer host only, first touch window, returning only on another day.

## Browser journeys and audits

| Command | Result |
| --- | --- |
| `tools/e2e/growth-journey.cjs` (first-party build, fresh scratch server, `ANALYTICS_COLLECTION=true RATE_LIMITS=false`) | **17 / 17** on the final code (before: 15 / 17 and 16 / 17, both failures in the script: beacon bodies are not visible to the test, and the global rate limit from one address) |
| `tools/e2e/analytics-journey.cjs` (PROMPT 32's journey; tab list and the End key updated for the four new tabs) | **16 / 16**, three runs in a row (two runs before had one timing failure each in steps this work does not touch; both waits were fixed in the script, see below) |
| `tools/audit/audit-analytics.cjs` (all 13 sections × 1440 / 1024 / 768 / 390 / 320 × dark / light × hu / en / nl) | **390 views, 0 findings** (the first run reported 90 "a chart table did not open" in the visitor sections, an audit selector problem, and a second, shorter run ended in 401s because the laptop slept for ten days and the session expired) |
| Consent question and privacy notice (scratch script: axe-core WCAG 2.2 A/AA + best practice with the real CSP, the layout check of `tools/audit/lib.cjs`, answering with the keyboard; 3 languages × 2 themes × 4 widths × home, privacy, contact) | 72 views, answered with the keyboard in all 72. First run **104 findings** (the two defects below); after the fix **2**: axe `target-size` "partially obscured" on the footer's *Lab* link at 320 px, only after answering with the keyboard, because tabbing through the page scrolled to the footer and the sticky site header covers the link's top at that position. That is the sticky header's existing behaviour, not something this work changed |
| `tools/audit/measure-growth.mjs` | see [ARCHITECTURE.md](ARCHITECTURE.md#query-times-synthetic-data) |

## Defects found and fixed during verification

| Found by | Defect | Fix |
| --- | --- | --- |
| `measure-growth.mjs` | The visitor sections took up to 12 s at 315,000 synthetic visits; a first rewrite of the project rule took **576 s** on one plan | Stage flags kept on the visit, visits added up in SQL, the visit's language kept on each event, the project rule as one grouped pass; default daily ceiling 5000 → 2000 |
| Mutation check | Tests did not notice grouped visits counted once, or events ignoring the language filter | Three tests added |
| Consent audit | **Pre-existing, visible only with measurement on:** the footer's *Measurement settings* is a `<button>` styled as a link without a background reset, drawn as the browser's grey button (2.93:1 in the dark theme) | `SiteFooter.module.scss`: no background, border or padding |
| Consent audit | **Pre-existing, visible only with measurement on:** the question's *Details in the privacy notice* link was 21 px high | `ConsentBanner.module.scss`: at least 24 px |
| `audit-analytics.cjs` | The audit opened the first `<details>` of a chart; visitor charts have their *About these figures* box first | The audit opens the one that holds the table |
| `analytics-journey.cjs` | Two races: a status note read before the new answer arrived, a list filter read before the list page drew it | Wait for the element |

## Not verified

* No real visitor, real traffic volume, real campaign link, or production server; the query times are from synthetic data on a laptop.
* Only Chrome (Chromium through Playwright); no Safari, Firefox, physical phone or screen reader.
* No legal review of the notice.
* A cross-origin deployment (website and API on different origins) was not run.

Not run this time: `shop4-journey.cjs` and `booking-journey.cjs`. The quote request and the booking were exercised through the real pages by `growth-journey.cjs` (with measurement, without consent, and with the collector aborted, failing and hanging), and by the whole server suite.
