# Event catalog

The browser's list is `src/analytics/events.ts`; the server's is `server/src/modules/analytics/visitorModel.ts`. `server/test/growthContract.test.ts` fails when they differ. An event with an unknown name, a missing, extra or wrong value is not stored.

**Value kinds.** *id*: lower-case letters, digits and hyphens, at most 60 characters. *list*: one of a fixed set. *count*: a whole number 0–999. *yes/no*. There is no free-text kind.

## Common envelope

```json
{ "v": 1,
  "visit": { "id": "<32 hex>", "language": "hu|en|nl", "landing": "/path", "returning": false,
             "touch": { "source": "", "medium": "", "campaign": null, "content": null, "referrer": null },
             "first": { "…same shape…": "" } },
  "events": [ { "id": "<16–32 hex>", "name": "…", "page": "/path", "props": {} } ] }
```

`page` is the path without language, query or fragment. A private page (`/quote/…`, `/request/…`, `/client-portal…`, `/consultation/booking…`, `/work/preview…`) is neither sent nor stored. A path outside the site's own page roots is stored as `/other`.

## Browser events

| Event | Values | Sent when |
| --- | --- | --- |
| `page_viewed` | – | A page is shown, and on the page being looked at when the visitor agrees (new) |
| `language_selected` | `language`: list | Another language is chosen in the language switcher (new) |
| `shop_opened` | – | The Services front page is opened |
| `service_viewed` | `service`: id | A service page is opened |
| `package_viewed` | `plan`: id | A package page is opened |
| `comparison_viewed` | – | The package comparison comes into view |
| `comparison_used` | `plan`: id | A package is chosen in the comparison (new) |
| `package_selected` | `need`: id, `plan`: id | A package is chosen for a request line |
| `addon_selected` | `need`: id, `extra`: id | An add-on is put on a request line |
| `recommendation_viewed` | `plan`: id | The package finder shows a suggestion |
| `configurator_started` | `flow`: builder, full-experience | A request builder is opened |
| `configurator_completed` | `needs`: count | A request builder reaches its last step |
| `summary_viewed` | `flow`: builder, full-experience | The review before sending is shown |
| `form_started` | `form`: quote, full-experience, contact, booking | The first thing typed or chosen in a form, once per form on screen (new) |
| `quote_request_submitted` | `form`: inquiry, contact, full-experience; `items`: count | The browser's note that a request or message was accepted. **Not used for conversions** |
| `project_opened` | `project`: id | A project page is opened (not a draft preview) |
| `lab_experience_opened` | `experiment`: id | A Lab experience is opened |
| `lab_interaction` | `experiment`: id | The first touch of an experience's stage or controls (new) |
| `cta_clicked` | `cta`: list | A marked button or link is used (new). Values: `header-start`, `hero-projects`, `hero-contact`, `shop-services`, `service-quote`, `package-quote`, `full-experience-start`, `project-contact`, `project-demo`, `final-contact`, `consultation-book` |
| `contact_link_clicked` | `channel`: email, phone, github, linkedin, website, other | A contact link is clicked (new). The address is never read |
| `consultation_type_viewed` | `type`: id | A consultation type is chosen |
| `booking_started` | – | The booking page opens with booking available |
| `booking_slot_selected` | `type`: id | A free time is chosen |
| `booking_submitted` | `type`: id | The booking is sent. **Not used for conversions** |
| `booking_confirmed` | `type`: id, `confirmed`: yes/no | The browser's note of the server's answer. **Not used for conversions** |
| `booking_cancel_requested` | – | A cancellation on a booking page. A private page: never stored by the site's own collector |
| `booking_reschedule_requested` | – | A change of time on a booking page. Likewise never stored |

Clicks inside a project demo or the design playground's preview are ignored.

## Server events (the only proof of a submission)

A page cannot send these. The server writes one after it has saved the record, only when the form carried `measurement` (so: with consent), the visitor is not excluded, and the request was not a repeat of one already saved.

| Event | Written after | Stored page |
| --- | --- | --- |
| `quote_received` | A quote request is saved (builder, inquiry or Full Experience) | `/configure` |
| `booking_received` | A consultation booking is saved | `/consultation` |
| `contact_received` | A contact message is saved | `/contact` |

The stored page is a fixed label per kind, not the address the form was on.

## Not measured

* Steps inside the project demos (their code is forbidden from measuring, and they say nothing is sent). A demo is visible only as `page_viewed` of `/work/<project>/demo`.
* Anything in the design playground.
* Scroll depth, time on page, mouse movement, field values, search words, error texts.

## Duplicates

The collector drops the same event with the same values on the same page within one second; the server stores one row per `(visit, event id)`; a repeated form submission records nothing.
