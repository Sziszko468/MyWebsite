import type { AppContext } from '../../context.ts'
import { randomToken } from '../../lib/crypto.ts'
import { addMs, iso, MINUTE } from '../../lib/time.ts'

/**
 * The evaluation lock (TASK 44, migration 0023): one evaluation of the scheduled automations at a time, across every process that uses the same database file.
 *
 * It is a lease. The row says "the evaluation holding this token may go on until `expires_at`":
 *   - ACQUIRE is one statement: insert the row, or take over the row only when its lease is over (an unexpired lock is never taken). SQLite serialises the writers of all processes
 *     on the machine, so two processes can never both succeed. Every acquisition gets a new random token.
 *   - RENEW (also the ownership check) is one statement, made before every scheduled run: it extends the lease only when the row still holds this token and has not expired. If it
 *     changes nothing the evaluation has lost the lock and must stop; it never gets the lock back by renewing.
 *   - RELEASE deletes the row only where the token is the caller's own, so a stalled evaluation can never release the lock of the one that took over.
 * Time is the application's clock (`app.clock`), so a lock left behind by a crash frees itself and a test can move time.
 *
 * Why this lease length is safe: an evaluation runs at most `MAX_RUNS_PER_EVALUATION` (20) runs, each with a time budget of `TIME_LIMIT_MS` (5 s) that is checked between the steps of
 * its check: about 100 s in all, and the lease is renewed before every run, so what has to fit in one lease is one run, not twenty. Ten minutes is six times the whole nominal
 * evaluation, and it is the same ten minutes after which a run left "running" is taken for a crash's (`INTERRUPTED_AFTER_MS`): after a crash the dead evaluation's run and its lock
 * become recoverable together. A healthy evaluation is never overtaken (its lease is always at least ten minutes ahead of the last renewal); a lease that is too short would only
 * make an evaluation stop early, never run twice, and one that is too long would only delay recovery after a crash. There is no heartbeat and no timer: the renewal happens where the
 * work already pauses, between runs.
 */

export const EVALUATION_LEASE_MS = 10 * MINUTE

/** Tries to take the lock. Returns the token that proves ownership, or null when another evaluation holds an unexpired lock. */
export function acquireEvaluationLock(app: AppContext): string | null {
  const now = app.clock.now()
  const token = randomToken(24)
  return app.db.transaction(() => {
    const held = app.db.get<{ expires_at: string }>('SELECT expires_at FROM automation_evaluation_lock WHERE id = 1')
    const taken =
      app.db.run(
        `INSERT INTO automation_evaluation_lock (id, token, acquired_at, expires_at) VALUES (1, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET token = excluded.token, acquired_at = excluded.acquired_at, expires_at = excluded.expires_at
         WHERE automation_evaluation_lock.expires_at <= excluded.acquired_at`,
        [token, iso(now), iso(addMs(now, EVALUATION_LEASE_MS))],
      ).changes === 1
    if (!taken) return null
    // The previous holder's lease was over: it crashed, was stopped or stalled. It will find the lock gone at its next check.
    if (held) app.log.warn('the lock of an earlier automation evaluation had expired and was taken over', { expiredAt: held.expires_at })
    return token
  })
}

/** Does this token still hold the lock? Extends the lease when it does. False means the lock is lost for good: another evaluation took it, or the lease ran out. */
export function renewEvaluationLock(app: AppContext, token: string): boolean {
  const now = app.clock.now()
  // `max` so that a clock that stepped back never shortens a lease.
  return app.db.run('UPDATE automation_evaluation_lock SET expires_at = max(expires_at, ?) WHERE id = 1 AND token = ? AND expires_at > ?', [iso(addMs(now, EVALUATION_LEASE_MS)), token, iso(now)]).changes === 1
}

/** Does this token hold the lock now (without extending it)? */
export function holdsEvaluationLock(app: AppContext, token: string): boolean {
  return app.db.get('SELECT 1 AS held FROM automation_evaluation_lock WHERE id = 1 AND token = ? AND expires_at > ?', [token, iso(app.clock.now())]) !== undefined
}

/** Gives the lock up. Only the holder's own token releases it; true when this call removed it. */
export function releaseEvaluationLock(app: AppContext, token: string): boolean {
  return app.db.run('DELETE FROM automation_evaluation_lock WHERE id = 1 AND token = ?', [token]).changes === 1
}
