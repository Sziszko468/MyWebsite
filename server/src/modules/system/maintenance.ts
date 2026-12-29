import type { AppContext } from '../../context.ts'
import { addMs, DAY, iso } from '../../lib/time.ts'
import { normalizeEmail } from '../auth/users.ts'
import { purgeExpiredSessions } from '../auth/sessions.ts'
import { sweepAbandoned } from '../ai/budget.ts'
import { loadSettings } from '../ai/settings.ts'
import { purge as purgeAssistant } from '../ai/store.ts'
import { purgeAnalytics, type AnalyticsPurge } from '../analytics/collect.ts'
import { expireDue as expireAutomation, recoverStuck as recoverAutomation } from '../ai/automation/lifecycle.ts'
import { evaluateDue, purgeRuns, type Evaluation } from '../automation/engine.ts'
import { HttpError } from '../../http/errors.ts'
import { deleteAdminConversationsAbout, purgeAdminConversations } from '../ai/adminassistant/store.ts'
import { purgeBookingTokens } from '../bookings/repository.ts'
import { purgeAuth } from '../customers/auth.ts'
import { deleteCustomersByEmail } from '../customers/retention.ts'
import { purgeClientSessions } from '../customers/sessions.ts'
import { runWorkReminders, type ReminderResult } from '../projectwork/reminders.ts'
import { deleteBookingsByEmail, purgeFinishedBookings } from '../bookings/retention.ts'
import { deleteDeliveriesOfRequest } from '../quotes/deliveries.ts'
import { purgeTokens } from '../quotes/tokens.ts'

/**
 * Housekeeping and the deletion procedures. Nothing here runs unless it is asked to: the maintenance task is
 * started by the operator (`npm run server:maintenance`) or by the server's daily timer, and the retention
 * period is the owner's decision (`RETENTION_DAYS`; unset keeps everything). This is technical machinery for a
 * policy; it is not a legal assessment of what the policy should be.
 */

export interface MaintenanceResult {
  expiredSessions: number
  inquiries: number
  quoteRequests: number
  /** Consultation bookings that were over and older than the retention period. */
  bookings: number
  deliveries: number
  /** Customer links that expired more than a month ago. */
  expiredLinks: number
  /** The client portal: sign-ins that ended, and sign-in links (with their requests) that expired more than a month ago. Accounts are never deleted by age: that is the owner's decision. */
  clientSessions: number
  clientLinks: number
  /** The project work: reminders queued for customer actions that are due soon or overdue (each once per action and date). */
  workReminders: ReminderResult
  retentionDays: number | null
  /** The assistant: conversations whose words were removed, idle sessions removed, expired approvals cleared, reservations that never reconciled. */
  assistant: { conversations: number; sessions: number; approvals: number; abandonedRequests: number; adminConversations: number }
  /** Controlled automation (PROMPT 33): proposals whose time was up (now `expired`) and actions a crash left half-way (now `failed`, never run). Nothing is ever deleted. */
  automation: { expired: number; interrupted: number }
  /** Visit analytics (PROMPT 39): what was older than `ANALYTICS_RETENTION_DAYS`. */
  analytics: AnalyticsPurge
  /**
   * The Automation Center (PROMPT 41): the scheduled automations that were due and ran, and the runs past the retention that were removed. `failed`: the evaluation itself could not run; `reason`
   * says why (TASK 46): `already_evaluating` when another evaluation (the server's own, an administrator's, the command line tool's) held the lock (nothing is wrong, the next one will do it) and
   * `error` when something failed. The two are not mixed up and neither stops the other part: the removal of old runs is made whether or not the evaluation could be.
   */
  automationCenter: { evaluation: Evaluation | null; purgedRuns: number; failed: boolean; reason: 'already_evaluating' | 'error' | null }
}

export function runMaintenance(app: AppContext): MaintenanceResult {
  const { db, clock, config } = app
  const result: MaintenanceResult = { expiredSessions: purgeExpiredSessions(app), inquiries: 0, quoteRequests: 0, bookings: 0, deliveries: 0, expiredLinks: purgeTokens(app) + purgeBookingTokens(app), clientSessions: purgeClientSessions(app), clientLinks: purgeAuth(app), workReminders: runWorkReminders(app), retentionDays: config.retentionDays, assistant: { conversations: 0, sessions: 0, approvals: 0, abandonedRequests: 0, adminConversations: 0 }, automation: { expired: 0, interrupted: 0 }, analytics: purgeAnalytics(app), automationCenter: { evaluation: null, purgedRuns: 0, failed: false, reason: null } }
  const retentionDays = loadSettings(app).retentionDays
  // The administrators' own conversations with the AI admin assistant follow the same retention as the visitors' (PROMPT 31).
  result.assistant = { ...purgeAssistant(db, clock, retentionDays), abandonedRequests: sweepAbandoned(app), adminConversations: purgeAdminConversations(db, clock, retentionDays) }
  result.automation = { expired: expireAutomation(app), interrupted: recoverAutomation(app) }
  // PROMPT 41: the daily maintenance is one of the two things that look at scheduled automations (the other is an administrator's "Check what is due now").
  // The evaluation and the removal of old runs are separate: a refused or failed evaluation does not keep the history from being trimmed, and a failed removal does not throw away what the evaluation did.
  try {
    result.automationCenter.evaluation = evaluateDue(app, null)
  } catch (error) {
    result.automationCenter.failed = true
    if (error instanceof HttpError && error.details?.reason === 'already_evaluating') {
      result.automationCenter.reason = 'already_evaluating'
      app.log.warn('the automation center was not evaluated: another evaluation holds the lock', { reason: 'already_evaluating' })
    } else {
      result.automationCenter.reason = 'error'
      app.log.warn('the automation center could not be evaluated', { error: error instanceof Error ? error.name : 'unknown' })
    }
  }
  try {
    result.automationCenter.purgedRuns = purgeRuns(app)
  } catch (error) {
    result.automationCenter.failed = true
    result.automationCenter.reason ??= 'error'
    app.log.warn('the old runs of the automation center could not be removed', { error: error instanceof Error ? error.name : 'unknown' })
  }
  if (config.retentionDays !== null) {
    const cutoff = iso(addMs(clock.now(), -config.retentionDays * DAY))
    db.transaction(() => {
      // Only what is finished: archived, or completed (inquiries) / completed, cancelled or declined (quote requests). A request still open is never deleted by age.
      result.inquiries = db.run("DELETE FROM inquiries WHERE updated_at < ? AND (archived_at IS NOT NULL OR status = 'completed')", [cutoff]).changes
      result.quoteRequests = db.run("DELETE FROM quote_requests WHERE updated_at < ? AND (archived_at IS NOT NULL OR status IN ('completed', 'cancelled', 'declined'))", [cutoff]).changes
      result.bookings = purgeFinishedBookings(app, cutoff)
      result.deliveries = db.run("DELETE FROM email_deliveries WHERE created_at < ? AND status IN ('accepted', 'delivered', 'bounced', 'complained', 'failed', 'cancelled')", [cutoff]).changes
    })
  }
  return result
}

