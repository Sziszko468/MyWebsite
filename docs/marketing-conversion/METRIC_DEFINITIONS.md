# Metric definitions

All figures come from the first-party, consent-based measurement of PROMPT 39 and inherit its rules and limits ([../analytics-growth/METRIC_DEFINITIONS.md](../analytics-growth/METRIC_DEFINITIONS.md)): consenting visitors only, no signed-in administrators or customers, no private pages, times to the hour, unavailable periods never shown as zero, period and visit language as the only filters. **A button use is a click, never a lead. A request, booking or message counts as sent only when the server stored it** (`quote_received`, `booking_received`, `contact_received`).

## The new calls to action

Every marked button sends `cta_clicked` with its name; the event also carries the page it was used on. Names are a closed list, checked on the server.

| Name | Where | Leads to |
| --- | --- | --- |
| `solution-primary` | A starting point's page: the hero's main button and the phone bar | The request builder (need and package chosen) or the FULL EXPERIENCE form |
| `solution-alternative` | A starting point's hero: the second way | The other of the two |
| `next-quote` / `next-full-experience` | A starting point's closing band | The request builder / the FULL EXPERIENCE form |
| `next-consultation` | "Rather talk first?" on starting points, service and package pages (only while booking is open) | `/consultation` |
| `next-contact` | "Rather talk first?"; the Work page's closing band | `/contact` |
| `starting-point` | The services page's five starting points, "Not quite this?", related services, the Work page's closing band | The starting point's page, a service page, `/services` |
| `package-link` | A service's or starting point's package cards | A package page |
| `project-service` | A project page's "This project shows work like:" strip | A service page |
| `lab-experiences` | The Lab's closing band | `/services/digital-experiences` |
| `build-service` | The home page's "What I build" blocks | A service page |

Existing names keep their meaning; the package page's and FULL EXPERIENCE's phone bars reuse `package-quote` and `full-experience-start`.

## The "Landing pages" section (`section=landings`)

The **landing pages** are the five starting points' pages: `/services/website`, `/services/digital-experiences`, `/services/business-platforms`, `/services/full-experience`, `/services/maintenance`.

| Figure | Definition | Source |
| --- | --- | --- |
| Visits that saw a starting point | Distinct visits with a `page_viewed` of one of the five pages in the period. A visit that saw two counts once | visit events |
| Visits that began on one | Visits that began in the period whose first page was one of the five | visits |
| Visits that used a button on one | Distinct visits with a `cta_clicked` on one of the five pages | visit events |
| Of them, began a form | Of the visits that saw one, those that began a quote or booking form (or sent one) **at any time in the visit** | visit events + the visits' stage flags |
| Of them, sent something | Of the visits that saw one, those with a server-stored quote request, booking or message at any time in the visit | the same |
| Share that sent something | The two figures above divided; unavailable when no visit saw one | derived |

| Table | Rows and columns |
| --- | --- |
| Starting points | One row per page, always all five (a covered period with no views is a counted zero, its share empty): visits that began there, visits that viewed it, views, visits that used a button on it, of its visits those that began a form and those that sent something, and that share |
| Buttons by page | Every marked button with the page it was used on: uses and distinct visits, most used first (at most 50 rows) |
| How far visits get, by where they began | Visits grouped by the kind of their first page (home, a starting point, services and packages, work and projects, the Lab, contact and consultation, other): visits, those that did something, began a form, sent something |

**Limits, said on the screen:** "began a form" and "sent" count at any time in the visit, not only after the page; a visit is a browser tab, not a person; small numbers are not a trend; no variants are tested; no revenue is credited.

## The requested measurements, and where they are

| Requested | Answered by |
| --- | --- |
| Landing page engagement | *Landing pages*: the figures and the "Starting points" table |
| CTA usage | *Landing pages*: "Buttons by page" (every marked button on every page); *Engagement*: "Main button uses" |
| Service discovery | *Engagement*: services viewed; *Landing pages*: `starting-point`, `build-service`, `project-service` uses |
| Package selection | *Engagement*: package interest (page views, selections, comparison choices, finder suggestions); `package-link` uses. A starting point's suggested package is not counted as a selection |
| Quote builder entry and completion | *Engagement*: visits that opened a request builder; *Visitor funnels*: the quote funnel's "started" and "submitted" stages |
| Consultation booking | *Visitor funnels*: the consultation funnel; `next-consultation` uses |
| Confirmed submissions | *Visitor funnels*: quote requests, bookings and messages recorded (the server's own record) |
| Campaign-to-lead attribution | *Acquisition*: campaigns with the requests made and the qualified ones (PROMPT 39) |

## Double counting

* A visit is counted once per figure, whatever number of pages or buttons it used.
* A repeated click within a second is one event (the collector), and a repeated event id is stored once (the server).
* A form submission counts once, from the server's record; a repeated submission is not counted again.
* The suggested package of a starting point's button is not a `package_selected`.
