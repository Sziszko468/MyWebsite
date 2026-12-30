# Metric definitions

On screen every figure, chart and table has an *About these figures* box with its source, the filters it honours and its limits. The CSV carries the same.

## Rules for all four sections

* **Period**: the business analytics' own presets and custom ranges, in the business time zone. A visit belongs to the period in which it **began**; an event to the hour it **arrived**; a request or booking to the date it was **created**.
* **Filters**: period and language only. For these sections "language" means the language the visit began in (for records: the record's language).
* **Unavailable is not zero.** A section answers "not available" with a reason when: nothing is stored and collection is off (`collection_off`) or on (`no_data_yet`); the period ends before the first recorded visit (`before_collection`); collection is off and the period begins after the last recorded visit (`collection_off`); the period is older than the retention period (`older_than_retention`). A zero appears only for a covered period in which nothing happened. A percentage with nothing to divide by is unavailable.
* **Comparison with the previous period** only when measurement and retention cover all of that period.
* **Always limited to**: visitors who agreed; no signed-in administrators or customers; no private pages; times to the hour.

Sources named on screen: *visits* (`analytics_visits`), *visit events* (`analytics_events`), *server submissions* (the server's `*_received` events), *business records* (quote requests, quotations, bookings).

## Acquisition

| Figure | Definition |
| --- | --- |
| Visits | Browser tabs of consenting visitors that sent at least one stored event |
| New / returning visits | Returning: the browser had agreed and visited on an earlier day. It keeps two dates and the first arrival, no identifier. Cleared storage, another browser or a withdrawn consent make a new visit |
| Visits that did something | Share of visits with any stage flag: looked at content (the Work, About, Lab, Command Center or Archive pages, a project, a Lab experience, the Services front page, a service or a package) or at the offer (below); opened the booking page; began a quote or booking form; or sent any form. Beginning the contact form alone does not count |
| Visits that sent something | Visits with a server-recorded quote request, booking or message |
| Visits over time | By the day or month the visit began |
| Tables | Sources (source + medium of this visit) · First arrival (first-touch source + medium) · Referring sites · Landing pages · Campaigns · Campaign content. Columns: visits, visits that did something, visits that began a quote or booking form, visits that sent something |
| Campaigns: requests, qualified | Quote requests and bookings **created in the period** whose attribution carries that campaign, and how many of them are qualified. Counted from records, so they need not belong to the visits in the same row |

## Attribution

* Read once from the first address of a page load: `utm_source`, `utm_medium`, `utm_campaign`, `utm_content` and the referring page's **host name** when it is another site. Nothing else of any address.
* A campaign word is lower-cased, spaces become hyphens, at most 40 characters of `a–z 0–9 . _ ~ -`; a value with a run of 9 or more digits or 24 or more letters and digits is dropped (it may be a telephone number, an address or a token).
* Source: the campaign source; else the referring host; else `direct`. Medium: the campaign medium; else `referral` for a referral; else `none`.
* **Last touch** is how this visit arrived. **First touch** is how the browser first arrived within 90 days of that first agreed visit; after 90 days the next arrival replaces it.
* **Incomplete by nature**: referrers are often not sent, links without campaign words show as direct, an arrival before consent is kept only in memory until the visitor answers on that page load, and another device or browser is unrelated.

## Engagement

| Figure | Definition |
| --- | --- |
| Page views | `page_viewed` events |
| Project views | `project_opened` events |
| Demo page views | `page_viewed` on a `/work/<project>/demo` page |
| Lab experiences opened | `lab_experience_opened` events |
| Visits that saw the package comparison | Distinct visits with `comparison_viewed` |
| Visits that opened a request builder | Distinct visits with `configurator_started` |
| Main button uses / Contact link uses | `cta_clicked` / `contact_link_clicked` events. A click is not a contact |
| Tables | Top pages · Projects (views, visits, uses of a marked button on the project's page, demo views) · Services · Packages (page views, selections, choices in the comparison, finder suggestions) · Add-ons · Lab (opened, visits, visits that touched it) |

Interest is not a request.

## The funnels

A funnel counts **visits**, each by the **furthest stage** it reached; a later stage counts in every earlier one, so the numbers can only fall. A visit counts everything it did at any time, if it began in the period. It is not a funnel of people: someone who looks today and sends a request tomorrow is two visits, the first ending early.

| Stage | Quote funnel | Consultation funnel |
| --- | --- | --- |
| 1 Visits | every visit | every visit |
| 2 Explored | looked at content (above) or the offer | looked at content or the offer |
| 3 Showed interest | the offer: `service_viewed`, `package_viewed`, `comparison_viewed`, `comparison_used`, `package_selected`, `addon_selected`, `recommendation_viewed` | `booking_started`, `consultation_type_viewed` or the page `/consultation` |
| 4 Started | `form_started` quote or full-experience, `summary_viewed` or `configurator_completed` | `booking_slot_selected` or `form_started` booking |
| 5 Submitted | the server saved the quote request | the server saved the booking |

The one implementation of these rules is `stageFlags` (`visitorModel.ts`).

* **Conversion from previous**: stage ÷ the stage before. **Share of visits**: stage ÷ stage 1.
* A started form is not a conversion; a request is not an accepted offer; an accepted quotation is not revenue.

## Submissions and coverage

| Figure | Definition |
| --- | --- |
| Quote requests / Bookings / Contact messages recorded | Server `*_received` events in the period: **consenting visitors only** |
| Quote requests / Bookings with arrival data | Of all records created in the period, the share with a `lead_attribution` row. It shows how much of the real demand the measured figures cover. Rows older than the retention period are gone, so old periods are not comparable |

## Qualified leads

Shown only where records prove it, in a separate table, **not** as a funnel stage (a record cannot be linked to a visit, on purpose).

| Kind | Qualified when |
| --- | --- |
| Quote request | a quotation made from it has been **sent** |
| Consultation booking | it is marked **completed** |

Columns: received, with arrival data, qualified **among those with arrival data**. Recent records can still become qualified. For accepted values and pipeline money use the *Financial pipeline* section; this feature adds no revenue figure.

## Observations

Fixed rules on counts, no model and no estimate. Each shows the base (sample), how many did the next thing, the share, the minimum base and the threshold. Status: **observed** (base ≥ minimum and share below the threshold), **not observed**, or **not enough data** (base below the minimum: nothing else is concluded). The screen words a possible meaning separately from the numbers.

| Rule | Base | Reached | Minimum | Observed below |
| --- | --- | --- | --: | --: |
| Offer viewed, few quote forms | visits that looked at the offer | of them, started a quote form or sent a request | 50 | 5% |
| Quote forms started, few sent | visits at quote stage 4 or 5 | of them, request saved | 20 | 30% |
| Booking started, few made | visits at consultation stage 4 or 5 | of them, booking saved | 20 | 30% |
| Campaign with little engagement (per campaign) | its visits | of them, did something | 30 | 20% |
| Project viewed, little action (per project) | visits that viewed the project | of them, used a marked button on that project's page | 30 | 3% |

The thresholds are choices written in `insights.ts`, not benchmarks. An observation says what happened, never why.
