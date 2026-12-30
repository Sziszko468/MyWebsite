# Architecture

## Pages: one page per situation, never two for one

| Starting point | Page | Status |
| --- | --- | --- |
| Web development ("I need a website") | `/services/website` | existed: the website service's page; gained links to its packages and "Rather talk first?" |
| Custom digital experiences | `/services/digital-experiences` | new |
| E-commerce and business platforms | `/services/business-platforms` | new |
| Full Experience | `/services/full-experience` | existed; gained the phone bar |
| Maintenance and ongoing support | `/services/maintenance` | new |

A page of its own was made only where no page answered the situation. "Web development" and "Full Experience" already had one, so a second page would only compete with it in search results and say the same thing twice. The three new pages sit beside the service pages under `/services`, keep the header's *Services* item active, are in the page registry (`src/routes/pages.ts`, ids `solution-<id>`), every language, indexable, prerendered and in the sitemap, with their own title and description (`src/content/shop/meta.ts`), canonical address and language alternates from the shared head builder. Their slugs cannot be a service's, a package's or one of the shop's pages (a test says so).

## Content model (CMS-compatible, no second CMS)

| File | Holds |
| --- | --- |
| `src/content/solutions.ts` | Ids only: the five starting points and where each leads; for each page of its own: the main and the second workflow, whose deliverables it lists, its services, packages, projects, Lab experiences, questions, and where it sends a visitor it does not fit |
| `src/content/shop/solutions.ts` | The words, in three languages, as part of the shop's texts: editable in the administration under *Website texts* (`server/seed/texts.manifest.json`, regenerated with `npm run catalog:seed-export`) |
| `src/i18n/locales/*.ts` (`cta.*`, `home.build.open`) | The few words used outside the shop (project page, Work page, Lab, home page), so those pages do not load the shop's texts; editable the same way |
| `src/content/services/projectRelations.ts` | Which projects each service page names as its work, as ids, so a project page can link back without loading the services' texts; a test keeps it equal to `content/services/detail.ts` |

Everything a page shows besides its own few sentences comes from existing records: service details, packages, the process, the FAQ, the projects, the Lab. When the administration changes those, the pages follow.

## Components

| File | What |
| --- | --- |
| `src/pages/SolutionPage.tsx` (+ `.module.scss`) | The page: it reuses the service page's band styles, so the family looks and behaves the same |
| `src/components/conversion/Conversion.tsx` | `TalkFirst`, `PackageLinks`, `ServiceLinks`, `TrustFacts`, `StartingPoints` (shop pages only: they read the shop's texts) |
| `src/components/conversion/ProjectServices.tsx` | A project page's "This project shows work like:" strip (dictionary words only) |
| `src/components/conversion/start.ts` | What a starting point's button does: the builder with the need (and the suggested package) in the cart, opened at its next question, exactly as a service page's "Request a quote" does; or the FULL EXPERIENCE form |
| `src/components/conversion/facts.ts`, `relations.ts` | The rules: which facts are true now, which services a project shows |
| `src/components/home/FinalCta.tsx` | The Racing Red closing band gained three optional properties: the measurement name, an action before navigating, and a row of further ways on (on a plate of the band's red so the lines never cross its words) |

The suggested package is set without reporting a `package_selected` event, so a click on a starting point's button never counts as interest in a package the visitor did not choose.

**Facts, only while true.** "Prices come in a quote" is shown only while every package and add-on is priced in the quote (the catalogue can publish a price; the sentence then disappears). "You decide on the quote" only when a backend exists. The other two ("Asking is not ordering", "Real work, labelled") describe what the code does everywhere.

## Measurement and the administration

* Events: the existing typed `cta_clicked` (with the page it happened on) and `page_viewed`; eleven new names in `CTA_IDS` (`src/analytics/events.ts` and `server/src/modules/analytics/visitorModel.ts`, held together by `server/test/growthContract.test.ts`). No new event type was needed. Consent, privacy signals, private pages and the demo/playground exclusion are the PROMPT 39 rules, unchanged.
* `server/src/modules/analytics/landings.ts`: the "Landing pages" section; registered in the existing service, permission `requests:read`, period and visit-language filters, CSV export, unavailable-not-zero coverage, all from PROMPT 32/39. It reads indexed events by name and hour and the visits' own stage flags.
* Admin: the tab, its words in three languages (`src/admin/i18n/analytics.ts`), percent units, translated entry kinds and button names.

## Experiments: not built

A privacy-conscious A/B framework was considered and left out:

1. **Assignment would exist only for consenting visitors.** The only identifier is the consent-gated visit id; without consent every visitor would see the control, so the variants would be compared on a self-selected subset and the control would be over-represented.
2. **The volume is too small to conclude anything.** A portfolio site's consenting visits per variant would take months to reach a sample where a difference means anything, and the brief forbids claiming significance without it.
3. **It would add a second source of truth for the words** (variants beside the editable texts) and a switch that could show the owner's unapproved copy to visitors.

The site therefore shows every visitor the same page (the "Landing pages" section says so in its limitations). If real traffic later justifies it, the place to start is a server-side switch per page, assigned from the visit id, exposure recorded as an event, and the existing observation rules' minimum samples.

## Size and loading

The three pages are one lazily loaded chunk; the project, Work, Lab and home pages load no shop texts (their few new words are in the main dictionary). Nothing on these pages loads late or pops up, so they cause no layout shift beyond what the existing bands do.
