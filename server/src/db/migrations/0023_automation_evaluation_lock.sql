-- TASK 44 (AUTOMATION CENTER): one evaluation of the scheduled automations at a time, across every process that uses this database file.
--
-- Until now "one evaluation at a time" was a variable in the memory of one Node.js process. The daily maintenance of the server, an administrator's "Check what is due now", an
-- administrator's "Run maintenance" and the operator's `node server/src/cli.ts maintenance` (a second process, run while the server is up) can all start an evaluation, and the last one
-- shares nothing with the server but the database file. The lock now lives in the database, where SQLite itself serialises the writers of every process on the machine.
--
-- The table holds at most one row (id is always 1): the lock. A row means "the evaluation that holds `token` is going, and its right to go on lasts until `expires_at`". The code acquires
-- it with one statement that inserts the row or takes over an EXPIRED one (never an unexpired one), renews it before every scheduled run (and only for the token that holds it), and
-- releases it by deleting the row where the token is its own. Times are the application's clock (UTC ISO instants, as everywhere else), so a lock left behind by a crashed process
-- becomes available by itself once its lease is over, and a test can move time instead of waiting for it.
--
-- Additive: one new table, no existing table or row changes. It starts empty, and it is empty again whenever no evaluation is going. Forward only, like every migration here: an older
-- build refuses to start on a database that has this one. Going back means restoring the backup taken before the upgrade; nothing is lost with this table (a lock row means nothing
-- once its evaluation has ended or its lease is over), and the build before this one went back to its own in-memory guard.

CREATE TABLE automation_evaluation_lock (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- Unique for every acquisition (random, never reused): the proof of ownership. Release, renewal and the ownership check all compare it.
  token TEXT NOT NULL CHECK (length(token) >= 16),
  acquired_at TEXT NOT NULL CHECK (acquired_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
  -- The end of the lease: after this instant the lock is free to be taken over (the holder is presumed dead or stalled and must stop at its next check).
  expires_at TEXT NOT NULL CHECK (expires_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z' AND expires_at > acquired_at)
);
