# Test results

Branch `feature/marketing-conversion`, base `88daf17` (`feature/analytics-growth`). Windows 11 laptop, Node with `node:sqlite`, system Chrome through Playwright. **Development verification only**: throw-away databases, the `file` e-mail provider, no deployment, no real visitor, no external service.

## Automated checks (commands actually run, on the final code)

| Command | Result |
| --- | --- |
| `npx vitest run` (the whole suite, alone) | **190 files, 4130 / 4130 passed** (120.6 s) |
| `npx vitest run src/content/solutions.test.ts` | 16 / 16 — data references, the relation table equals the services' own, the words' guards (price, percentage, length of time, guarantee, superlative, testimonial, result or speed) in three languages, the buttons' effects |
| `npx vitest run src/pages/SolutionPage.test.ts` | 27 / 27 — the three pages × three languages, every internal link resolves to a registered page in that language, and the links added to existing pages |
| `npx vitest run server/test/landingsSections.test.ts` | 9 / 9 — every figure of the *Landing pages* section against hand-worked input, the language filter, unavailable periods, permission, the words in three languages, the server's list equal to the website's |
| `npx vitest run src/admin/analytics` | 64 / 64 (one new: every share is shown as a percentage) |
| Mutation check (scratch script: 12 deliberate faults in `landings.ts`, `start.ts`, `facts.ts`, `relations.ts`, `Conversion.tsx`; files restored and checked with `sha1sum -c`) | **12 / 12 caught** |
| `npx tsc -b` | exit 0 |
| `npx oxlint` | exit 0 |
| `npm run i18n` | OK — 0 errors, 0 warnings; Hunspell HU / EN / NL: 0 words not found |
| `npm run build` (no build variables) | exit 0 — 130 pages prerendered (121 before: + 3 pages × 3 languages) |
| `npm run check:seo` | OK — 131 files, **100 indexable** (91 before), 31 noindex; sitemap, hreflang reciprocity, canonicals, structured data and headers verified |
| Secret scan of `dist` | nothing found |

Existing tests that had to change, each because the site legitimately has more now: the shop's page list (`src/routes/routes.test.ts`, three paths), the analytics sections' permission map and order (`server/test/analytics.test.ts`, `server/test/growthSections.test.ts`, `src/admin/analytics/analytics.test.ts`: the new section). No assertion was weakened.

## Browser

| Command | Result |
| --- | --- |
| `tools/audit/conversion-journeys.cjs`, before and after (see [CONVERSION_JOURNEY.md](CONVERSION_JOURNEY.md)) | 21 pages × 390 / 1440 on each build; no internal link to a missing page in either |
| `tools/e2e/conversion-journey.cjs` (first-party build, fresh scratch server) | **13 / 13**, twice, the second time on the final build (first run 11 / 13: the script looked for the consent band by its English name on the Hungarian page) |
| `tools/e2e/growth-journey.cjs` (PROMPT 39, regression on the final first-party build) | **17 / 17** |
| `tools/e2e/analytics-journey.cjs` (PROMPT 32, the tab list now has *Landing pages*) | **16 / 16** |
| `tools/audit/audit-analytics.cjs --sections=landings` | **30 views, 0 findings** (5 widths × dark/light × hu/en/nl: layout, axe with the real CSP, every chart's table, no raw key) |
| `tools/audit/audit-i18n.cjs` | 32 pages × 3 languages, **no finding** |
| `tools/audit/audit-a11y.cjs` (axe WCAG 2.2 A/AA + best practice with the real CSP, dark and light, three languages) | First run: **1 finding in this work's code** (the starting points' card numbers, red on a light card, 3.7:1), fixed with the text shade of red. **Final run: 14 pages × 6 = 84 views, 0 violations.** Seven structure notes, all on the home page's existing "two doors" block (an empty overlay link hidden from assistive technology, and "Start a project" leading to `/contact` and to `/contact?for=clients`): **pre-existing**, not touched here |
| `tools/audit/audit-matrix.cjs` (layout: 1440, 1024, 768, 390, 320 × dark/light × three languages) | First run, 13 pages × 30 = 390 loads: no finding on any page this work touched; the only finding is **pre-existing** (the Lab title's hidden full-stop button, 13–15 px wide on phones). The home page was left out of that run (Git Bash turned `/` into a Windows path); **final run with it: home and the four starting points' pages × 30 = 150 loads, no finding** |

## Defects found and fixed during verification

| Found by | Defect | Fix |
| --- | --- | --- |
| Screenshot review | The closing band's lines ran through the new second button and "Rather talk first?"; the outlined button's grey border was weak on red | The row sits on a plate of the band's red; borders in the band are black |
| Screenshot review of the admin | "Share that sent something" was drawn as "100", without a percent sign | Percent unit; a test now requires every `…Share`/`…Rate` figure to be a percentage |
| Code review | The phone bar's `hideOn` lists were new arrays on every render (the bar re-created its observers each time) | Module constants, as on the service page |
| Code review | The consultation link, arriving after the page is drawn, pushed the contact link sideways | It comes last |
| `audit-a11y.cjs` | Card numbers 3.7:1 | `--color-accent-text` |
| `tsc -b` in the build | A server test imported a website file directly (the server project's module resolution refuses it) | Dynamic import, as the other contract tests do |

## Not verified

* No real visitor or traffic: whether the changes lead to more requests is unknown and is not claimed.
* Only Chrome (Chromium via Playwright); no Safari, Firefox, physical phone or screen reader.
* The Hungarian and Dutch words were spell-checked, not read by a native speaker.
* No deployment; the pages' indexing was checked on the build, not in a search engine.
