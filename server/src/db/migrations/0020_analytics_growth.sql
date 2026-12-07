-- PROMPT 39 (ANALYTICS & GROWTH ENGINE): first-party, consent-based visit measurement and the campaign a submitted request arrived with.
--
-- Additive: no existing table loses or changes a column. Nothing is collected unless the owner sets ANALYTICS_COLLECTION=true (and the website is built to send events), and the
-- browser sends nothing without the visitor's consent.
--
-- Two separate things, deliberately not linkable by a key:
--   * `analytics_visits` + `analytics_events`: what one browser tab did, under a random id made for that tab only. No name, address, e-mail, network address, user agent, free
--     text or record id. Times are cut to the hour.
--   * `lead_attribution`: how the visitor who sent a request or booked arrived (campaign, referring site, landing page), stored next to that request or booking and deleted with
--     it. It holds NO visit id, so a person's record cannot be joined to a visit's activity.
--
-- Bounded: rows older than ANALYTICS_RETENTION_DAYS are deleted (modules/analytics/collect.ts), at most ANALYTICS_DAILY_EVENT_LIMIT events are accepted a day and a visit keeps at
-- most 200 events.

CREATE TABLE analytics_visits (
  -- 32 hexadecimal characters the browser draws for one tab (sessionStorage); it names nothing and nobody.
  id TEXT PRIMARY KEY CHECK (length(id) = 32),
  -- The hour (UTC, ISO 8601) the first event of the visit arrived.
  started_hour TEXT NOT NULL,
  language TEXT NOT NULL CHECK (language IN ('hu', 'en', 'nl')),
  landing_page TEXT NOT NULL CHECK (length(landing_page) <= 250),
  -- 1: this browser had agreed to measurement and visited on an earlier day (a date it keeps; no identifier).
  returning_visit INTEGER NOT NULL CHECK (returning_visit IN (0, 1)),
  -- How this visit arrived (last touch), already validated: campaign words and a referring host, never an address with a query.
  source TEXT NOT NULL CHECK (length(source) <= 100),
  medium TEXT NOT NULL CHECK (length(medium) <= 40),
  campaign TEXT CHECK (campaign IS NULL OR length(campaign) <= 40),
  content TEXT CHECK (content IS NULL OR length(content) <= 40),
  referrer_domain TEXT CHECK (referrer_domain IS NULL OR length(referrer_domain) <= 100),
  -- How this browser first arrived within the first-touch window (first touch).
  first_source TEXT NOT NULL CHECK (length(first_source) <= 100),
  first_medium TEXT NOT NULL CHECK (length(first_medium) <= 40),
  first_campaign TEXT CHECK (first_campaign IS NULL OR length(first_campaign) <= 40),
  first_content TEXT CHECK (first_content IS NULL OR length(first_content) <= 40),
  first_referrer_domain TEXT CHECK (first_referrer_domain IS NULL OR length(first_referrer_domain) <= 100),
  -- How many events the visit has stored (the cap of one visit).
  event_count INTEGER NOT NULL DEFAULT 0 CHECK (event_count >= 0),
  -- What the visit has done, set as its events arrive (modules/analytics/visitorModel.ts `stageFlags` is the one rule). Kept here so a report over many months reads
  -- one row per visit instead of every event: measured on synthetic data, reading the events for this took seconds at the daily ceiling.
  saw_content INTEGER NOT NULL DEFAULT 0 CHECK (saw_content IN (0, 1)),
  saw_offer INTEGER NOT NULL DEFAULT 0 CHECK (saw_offer IN (0, 1)),
  quote_start INTEGER NOT NULL DEFAULT 0 CHECK (quote_start IN (0, 1)),
  quote_done INTEGER NOT NULL DEFAULT 0 CHECK (quote_done IN (0, 1)),
  booking_interest INTEGER NOT NULL DEFAULT 0 CHECK (booking_interest IN (0, 1)),
  booking_start INTEGER NOT NULL DEFAULT 0 CHECK (booking_start IN (0, 1)),
  booking_done INTEGER NOT NULL DEFAULT 0 CHECK (booking_done IN (0, 1)),
  contact_done INTEGER NOT NULL DEFAULT 0 CHECK (contact_done IN (0, 1))
);
CREATE INDEX idx_analytics_visits_started ON analytics_visits (started_hour);

