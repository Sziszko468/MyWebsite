# Launch checklist

Nothing here has been done: no production setting, secret or data was touched.

## Decide (owner, possibly with a lawyer)

- [ ] Whether to measure at all.
- [ ] The legal basis and what the privacy notice must add (the notice now describes what the code stores; it names no basis, no retention number and no hosting provider).
- [ ] The retention period (`ANALYTICS_RETENTION_DAYS`, default 180) and whether to state it in the notice.
- [ ] Campaign naming: use short `utm_source` / `utm_medium` / `utm_campaign` words; never put a name, address or customer number in a link.

## Before the upgrade

- [ ] Take and verify a database backup. Migration `0020` runs at start-up; an older build then **refuses to start** on that database, so going back means restoring the backup.
- [ ] Check that the branch being deployed contains the migrations production already has (this branch is based on `feature/advanced-motion-visuals`, not on the deployment branch; the migration number must not collide with one deployed from elsewhere).

## Switch on

- [ ] Website build: `VITE_ANALYTICS_ENDPOINT=first-party`, `VITE_API_URL` set. Check the built `_headers` allow the API origin in `connect-src` if it is not the same origin.
- [ ] Server: `ANALYTICS_COLLECTION=true`; leave `ANALYTICS_DAILY_EVENT_LIMIT` at 2000 unless real volume needs more (see the measured times in [ARCHITECTURE.md](ARCHITECTURE.md)).
- [ ] If the website and the API are on **different origins**: add the website to `CORS_ORIGINS`; know that signed-in people are then not recognised and will be counted.
- [ ] Behind a proxy: confirm `TRUST_PROXY` is right, or every visitor shares one rate limit (120 collection requests a minute).

## Check after deploying, on the live site

- [ ] Before answering the question: no request to `/api/analytics/events`, no `cc-visit-v1` or `cc-measure-v1`.
- [ ] After accepting: the request answers `202`; after declining, or with Global Privacy Control, nothing is sent.
- [ ] Signed in to the administration, the request answers `204`.
- [ ] A test visit with `?utm_source=test&utm_campaign=launch-check` appears under *Acquisition* (these sections are per day; the visit shows at once under "today").
- [ ] A test quote request or booking appears under *Visitor funnels*; remove the test record afterwards.
- [ ] The privacy notice shows the measurement text in Hungarian, English and Dutch.
- [ ] Watch response times of the administration's visitor sections and the database size in the first weeks.

## Switching off

Set `ANALYTICS_COLLECTION=false` (the server stores nothing; the stored data stays until it expires and the sections say that collection is off), and build without `VITE_ANALYTICS_ENDPOINT` so the question disappears.
