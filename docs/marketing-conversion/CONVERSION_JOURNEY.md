# Conversion journey

How a visitor gets from a first page to a quote request or a consultation: the state **before** this work (measured, then read in the code), the friction found, what changed, what deliberately did not, and the same measurement **after**.

## How it was measured

`tools/audit/conversion-journeys.cjs` loads each page in Chrome against a built site and a scratch backend (booking opened through the administration), at 390 × 844 and 1440 × 900, and records every link in the page's main content that leads towards a request (a service, a package, the request builder, the FULL EXPERIENCE form, the consultation, the contact page), how many screens down the first one is, whether a phone keeps a bar on screen, and every internal link that does not lead to a page. Breadcrumbs and in-page indexes are ways around, not steps, and are not counted. The **before** build is `feature/analytics-growth` at `88daf17`; the **after** build is this branch; same script, same scratch set-up. Builder, booking and FULL EXPERIENCE steps were counted in the code and walked in `tools/e2e/conversion-journey.cjs`.

## The journeys before

| Journey | Before |
| --- | --- |
| Home → services | Header "Services" (1 click). In the page: the packages band links to `/services#packages`; the four "What I build" blocks describe the services but link nowhere |
| Home → projects | Header "Work", the hero's "projects" button, the selected work band (1 click) |
| Service page → package selection | Choosing a package happens in the page's own "Pricing" band near the end; the packages that suit the service are shown as plain names, **not links**: no way from a service to its package pages |
| Package selection → quote builder | The package page's "Start with …" (hero and end) opens the builder with that package remembered (`?plan=`); 6 short builder steps |
| Full Experience → discovery and request | The page's "Start your project" opens the 8-step configurator (6 owner-editable questions, a description, contact) |
| Project page → contact or consultation | Only at the very **end**: "Let's talk about your project" → `/contact`; no link to the services the project shows, none to the consultation |
| Consultation page → booking | Type → day and time → details → review → confirmation (only while booking is open) |

### Measured before (first step towards a request, in screens from the top)

| Page | Phone (390) | Desktop (1440) | Phone bar |
| --- | --: | --: | :-: |
| Home | 0.5 (contact) | 0.8 (contact) | – |
| A service page | 0.7 | 0.5–0.6 | yes |
| A package page | 0.5 | 0.5 | **no** |
| FULL EXPERIENCE | 0.7 | 0.7 | **no** |
| Work | **none** (4.8 screens long) | **none** | – |
| A project page | **18.8–24.4** (25–26 screens long) | **15.4–17.8** | – |
| Lab | **none** (9.1 screens) | **none** | – |

No internal link led to a missing page.

## Friction found

1. **Project pages were dead ends for most of their length.** The only way towards a request was a contact button at the end of a 20–26-screen page on a phone. The services that a project demonstrates were not named, although the service pages already name these projects as their work.
2. **Service pages did not link to their packages.** "Suggested packages" were plain chips; a visitor deciding between Grow and Build had to go back to the services front page.
3. **No phone bar on package pages and FULL EXPERIENCE.** Service pages keep "Request a quote" in reach on a phone; the package pages (10–11 screens) and FULL EXPERIENCE (11 screens) did not.
4. **The home page's "What I build" blocks were a dead end:** four descriptions of services with no way to the services.
5. **The Work page and the Lab had no way on** besides their own content.
6. **Three common situations had no page:** interactive, motion-rich work (the offer existed in pieces: "Building from your design" and FULL EXPERIENCE's "Animation or 3D effects"); business platforms and online shops (web applications, integrations, Build, and FULL EXPERIENCE's online shop, portal and internal tool); looking after an existing site (Care and the "improve" need). A visitor had to assemble the answer from several pages.
7. **The consultation was offered on the services front page, FULL EXPERIENCE and contact, but not on service, package or project pages.**

Not friction, and kept: the six builder steps (each asks one thing, and the visitor can go back); the eight FULL EXPERIENCE steps (owner-editable questions); the booking steps; the home page's order; the services front page's search and comparison. Nothing was removed to shorten a journey.

## What changed

| Finding | Change |
| --- | --- |
| 1 | A strip under the project's first screen: "This project shows work like: [service] [service]", from the services' own relation; the end band offers the consultation while booking is open |
| 2 | The suggested packages are cards linking to the package pages; the closing band adds "Rather talk first?" |
| 3 | Package pages and FULL EXPERIENCE get the same phone bar as service pages (after the first screen, aside at the closing band) |
| 4 | Each block whose service has a page opens it ("Mobile" has no service page and stays a description) |
| 5 | The Work page ends with "Have a project like these?" → the services, or a message; the Lab's closing band names custom digital experiences |
| 6 | Five starting points on the services page; three new pages built from the shop's data ([ARCHITECTURE.md](ARCHITECTURE.md)) |
| 7 | "Rather talk first?" (consultation while open, contact always) on starting points, service and package pages |

## Measured after

| Page | Phone (390) | Desktop (1440) | Phone bar |
| --- | --: | --: | :-: |
| Home | 0.5 (contact); now also links to three service pages | 0.8 | – |
| A service page | 0.7; kinds of next step 1 → 4 (builder, packages, contact, consultation) | 0.5–0.6 | yes |
| A package page | 0.5; kinds 3 → 5 | 0.5 | **yes** |
| FULL EXPERIENCE | 0.7 | 0.7 | **yes** |
| Digital experiences (new) | 0.5 (FULL EXPERIENCE form) | 0.5 | yes |
| Business platforms (new) | 0.6 (builder) | 0.6 | yes |
| Maintenance (new) | 0.5 (builder) | 0.5 | yes |
| Work | 3.9 (services; 5.4 screens long) | 3.0 | – |
| A project page | **1.9–2.0** (was 18.8–24.4) | **1.4–2.1** (was 15.4–17.8) | – |
| Lab | 7.8 (digital experiences; 9.2 screens) | 5.5 | – |

Still no internal link to a missing page. Pages grew by under a screen except the starting points band on `/services` (+1.7 screens on a phone, +0.8 on a desktop) and the Work page's new closing band.

The first-step distance on the home, service, package and FULL EXPERIENCE pages did not change: they already offered a way on in the first screen. What changed there is what the visitor can reach (packages, the consultation) and that it stays in reach on a phone.

## Still to validate with real visitors

These are structural measurements on a build; whether the changes lead to more requests can only be read from consenting visitors over time (*Business analytics → Landing pages* and *Visitor funnels*), and the volume of a portfolio site will make that slow. No result is claimed.