CREATE TABLE analytics_events (
  visit_id TEXT NOT NULL REFERENCES analytics_visits (id) ON DELETE CASCADE,
  -- Drawn by the sender for this one event: the same event sent twice is stored once.
  event_id TEXT NOT NULL CHECK (length(event_id) BETWEEN 16 AND 32),
  name TEXT NOT NULL CHECK (length(name) <= 40),
  -- The page without its language, query or fragment; never a private page (those events are not stored).
  page TEXT NOT NULL CHECK (length(page) <= 250),
  -- Only the ids, counts and yes/no values the event's schema allows.
  props TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(props) AND length(props) <= 400),
  -- `browser`: reported by the page. `server`: recorded by the server when it stored a request, booking or message (the only proof of a submission).
  source TEXT NOT NULL CHECK (source IN ('browser', 'server')),
  hour TEXT NOT NULL,
  -- The visit's language, repeated here so that a report in one language does not have to look up the visit of every event.
  language TEXT NOT NULL CHECK (language IN ('hu', 'en', 'nl')),
  PRIMARY KEY (visit_id, event_id)
) WITHOUT ROWID;
CREATE INDEX idx_analytics_events_hour ON analytics_events (hour);
CREATE INDEX idx_analytics_events_name ON analytics_events (name, hour, language);

CREATE TABLE lead_attribution (
  quote_request_id TEXT REFERENCES quote_requests (id) ON DELETE CASCADE,
  booking_id TEXT REFERENCES bookings (id) ON DELETE CASCADE,
  inquiry_id TEXT REFERENCES inquiries (id) ON DELETE CASCADE,
  returning_visit INTEGER NOT NULL CHECK (returning_visit IN (0, 1)),
  landing_page TEXT NOT NULL CHECK (length(landing_page) <= 250),
  source TEXT NOT NULL CHECK (length(source) <= 100),
  medium TEXT NOT NULL CHECK (length(medium) <= 40),
  campaign TEXT CHECK (campaign IS NULL OR length(campaign) <= 40),
  content TEXT CHECK (content IS NULL OR length(content) <= 40),
  referrer_domain TEXT CHECK (referrer_domain IS NULL OR length(referrer_domain) <= 100),
  first_source TEXT NOT NULL CHECK (length(first_source) <= 100),
  first_medium TEXT NOT NULL CHECK (length(first_medium) <= 40),
  first_campaign TEXT CHECK (first_campaign IS NULL OR length(first_campaign) <= 40),
  first_content TEXT CHECK (first_content IS NULL OR length(first_content) <= 40),
  first_referrer_domain TEXT CHECK (first_referrer_domain IS NULL OR length(first_referrer_domain) <= 100),
  recorded_hour TEXT NOT NULL,
  CHECK ((quote_request_id IS NOT NULL) + (booking_id IS NOT NULL) + (inquiry_id IS NOT NULL) = 1)
);
CREATE UNIQUE INDEX idx_lead_attribution_quote ON lead_attribution (quote_request_id) WHERE quote_request_id IS NOT NULL;
CREATE UNIQUE INDEX idx_lead_attribution_booking ON lead_attribution (booking_id) WHERE booking_id IS NOT NULL;
CREATE UNIQUE INDEX idx_lead_attribution_inquiry ON lead_attribution (inquiry_id) WHERE inquiry_id IS NOT NULL;
CREATE INDEX idx_lead_attribution_hour ON lead_attribution (recorded_hour);
