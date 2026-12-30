# Architecture

## What the audit found

| Area | Before this work | Used as |
| --- | --- | --- |
| Browser events | `track()` with a typed list of events, a `sanitize` step that keeps only ids, counts and yes/no, private pages cut from the path, no event without consent | Kept; seven events added |
| Destinations | An optional external `https` address (`VITE_ANALYTICS_ENDPOINT`) | Kept unchanged; `first-party` is a new second choice |
| Consent | Banner, footer "Measurement settings", Global Privacy Control / Do Not Track, `cc-consent-v1` | Kept; the question and the privacy notice have wording for the site's own collector |
| Storage | No visitor data on the server. SQLite with numbered migrations, daily maintenance, retention setting | One additive migration (`0020`), a purge in the maintenance task |
| Business analytics | Nine sections computed on request from business records; periods in the business time zone; `unavailable` instead of zero; money per currency; CSV; permissions; rate limit | Four sections added to the same service, model, screen and export |
| Quote, booking, contact | Server-side validation, duplicate protection, rate limits | After a record is stored the server notes the submission; nothing else changed |
| Demos | Tests forbid analytics code in them; they promise that nothing is saved or sent | Left alone: a demo is only counted as a page view of `/work/<project>/demo` |

## How an event travels

```
page ─ track() ─ consent? public page? ─ sanitize ─ collector (src/analytics/firstParty.ts)
          │ batched 0.8 s, same event within 1 s dropped, sendBeacon when the page closes
          ▼
POST /api/analytics/events   (text/plain, 16 KB, ≤ 20 events, 120 requests a minute per address)
          │ off / privacy signal / administrator or customer cookie → 204, nothing stored
          │ every event checked against the server's closed list (visitorModel.ts); private page → dropped
          ▼
analytics_visits + analytics_events   (≤ 200 events per visit, ≤ daily ceiling, hour precision)

forms (quote, booking, contact) ─ add { measurement: { v:1, visit } } only with consent, only to this site's own backend
          ▼ after the record is saved, never for a duplicate, failures swallowed and logged
analytics_events (name *_received, source "server") + lead_attribution (next to the record, no visit id)
          ▼
GET /api/admin/analytics?section=acquisition|engagement|conversion|insights   (read-only aggregates)
```

Failure behaviour: the collector never retries or queues for later, and ignores every error. A form never waits for it. If the measurement tables were missing or the insert failed, the request or booking is still stored and answered as usual (covered by a test that drops the tables).

## Code map

| File | Holds |
| --- | --- |
| `server/src/db/migrations/0020_analytics_growth.sql` | The three tables |
| `server/src/modules/analytics/visitorModel.ts` | The closed event list, page and campaign rules, the funnel stage rule (`stageFlags`) |
| `server/src/modules/analytics/collect.ts` | Receiving, limits, submissions, retention |
| `server/src/modules/analytics/growth.ts` | Coverage, acquisition, engagement, funnels |
| `server/src/modules/analytics/insights.ts` | The five observation rules |
| `src/analytics/{attribution,visit,firstParty,clicks}.ts` | The browser side |
| `src/components/Consent/Measurement.tsx` | Page views and marked clicks (one delegated listener) |
| `src/forms/useFormStart.ts` | "The first thing typed or chosen in a form" |
| `src/admin/analytics/`, `src/admin/pages/AnalyticsPage.tsx` | The screen (shared with PROMPT 32) |

## The tables, and why each exists

| Table | Why | Rows removed |
| --- | --- | --- |
| `analytics_visits` | One row per measured tab: when it began, language, landing page, how it arrived (last and first touch), whether the browser had been before, and **eight yes/no stage flags** | Older than the retention period, by start hour |
| `analytics_events` | One row per event: visit, random event id (so a repeat is stored once), name, public page, the few allowed values, source, hour, the visit's language | With the retention period, and with their visit |
| `lead_attribution` | How the sender of a stored request, booking or message arrived. Exactly one of the three record ids; **no visit id** | With the retention period, and with the record (cascade) |

The stage flags and the repeated `language` exist for speed: without them a report over several months had to read every event and look its visit up (see below). Both are written by the server from the same data, in the same transaction as the event.

**Migration 0020 is additive**, but as with every migration here an older build refuses to start on a database that has it: going back means restoring the backup taken before the upgrade.

## Bounds

| What | Limit |
| --- | --- |
| One request | 16 KB, 20 events |
| One visit | 200 events from the browser |
| One UTC day | `ANALYTICS_DAILY_EVENT_LIMIT` events (default 2000); later ones are ignored. Server-recorded submissions are bounded by the forms' own limits instead |
| One address | 120 collection requests a minute |
| Age | `ANALYTICS_RETENTION_DAYS` (default 180), purged by the daily maintenance and once a day while events arrive |
| A report | 50 rows per table, 50 observations per rule; the section says when rows were left out |

At the default ceiling and retention the tables hold at most about 360,000 browser events.

## Query times (synthetic data)

`node --disable-warning=ExperimentalWarning tools/audit/measure-growth.mjs 5000,50000,126000,315000 --runs=5 --dir=<scratch folder>` on the development machine (Windows laptop), file database, median of five, milliseconds. The data is generated, not real; a server's disk and processor differ.

| Visits / events over 180 days | Longest section, 30 days | Longest section, 180 days |
| --- | --: | --: |
| 5,000 / 14,000 | 54 | 83 |
| 50,000 / 143,000 | 225 | 946 |
| **126,000 / 360,000** (the default ceiling, full for 180 days) | **463** | **2,464** |
| 315,000 / 902,000 (a ceiling of 5000, full for 180 days) | 1,241 | 6,415 |

**This matters because the database library is synchronous:** while one report is computed the server answers nothing else. The first version of these queries took up to 12 s on the largest set; keeping the stage flags on the visit, adding up visits inside the database, keeping the language on the event and rewriting the project rule brought it to the figures above. The default ceiling was lowered from 5000 to 2000 events a day for the same reason. For the traffic a portfolio site is likely to have, the first or second row applies. Raising the ceiling is possible (up to 20000) and makes the worst case proportionally slower; if real volume ever approaches it, the next step would be daily summary tables or a worker thread, neither of which is built.

## Not built

No summary or cache tables, no background worker, no sampling, no cross-device identity, no server-side referrer or user-agent parsing, no bot filtering beyond the consent click that a bot would have to make, and no assistant tool over the visitor sections.
