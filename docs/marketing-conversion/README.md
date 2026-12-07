# Marketing & Conversion (PROMPT 40)

How a visitor gets from a first page to a quote request or a consultation: a page for each common situation, links between the work and the offer that were missing, the way on kept in reach on a phone, and the measurement and the administration's report that say what happened. It extends the existing website, shop, CMS wording, analytics (PROMPT 39) and business analytics (PROMPT 32); it adds no second CMS, analytics system, form handler or external service.

| Document | What it answers |
| --- | --- |
| [CONVERSION_JOURNEY.md](CONVERSION_JOURNEY.md) | The journeys before the change, measured, the friction found, what changed and what did not, measured again |
| [ARCHITECTURE.md](ARCHITECTURE.md) | The content model, the components, the pages, where each part lives, and the decisions behind them (including why there is no experiment framework) |
| [METRIC_DEFINITIONS.md](METRIC_DEFINITIONS.md) | Every new call to action, the "Landing pages" section's figures and tables, and how each requested measurement is answered |
| [TEST_RESULTS.md](TEST_RESULTS.md) | The commands that were run and what they showed; what was not verified |
| [LAUNCH_CHECKLIST.md](LAUNCH_CHECKLIST.md) | What the owner has to read, decide or switch on |

## What is new

* **Five starting points** ("I need a website", "Something visual and interactive", "A business platform or an online shop", "A fully custom product", "I already have a website"). Two lead to pages that already existed (the website service, FULL EXPERIENCE); three have a page of their own: `/services/digital-experiences`, `/services/business-platforms`, `/services/maintenance`, in Hungarian, English and Dutch, indexable, prerendered, in the sitemap.
* **Each starting point's page** is built from the shop's real data: the services' and packages' own deliverables (each named and linked to its source), the shared process, the portfolio projects a service already names as its work or the Lab experiences that run on this site, the packages that suit it, four facts the site's code makes true, the shared questions, and a closing band with the main way on, a second one where it fits, and "Rather talk first?".
* **Links that were missing**: the home page's "What I build" blocks open their services; a service page's suited packages open their pages; a project page names the services it shows under its first screen; the Work page and the Lab end with a way on; package pages and FULL EXPERIENCE keep the main button in a phone bar like service pages.
* **Measurement**: eleven new call-to-action names in the existing typed list (browser and server checked against each other); no new event type.
* **Administration**: a "Landing pages" tab in the existing business analytics: the five pages, every marked button by page, and how far visits get by the kind of page they began on.

## What it does not do

* No price, testimonial, client logo, award, result or performance claim (tests refuse them in every language). No pop-up, countdown, artificial urgency or forced interaction: every button leads to a page or workflow that exists, and nothing appears late.
* No A/B experiments (see [ARCHITECTURE.md](ARCHITECTURE.md#experiments-not-built)).
* No revenue figure; a click is never a lead; a request counts as sent only when the server stored it.
* The wording is starting copy: written from what the shop already says, for the owner to read and confirm (it is editable under *Website texts*).
