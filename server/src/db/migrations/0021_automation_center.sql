-- PROMPT 41 (AUTOMATION CENTER): configured automations, their runs and their history.
--
-- Additive: no existing table loses or changes a column. An automation is one of the types the code knows (server/src/modules/automation/registry.ts); its parameters are
-- checked by that type before they are stored, and nothing here can hold SQL, code or instructions to a model. Runs keep counts, codes and public references only (never a
-- name, an e-mail address, a message or a note).
--
-- Forward only, like every migration here: an older build refuses to start on a database that has this one. Going back means restoring the backup taken before the upgrade.

CREATE TABLE automations (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE CHECK (reference GLOB 'AUT-*'),
  -- A type of the registry; unknown types are refused by the code, and an old row of a type a later version removed is shown as unsupported and never runs.
  type TEXT NOT NULL CHECK (length(type) BETWEEN 3 AND 60),
  -- The owner's own name for it (optional, plain text, shown escaped).
  label TEXT CHECK (label IS NULL OR length(label) <= 80),
  status TEXT NOT NULL CHECK (status IN ('draft', 'awaiting_approval', 'active', 'paused', 'disabled', 'cancelled')),
  -- Why it is paused: by a person, or after repeated failures.
  pause_reason TEXT CHECK (pause_reason IS NULL OR pause_reason IN ('by_admin', 'repeated_failures')),
  -- Every change of the parameters or the schedule is a new version; an approval names the version and the hash it approved.
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  params_json TEXT NOT NULL CHECK (json_valid(params_json) AND length(params_json) <= 2000),
  config_hash TEXT NOT NULL CHECK (length(config_hash) = 64),
  schedule_kind TEXT NOT NULL CHECK (schedule_kind IN ('none', 'daily', 'weekly')),
  -- Local time in the business time zone, HH:MM; the weekday 1 (Monday) … 7 (Sunday) for a weekly one.
  schedule_time TEXT CHECK (schedule_time IS NULL OR schedule_time GLOB '[01][0-9]:[0-5][0-9]' OR schedule_time GLOB '2[0-3]:[0-5][0-9]'),
  schedule_weekday INTEGER CHECK (schedule_weekday IS NULL OR schedule_weekday BETWEEN 1 AND 7),
  approved_version INTEGER,
  approved_hash TEXT CHECK (approved_hash IS NULL OR length(approved_hash) = 64),
  approved_by TEXT REFERENCES admin_users (id) ON DELETE SET NULL,
  approved_at TEXT,
  -- Whose permissions a scheduled run uses: the administrator who last switched it on. Checked again before every run.
  owner_id TEXT REFERENCES admin_users (id) ON DELETE SET NULL,
  created_by TEXT REFERENCES admin_users (id) ON DELETE SET NULL,
  -- When it was last switched on (activated, approved, resumed or enabled): a schedule slot from before then is not run.
  active_since TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_run_at TEXT,
  last_success_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((schedule_kind = 'none' AND schedule_time IS NULL AND schedule_weekday IS NULL) OR (schedule_kind = 'daily' AND schedule_time IS NOT NULL AND schedule_weekday IS NULL) OR (schedule_kind = 'weekly' AND schedule_time IS NOT NULL AND schedule_weekday IS NOT NULL))
);
CREATE INDEX idx_automations_status ON automations (status);

CREATE TABLE automation_runs (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE CHECK (reference GLOB 'RUN-*'),
  automation_id TEXT NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  -- The version and configuration the run used.
  version INTEGER NOT NULL,
  config_hash TEXT NOT NULL,
  type TEXT NOT NULL,
  trigger TEXT NOT NULL CHECK (trigger IN ('manual', 'schedule')),
  -- A preview runs the same check but changes nothing and creates no proposal; it is shown as a preview everywhere.
  simulated INTEGER NOT NULL DEFAULT 0 CHECK (simulated IN (0, 1)),
  -- For a schedule: the slot (the local time it was due, as an instant). Retries of the same slot share it.
  slot TEXT,
  attempt INTEGER NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 3),
  -- The same request twice is one run.
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 120),
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'skipped', 'failed')),
  -- A code for a skipped or failed run (the screen words it); never provider or exception text.
  reason TEXT CHECK (reason IS NULL OR length(reason) <= 60),
  -- What the run found: counts, codes, public references and dates only (modules/automation/redact.ts).
  outcome_json TEXT CHECK (outcome_json IS NULL OR (json_valid(outcome_json) AND length(outcome_json) <= 20000)),
  findings INTEGER CHECK (findings IS NULL OR findings >= 0),
  proposals INTEGER CHECK (proposals IS NULL OR proposals >= 0),
  requested_by TEXT REFERENCES admin_users (id) ON DELETE SET NULL,
  -- Whose permissions it ran with.
  acted_as TEXT REFERENCES admin_users (id) ON DELETE SET NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  UNIQUE (automation_id, idempotency_key)
);
-- At most one run of an automation at a time, whatever process or request starts it.
CREATE UNIQUE INDEX idx_automation_runs_one_running ON automation_runs (automation_id) WHERE status = 'running';
CREATE INDEX idx_automation_runs_started ON automation_runs (started_at);
CREATE INDEX idx_automation_runs_automation ON automation_runs (automation_id, started_at);

-- Every change of an automation's life, in order: created, validated, edited, approval requested, approved, activated, paused, resumed, disabled, enabled, cancelled.
CREATE TABLE automation_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  automation_id TEXT NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 3 AND 40),
  from_status TEXT,
  to_status TEXT,
  version INTEGER NOT NULL,
  config_hash TEXT NOT NULL,
  -- `admin` for a person, `server` for the server's own move (a pause after repeated failures).
  actor_type TEXT NOT NULL CHECK (actor_type IN ('admin', 'server')),
  actor_id TEXT REFERENCES admin_users (id) ON DELETE SET NULL,
  -- A code for why (pause_reason, a failure), never free text.
  detail TEXT CHECK (detail IS NULL OR length(detail) <= 60),
  at TEXT NOT NULL
);
CREATE INDEX idx_automation_events_automation ON automation_events (automation_id, id);

-- The history is append-only: nothing edits or removes a line (an automation is never deleted, only cancelled). Only `actor_id` may change, to NULL, when an administrator
-- account is deleted (the foreign key does that), so the trigger names every other column.
CREATE TRIGGER automation_events_no_update BEFORE UPDATE OF automation_id, kind, from_status, to_status, version, config_hash, actor_type, detail, at ON automation_events
BEGIN
  SELECT RAISE(ABORT, 'automation history is append-only');
END;
CREATE TRIGGER automation_events_no_delete BEFORE DELETE ON automation_events
BEGIN
  SELECT RAISE(ABORT, 'automation history is append-only');
END;
