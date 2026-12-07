# Privacy and security

This describes what the code does. It is not legal advice, and it names no legal basis: that is for the owner (see [LAUNCH_CHECKLIST.md](LAUNCH_CHECKLIST.md)).

## When anything is collected

All of these must hold:

1. The website was built with `VITE_ANALYTICS_ENDPOINT=first-party` and a backend address.
2. The visitor accepted the measurement question. Declining, not answering, and withdrawing later all mean nothing is sent.
3. The browser sends neither Global Privacy Control nor Do Not Track (then the question is not even asked; the server checks the headers again).
4. The server runs with `ANALYTICS_COLLECTION=true`.
5. No administrator or client-portal session cookie comes with the request.
6. The page is public.

If 3–5 fail the server answers `204`, stores nothing, and the browser stops attaching measurement to forms.

## In the visitor's browser (only after consent)

| Item | Where | Holds | Removed |
| --- | --- | --- | --- |
| `cc-consent-v1` | localStorage | the answer (existed before) | by the visitor |
| `cc-visit-v1` | sessionStorage | a random id for this tab, language, landing page, how it arrived, whether the browser had been before | tab closed, or consent withdrawn |
| `cc-measure-v1` | localStorage | the first and last day of an agreed visit, and how the browser first arrived (kept 90 days for first touch) | consent withdrawn, or by the visitor |

No cookie is added. Both items are listed in the privacy notice in three languages when the site measures with its own collector.

## On the server

Stored: see the table list in [ARCHITECTURE.md](ARCHITECTURE.md).

**Never stored:** names, e-mail addresses, telephone numbers, companies, message or description text, anything typed in a form, passwords, tokens, network addresses, user agents, full URLs, query strings other than the four campaign words, referrer paths, record references in events, or a visit id next to a person's record. The server accepts only the closed event list with ids, counts and yes/no values, so a mistake in the website cannot send text: it would be rejected.

The rate limiter keeps per-address counters in memory, as it does for every endpoint, and the server's request log is unchanged (route, status, duration; no bodies, no addresses of visitors in the log lines). A hosting provider or proxy in front of the server may log network addresses; that is outside this code and unchanged by it.

## Anonymous, signed-in, and customers

* Visitor figures are anonymous visits only. Signed-in administrators and customers are excluded at the server (this needs the website and the API to share an origin, so that the cookie arrives).
* `lead_attribution` is the one place where measurement touches a person's record: it says how the sender of that request, booking or message arrived (campaign words, referring host, landing page, first touch, returning or not, hour). It holds **no visit id**, so the record cannot be joined to what the visit did. It is deleted with the record, when the administration's existing erasure of a person's address is used, or after the retention period, whichever comes first.
* A visit id and the time (to the hour) of a server submission event are in the same database as the records. Someone with direct database access could, on a quiet day, guess which visit sent which record by matching hours. The design does not offer that join, and it is not anonymous against the database's owner; say so where it matters.

## What the administrator sees

Counts, shares, campaign words, referring host names, public paths, content ids. No single visit, no visit id, no event list, no person (a test searches the answers and the CSV for them). Permission `requests:read` (both roles); a signed-out request is refused. The AI admin assistant has no tool over these sections.

Small numbers can still point at someone ("1 visit from this referring site"). The owner is the only audience; there is no minimum-group suppression.

## Retention

`ANALYTICS_RETENTION_DAYS`, default 180 (7–730). Visits, events and attribution rows older than that are deleted by the daily maintenance and once a day while events arrive. Withdrawing consent removes what the browser keeps and stops sending; **it does not delete rows already stored**, which carry nothing to find them by and expire with the retention period. Backups taken by the existing backup feature contain the tables as they were.

## Abuse

Collection is public and unauthenticated by nature: anyone can send made-up events. It is bounded (body size, batch size, per-address rate, per-visit and per-day ceilings, closed vocabulary), but **the figures can be polluted**, up to the daily ceiling, by someone who wants to; a flood that fills the ceiling also keeps real events of that day out. The origin check stops other websites' browsers, not scripts. Treat the figures as indications. Submissions (`*_received`) cannot be faked without actually submitting a form, which has its own limits.