export interface ErasureResult {
  inquiries: number
  quoteRequests: number
  bookings: number
  deliveries: number
  /** The client portal account with this address, and what hangs on it: sign-ins, links, record links, projects with their milestones, notes and documents. */
  customers: number
  /** Messages imported from the Gmail mailbox (modules/gmail): the local copy only; what is in the mailbox itself is the owner's to delete. */
  gmailMessages: number
}

/** Everything the site holds about one e-mail address: the messages, the requests (and their notes and items), the delivery log and the imported mail. */
export function eraseByEmail(app: AppContext, email: string): ErasureResult {
  const { db } = app
  const address = normalizeEmail(email)
  return db.transaction(() => {
    // What an administrator discussed with the AI admin assistant ABOUT this person's records goes with them (conversations opened with one of these as their context).
    deleteAdminConversationsAbout(db, [
      ...db.all<{ id: string }>('SELECT id FROM customers WHERE email = ? COLLATE NOCASE', [address]).map((row) => ({ type: 'customer' as const, ref: row.id })),
      ...db.all<{ reference: string }>('SELECT p.reference FROM client_projects p JOIN customers c ON c.id = p.customer_id WHERE c.email = ? COLLATE NOCASE', [address]).map((row) => ({ type: 'project' as const, ref: row.reference })),
      ...db.all<{ reference: string }>('SELECT v.reference FROM conversations v JOIN customers c ON c.id = v.customer_id WHERE c.email = ? COLLATE NOCASE', [address]).map((row) => ({ type: 'conversation' as const, ref: row.reference })),
      ...db.all<{ reference: string }>('SELECT reference FROM quote_requests WHERE email = ?', [address]).map((row) => ({ type: 'quote' as const, ref: row.reference })),
      ...db.all<{ reference: string }>('SELECT reference FROM bookings WHERE email = ? COLLATE NOCASE', [address]).map((row) => ({ type: 'consultation' as const, ref: row.reference })),
    ])
    // The messages about this person's requests and quotations that were addressed to someone else (the owner's notifications) go too:
    // they hold no text of their own, but they point at records that are about to disappear.
    let deliveries = 0
    for (const request of db.all<{ id: string }>('SELECT id FROM quote_requests WHERE email = ?', [address])) deliveries += deleteDeliveriesOfRequest(db, request.id)
    deliveries += db.run('DELETE FROM email_deliveries WHERE recipient = ? COLLATE NOCASE', [address]).changes
    // The imported copy of the mailbox: what this person wrote, what was written to them (the address is looked for as a whole, never as a
    // pattern), and everything tied to the requests that are about to go. A message that belongs to no one else's request is not touched.
    let gmailMessages = db.run('DELETE FROM gmail_messages WHERE sender_address = ?', [address]).changes
    gmailMessages += db.run('DELETE FROM gmail_messages WHERE instr(lower(recipients_json), ?) > 0', [`"address":"${address}"`]).changes
    for (const row of db.all<{ id: string }>('SELECT id FROM inquiries WHERE email = ?', [address])) gmailMessages += db.run('DELETE FROM gmail_messages WHERE inquiry_id = ?', [row.id]).changes
    for (const row of db.all<{ id: string }>('SELECT id FROM quote_requests WHERE email = ?', [address])) gmailMessages += db.run('DELETE FROM gmail_messages WHERE quote_request_id = ?', [row.id]).changes
    const inquiries = db.run('DELETE FROM inquiries WHERE email = ?', [address]).changes
    // The request takes its items, notes, quotations, lines, links, questions and status-page entries with it (cascades); the history keeps one line per
    // event, with a reference and a status and nothing a person wrote.
    const quoteRequests = db.run('DELETE FROM quote_requests WHERE email = ?', [address]).changes
    // The consultation bookings made with this address, with their notes, links and e-mails.
    const bookings = deleteBookingsByEmail(app, address)
    const customers = deleteCustomersByEmail(app, address)
    return { inquiries, quoteRequests, bookings, deliveries, customers, gmailMessages }
  })
}
