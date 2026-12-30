# Analytics & Growth (PROMPT 39)

First-party, consent-based measurement of how visitors find the site, what they look at and which of those visits end in a stored quote request, booking or message. It extends the existing business analytics (PROMPT 32): four more sections in the same administration screen, the same periods, permissions, CSV export and rate limits. There is no third-party script, external service, new database or AI in it.

**It is off by default.** Nothing is collected until the owner both builds the website with `VITE_ANALYTICS_ENDPOINT=first-party` and starts the server with `ANALYTICS_COLLECTION=true`, and then only for visitors who agree on the consent question.

| Document | What it answers |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | What was already there, what was added, how an event travels, the tables, the limits and the measured query times |
| [EVENT_CATALOG.md](EVENT_CATALOG.md) | Every event, the values it may carry and where the site sends it |
| [METRIC_DEFINITIONS.md](METRIC_DEFINITIONS.md) | Every figure, funnel stage, attribution rule and observation rule, with its limits |
| [PRIVACY.md](PRIVACY.md) | What is stored and what never is, consent, retention, who can read it |
| [TEST_RESULTS.md](TEST_RESULTS.md) | The commands that were run and what they showed, and what was not verified |
| [LAUNCH_CHECKLIST.md](LAUNCH_CHECKLIST.md) | What has to be done and decided before switching it on in production |

## Switching it on

| Where | Setting | Default |
| --- | --- | --- |
| Server | `ANALYTICS_COLLECTION=true` | `false` |
| Server | `ANALYTICS_RETENTION_DAYS` (7–730) | `180` |
| Server | `ANALYTICS_DAILY_EVENT_LIMIT` (100–20000) | `2000` |
| Website build | `VITE_ANALYTICS_ENDPOINT=first-party` | empty (nothing measured or asked) |
| Website build | `VITE_API_URL` (the backend's origin, or `/`) | empty (without a backend there is no collector) |

The four sections are in the administration under **Business analytics**: *Acquisition*, *Engagement*, *Visitor funnels*, *Observations*. They need the `requests:read` permission.

## What it does not do

* It does not count visitors who decline, who have not answered, whose browser asks not to be tracked (Global Privacy Control, Do Not Track), or people signed in to the administration or the client portal. **The figures are never total visitor numbers.**
* It does not recognise people. A "visit" is one browser tab; a person on two devices, or in two tabs, is two visits.
* It does not attribute revenue. An accepted quotation is not revenue, and the existing analytics have no payment data.
* It does not measure what happens inside the project demos or the design playground.
* It has no live view, no per-visitor timeline, and no export of single events.
