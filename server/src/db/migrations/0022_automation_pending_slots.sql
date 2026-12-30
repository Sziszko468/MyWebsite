-- TASK 43 (AUTOMATION CENTER): scheduled slots that were due while a run of their automation was going.
--
-- When the server looks at the scheduled automations (the daily maintenance, or an administrator's "Check what is due now") and a due slot meets an automation that already has
-- a run going (one at a time), nothing may be written to `automation_runs` for it: a run row of any kind settles the slot. The slot is kept here instead, so that a later
-- evaluation can run it as its first attempt even when a newer slot has become the latest by then. A row is only a note that a slot is waiting: it never says that anything ran.
--
-- Additive: one new table, no existing table or row changes. It starts empty. A row goes away when a run of its slot exists (the existing retry rules take over from there), when
-- the automation is no longer active, was switched on after the slot, or has a different configuration than when the slot was put off (all decided by the code at the next
-- evaluation), and with its automation (the foreign key). At most three rows per automation are written (the code keeps the oldest).
--
-- Forward only, like every migration here: an older build refuses to start on a database that has this one. Going back means restoring the backup taken before the upgrade. What
-- would be lost is only the waiting notes (nothing that ran is kept here), and the older build would then do what the build before this one did: look at the latest slot only.

CREATE TABLE automation_pending_slots (
  automation_id TEXT NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  -- The instant the slot was due, written exactly as `automation_runs.slot` is (an ISO instant in UTC), so that a run of the slot and its note are the same slot.
  slot TEXT NOT NULL CHECK (slot GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
  -- The configuration (type, parameters, schedule) the automation had when the slot was put off: a slot of a configuration that has since changed is not run.
  config_hash TEXT NOT NULL CHECK (length(config_hash) = 64),
  deferred_at TEXT NOT NULL,
  PRIMARY KEY (automation_id, slot)
);
