import type { IncomingMessage } from 'node:http'
import type { AppContext, RequestCtx } from '../../context.ts'
import { LANGUAGES, redactedConfig } from '../../config.ts'
import { operationsData } from '../system/operations.ts'
import { migrationStatus } from '../../db/migrate.ts'
import { HttpError, notFound, validationFailed } from '../../http/errors.ts'
import { empty, json, textReply } from '../../http/reply.ts'
import type { RouteDef } from '../../http/router.ts'
import { permissionsOf, requirePermission } from '../auth/permissions.ts'
import { changePassword, listSessions, profile, revokeOtherSessions, revokeSession, savePreferences as saveAccountPreferences, UI_LANGUAGES } from '../auth/account.ts'
import { authenticate, clearedCookie, destroySession, sessionCookie } from '../auth/sessions.ts'
import * as catalog from '../catalog/admin.ts'
import type { ContentType } from '../catalog/repository.ts'
import * as translations from '../catalog/translations.ts'
import * as gmail from '../gmail/admin.ts'
import * as shopDocuments from '../shop/documents.ts'
import * as inquiries from '../inquiries/admin.ts'
import { INQUIRY_KINDS, INQUIRY_STATUSES, LIST_SORTS, type InquiryRow } from '../inquiries/repository.ts'
import * as notifications from '../notifications/admin.ts'
import type { DeliveryRow } from '../notifications/notifier.ts'
import * as quotes from '../quotes/admin.ts'
import * as lifecycle from '../quotes/lifecycle.ts'
import * as quotations from '../quotes/quotations.ts'
import type { QuoteRow } from '../quotes/repository.ts'
import { nextStatuses, PRIORITIES, REQUEST_STATUSES, REQUEST_TYPES, SOURCES } from '../quotes/status.ts'
import { audit, recentAudit } from '../system/audit.ts'
import { runMaintenance } from '../system/maintenance.ts'
import { dashboard } from './dashboard.ts'

/**
 * The administration's API, `/api/admin/*`. The administration itself is a separate application (src/admin/, built into
 * the website's files and served by this server at `/admin`) that does nothing but call these routes, so every rule
 * lives here: each route is thin (read the request, call the business function in modules/*\/admin.ts, which checks
 * the permission and the input, and serialise the result). Every route except the sign-in requires a session; every
 * state-changing request needs the session's CSRF token in `X-CSRF-Token` and a same-origin request (app.ts does both
 * before a handler runs). Nothing here is public: no route answers without a session, and none sends CORS headers.
 */

const session = (ctx: RequestCtx) => ctx.session!

const inquiryOut = (row: InquiryRow) => {
  const { ip_hash: _a, content_hash: _b, ...rest } = row
  return rest
}
const quoteOut = (row: QuoteRow) => {
  const { ip_hash: _a, content_hash: _b, ...rest } = row
  return rest
}
/** A request with everything the detail screen shows: the row without its fingerprints, plus the parts around it. */
const requestOut = (data: ReturnType<typeof quotes.detailForAdmin>) => {
  const { quote, ...around } = data
  return { ...quoteOut(quote), ...around }
}

function systemData(app: AppContext, who: ReturnType<typeof session>, request: IncomingMessage) {
  requirePermission(who, 'system:read')
  return {
    // The command center's first screen (PROMPT 25): backups, migrations and snapshots, disk, e-mail, the assistant, the network as seen, the deployment.
    operations: operationsData(app, request),
    config: redactedConfig(app.config),
    migrations: migrationStatus(app.db),
    stats: app.stats,
    email: app.notifier.summary(),
    failedDeliveries: app.db.all<DeliveryRow>("SELECT * FROM email_deliveries WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 10").map((row) => ({ id: row.id, kind: row.kind, status: row.status, attempts: row.attempts, lastError: row.last_error, updatedAt: row.updated_at })),
    audit: recentAudit(app, 15),
    hasDeployHook: app.config.deployHookUrl !== null,
  }
}

/** The session, as the application needs it at start-up: who, what they may do, their preferences, and the vocabularies the screens offer. */
function sessionOut(app: AppContext, who: ReturnType<typeof session>) {
  const me = profile(app, who)
  return {
    user: { email: me.email, role: me.role, permissions: permissionsOf(me.role), preferences: me.preferences },
    csrfToken: who.csrfToken,
    meta: {
      statuses: { inquiry: INQUIRY_STATUSES, quote: REQUEST_STATUSES },
      quoteMeta: { types: REQUEST_TYPES, priorities: PRIORITIES, sources: SOURCES },
      quotationsReady: app.notifier.canSendQuotations,
      // Where a request in each status may be moved by hand ("quote sent" is reached only by sending a quotation).
      quoteTransitions: Object.fromEntries(REQUEST_STATUSES.map((status) => [status, nextStatuses(status).filter((next) => next !== 'quote_sent')])),
      kinds: INQUIRY_KINDS,
      sorts: LIST_SORTS,
      languages: LANGUAGES,
      interfaceLanguages: UI_LANGUAGES,
      translationGroups: translations.TRANSLATION_GROUPS,
      idleMinutes: app.config.adminIdleMinutes,
      sessionHours: app.config.adminSessionHours,
      emailEnabled: app.notifier.enabled,
    },
  }
}

function documentCode(value: string): shopDocuments.DocumentCode {
  if (shopDocuments.isDocumentCode(value)) return value
  throw notFound('The document')
}

function contentType(value: string): ContentType {
  if (value === 'faq' || value === 'text' || value === 'project') return value
  throw notFound('The content type')
}

const PATCH_KEYS = ['status', 'notify', 'note', 'archived', 'addNote']
const QUOTE_PATCH_KEYS = [...PATCH_KEYS, 'inquiryId', 'show', 'internalNote', 'priority', 'update']

export function adminRoutes(_app: AppContext): RouteDef[] {
  const api = (method: RouteDef['method'], pattern: string, handler: RouteDef['handler'], limit?: RouteDef['limit']): RouteDef => ({ method, pattern, area: 'admin', auth: true, handler, ...(limit ? { limit } : {}) })

  return [
    // ---- the way in (no session yet) ----
    {
      method: 'POST',
      pattern: '/api/admin/login',
      area: 'admin',
      limit: 'login',
      handler: async (ctx) => {
        const body = await ctx.json()
        const result = await authenticate(ctx.app, typeof body.email === 'string' ? body.email : '', typeof body.password === 'string' ? body.password : '', ctx.ipHash, String(ctx.req.headers['user-agent'] ?? ''))
        const user = { email: result.user.email, role: result.user.role, permissions: permissionsOf(result.user.role), preferences: { language: result.user.ui_language, theme: result.user.ui_theme } }
        return json({ csrfToken: result.csrfToken, user }, { headers: { 'Set-Cookie': sessionCookie(ctx.app, result.token, result.maxAgeSeconds) } })
      },
    },

    // ---- session ----
    api('POST', '/api/admin/logout', (ctx) => {
      destroySession(ctx.app, session(ctx).tokenHash)
      return empty(204, { 'Set-Cookie': clearedCookie(ctx.app) })
    }),
    api('GET', '/api/admin/session', (ctx) => json(sessionOut(ctx.app, session(ctx)))),

    // ---- overview ----
    api('GET', '/api/admin/dashboard', (ctx) => json(dashboard(ctx.app, ctx.session))),

    // ---- messages ----
    api('GET', '/api/admin/inquiries', (ctx) => {
      const data = inquiries.listForAdmin(ctx.app, ctx.session, ctx.query)
      return json(data.rows.map(inquiryOut), { meta: { page: data.filters.page, pageSize: data.filters.pageSize, total: data.total } })
    }),
    api('GET', '/api/admin/inquiries/:id', (ctx) => {
      const data = inquiries.detailForAdmin(ctx.app, ctx.session, ctx.params.id)
      return json({ ...inquiryOut(data.inquiry), notes: data.notes, quotes: data.quotes, activity: data.activity })
    }),
    api('PATCH', '/api/admin/inquiries/:id', async (ctx) => {
      const body = await ctx.json()
      if (!Object.keys(body).every((key) => PATCH_KEYS.includes(key)) || Object.keys(body).length === 0) throw validationFailed({ body: 'invalid' })
      let notified = 'not_requested'
      if ('status' in body) notified = inquiries.changeStatus(ctx.app, ctx.session, ctx.params.id, { status: body.status, notify: body.notify === true, note: body.note }).notified
      if (typeof body.archived === 'boolean') inquiries.archive(ctx.app, ctx.session, ctx.params.id, body.archived)
      if ('addNote' in body) inquiries.addNote(ctx.app, ctx.session, ctx.params.id, body.addNote)
      const data = inquiries.detailForAdmin(ctx.app, ctx.session, ctx.params.id)
      return json({ ...inquiryOut(data.inquiry), notes: data.notes, quotes: data.quotes, activity: data.activity }, { meta: { notification: notified } })
    }),
    api('DELETE', '/api/admin/inquiries/:id', (ctx) => {
      inquiries.remove(ctx.app, ctx.session, ctx.params.id)
      return empty(204)
    }),

    // ---- quote requests ----
    api('GET', '/api/admin/quote-requests', (ctx) => {
      const data = quotes.listForAdmin(ctx.app, ctx.session, ctx.query)
      return json(data.rows.map((row) => ({ ...quoteOut(row), items: data.itemsOf[row.id] ?? [] })), { meta: { page: data.filters.page, pageSize: data.filters.pageSize, total: data.total } })
    }),
    api('GET', '/api/admin/quote-requests/export.csv', (ctx) => textReply(quotes.exportCsv(ctx.app, ctx.session, ctx.query), 'text/csv; charset=utf-8', 200, { 'Content-Disposition': 'attachment; filename="quote-requests.csv"' })),
    api('GET', '/api/admin/quote-requests/overview', (ctx) => json(quotes.overview(ctx.app, ctx.session))),
    api('POST', '/api/admin/quote-requests', async (ctx) => json(quoteOut(quotes.createByAdmin(ctx.app, ctx.session, await ctx.json(), null)), { status: 201 })),
    api('GET', '/api/admin/quote-requests/:id', (ctx) => json(requestOut(quotes.detailForAdmin(ctx.app, ctx.session, ctx.params.id)))),
    api('GET', '/api/admin/quote-requests/:id/export', (ctx) => json(quotes.exportOne(ctx.app, ctx.session, ctx.params.id))),
    api('GET', '/api/admin/quote-requests/:id/export.json', (ctx) => {
      const data = quotes.exportOne(ctx.app, ctx.session, ctx.params.id)
      return textReply(JSON.stringify(data, null, 2), 'application/json; charset=utf-8', 200, { 'Content-Disposition': `attachment; filename="${String(data.reference)}.json"` })
    }),
    api('PATCH', '/api/admin/quote-requests/:id', async (ctx) => {
      const body = await ctx.json()
      if (!Object.keys(body).every((key) => QUOTE_PATCH_KEYS.includes(key)) || Object.keys(body).length === 0) throw validationFailed({ body: 'invalid' })
      let notified = 'not_requested'
      if ('status' in body) notified = quotes.changeStatus(ctx.app, ctx.session, ctx.params.id, { status: body.status, notify: body.notify === true, show: body.show === true, note: body.note, internalNote: body.internalNote }).notified
      if ('priority' in body) quotes.setPriority(ctx.app, ctx.session, ctx.params.id, body.priority)
      if ('inquiryId' in body) quotes.linkInquiry(ctx.app, ctx.session, ctx.params.id, body.inquiryId)
      if (typeof body.archived === 'boolean') quotes.archive(ctx.app, ctx.session, ctx.params.id, body.archived)
      if ('addNote' in body) quotes.addNote(ctx.app, ctx.session, ctx.params.id, body.addNote)
      if ('update' in body) {
        const update = typeof body.update === 'object' && body.update !== null ? (body.update as Record<string, unknown>) : {}
        notified = quotes.postUpdate(ctx.app, ctx.session, ctx.params.id, { message: update.message, notify: update.notify === true }).notified
      }
      return json(requestOut(quotes.detailForAdmin(ctx.app, ctx.session, ctx.params.id)), { meta: { notification: notified } })
    }),
    api('POST', '/api/admin/quote-requests/:id/resend-confirmation', async (ctx) => {
      await ctx.json()
      return json(quotes.resendConfirmation(ctx.app, ctx.session, ctx.params.id), { status: 202 })
    }),
    api('POST', '/api/admin/quote-requests/:id/revoke-links', async (ctx) => {
      await ctx.json()
      return json(quotes.revokeLinks(ctx.app, ctx.session, ctx.params.id))
    }),
    api('POST', '/api/admin/quote-requests/:id/quotes', async (ctx) => {
      const body = await ctx.json()
      const draft = quotations.createDraft(ctx.app, ctx.session, ctx.params.id, { from: typeof body.from === 'string' ? body.from : null, reason: body.reason })
      return json(quotes.quotationDetail(ctx.app, ctx.session, draft.id), { status: 201 })
    }),
    api('POST', '/api/admin/inquiries/:id/quote-request', async (ctx) => json(quoteOut(quotes.createByAdmin(ctx.app, ctx.session, await ctx.json(), ctx.params.id)), { status: 201 })),

    // ---- quotations (versions of the offer for a request) ----
    api('GET', '/api/admin/quotes/:id', (ctx) => json(quotes.quotationDetail(ctx.app, ctx.session, ctx.params.id))),
    api('PUT', '/api/admin/quotes/:id', async (ctx) => {
      quotations.saveDraft(ctx.app, ctx.session, ctx.params.id, await ctx.json())
      return json(quotes.quotationDetail(ctx.app, ctx.session, ctx.params.id))
    }),
    api('DELETE', '/api/admin/quotes/:id', (ctx) => {
      quotations.discardDraft(ctx.app, ctx.session, ctx.params.id)
      return empty(204)
    }),
    api('POST', '/api/admin/quotes/:id/send', async (ctx) => {
      const body = await ctx.json()
      lifecycle.sendQuotation(ctx.app, ctx.session, ctx.params.id, { note: body.note })
      return json(quotes.quotationDetail(ctx.app, ctx.session, ctx.params.id))
    }),
    api('POST', '/api/admin/quotes/:id/resend', async (ctx) => {
      await ctx.json()
      lifecycle.resendQuotation(ctx.app, ctx.session, ctx.params.id)
      return json({ queued: true }, { status: 202 })
    }),
    api('POST', '/api/admin/quotes/:id/withdraw', async (ctx) => {
      await ctx.json()
      lifecycle.withdrawQuotation(ctx.app, ctx.session, ctx.params.id)
      return json(quotes.quotationDetail(ctx.app, ctx.session, ctx.params.id))
    }),
    api('DELETE', '/api/admin/quote-requests/:id', (ctx) => {
      quotes.remove(ctx.app, ctx.session, ctx.params.id)
      return empty(204)
    }),

    // ---- catalogue and content ----
    api('GET', '/api/admin/services', (ctx) => json(catalog.adminCatalog(ctx.app, ctx.session).services)),
    api('POST', '/api/admin/services', async (ctx) => json(catalog.createService(ctx.app, ctx.session, await ctx.json()), { status: 201 })),
    api('GET', '/api/admin/services/:slug', (ctx) => json(catalog.findService(ctx.app, ctx.params.slug))),
    api('PUT', '/api/admin/services/:slug', async (ctx) => json(catalog.updateService(ctx.app, ctx.session, ctx.params.slug, await ctx.json()))),
    api('DELETE', '/api/admin/services/:slug', (ctx) => {
      catalog.deleteService(ctx.app, ctx.session, ctx.params.slug)
      return empty(204)
    }),
    api('GET', '/api/admin/packages', (ctx) => json(catalog.adminCatalog(ctx.app, ctx.session).packages)),
    api('POST', '/api/admin/packages', async (ctx) => json(catalog.createPackage(ctx.app, ctx.session, await ctx.json()), { status: 201 })),
    api('GET', '/api/admin/packages/:code', (ctx) => json(catalog.findPackage(ctx.app, ctx.params.code))),
    api('PUT', '/api/admin/packages/:code', async (ctx) => json(catalog.updatePackage(ctx.app, ctx.session, ctx.params.code, await ctx.json()))),
    api('DELETE', '/api/admin/packages/:code', (ctx) => {
      catalog.deletePackage(ctx.app, ctx.session, ctx.params.code)
      return empty(204)
    }),
    api('GET', '/api/admin/extras', (ctx) => json(catalog.adminCatalog(ctx.app, ctx.session).extras)),
    api('POST', '/api/admin/extras', async (ctx) => json(catalog.createExtra(ctx.app, ctx.session, await ctx.json()), { status: 201 })),
    api('GET', '/api/admin/extras/:code', (ctx) => json(catalog.findExtra(ctx.app, ctx.params.code))),
    api('PUT', '/api/admin/extras/:code', async (ctx) => json(catalog.updateExtra(ctx.app, ctx.session, ctx.params.code, await ctx.json()))),
    api('DELETE', '/api/admin/extras/:code', (ctx) => {
      catalog.deleteExtra(ctx.app, ctx.session, ctx.params.code)
      return empty(204)
    }),
    api('GET', '/api/admin/content', (ctx) => {
      const type = ctx.query.get('type')
      return json(catalog.adminCatalog(ctx.app, ctx.session).content.filter((item) => !type || item.type === type))
    }),
    api('POST', '/api/admin/content', async (ctx) => json(catalog.createContent(ctx.app, ctx.session, await ctx.json()), { status: 201 })),
    api('GET', '/api/admin/content/:type/:slug', (ctx) => json(catalog.findContent(ctx.app, contentType(ctx.params.type), ctx.params.slug))),
    api('PUT', '/api/admin/content/:type/:slug', async (ctx) => json(catalog.updateContent(ctx.app, ctx.session, contentType(ctx.params.type), ctx.params.slug, await ctx.json()))),
    api('DELETE', '/api/admin/content/:type/:slug', (ctx) => {
      catalog.deleteContent(ctx.app, ctx.session, contentType(ctx.params.type), ctx.params.slug)
      return empty(204)
    }),
    api('PUT', '/api/admin/order/:kind', async (ctx) => {
      const kind = ctx.params.kind
      if (!(catalog.ORDERABLE as readonly string[]).includes(kind)) throw notFound('The list')
      catalog.reorder(ctx.app, ctx.session, kind as catalog.Orderable, (await ctx.json()).keys)
      return empty(204)
    }),

    // ---- the tier comparison and the FULL EXPERIENCE offer (documents with a draft and a published copy) ----
    api('GET', '/api/admin/shop/documents/:code', (ctx) => json(shopDocuments.getDocument(ctx.app, ctx.session, documentCode(ctx.params.code)))),
    api('PUT', '/api/admin/shop/documents/:code', async (ctx) => json(shopDocuments.saveDraft(ctx.app, ctx.session, documentCode(ctx.params.code), await ctx.json()))),
    api('POST', '/api/admin/shop/documents/:code/publish', (ctx) => json(shopDocuments.publishDocument(ctx.app, ctx.session, documentCode(ctx.params.code)))),
    api('POST', '/api/admin/shop/documents/:code/unpublish', (ctx) => json(shopDocuments.unpublishDocument(ctx.app, ctx.session, documentCode(ctx.params.code)))),

    // ---- translations ----
    api('GET', '/api/admin/translations', (ctx) => json(translations.overview(ctx.app, ctx.session, ctx.query))),
    api('PUT', '/api/admin/translations/:group/:key/:lang', async (ctx) => {
      if (!(translations.TRANSLATION_GROUPS as readonly string[]).includes(ctx.params.group)) throw notFound('The group')
      return json(translations.save(ctx.app, ctx.session, ctx.params.group as translations.TranslationGroup, ctx.params.key, ctx.params.lang, await ctx.json()))
    }),

    // ---- notifications ----
    api('GET', '/api/admin/notifications', (ctx) => json(notifications.overview(ctx.app, ctx.session, ctx.query))),
    api('POST', '/api/admin/notifications/checks', async (ctx) => {
      await ctx.json()
      return json(await notifications.runChecks(ctx.app, ctx.session))
    }),
    api('POST', '/api/admin/notifications/test', async (ctx) => {
      await ctx.json()
      return json(notifications.sendTest(ctx.app, ctx.session), { status: 202 })
    }),
    api('PUT', '/api/admin/notifications/preferences', async (ctx) => json(notifications.savePreferences(ctx.app, ctx.session, await ctx.json()))),
    api('POST', '/api/admin/notifications/deliveries/:id/retry', async (ctx) => {
      await ctx.json()
      notifications.retry(ctx.app, ctx.session, ctx.params.id)
      return json({ queued: true })
    }),

    // ---- settings and the administrator's own account ----
    api('GET', '/api/admin/settings', (ctx) => json({ profile: profile(ctx.app, ctx.session) })),
    api('PUT', '/api/admin/settings/preferences', async (ctx) => json(saveAccountPreferences(ctx.app, ctx.session, await ctx.json()))),
    api(
      'POST',
      '/api/admin/account/password',
      async (ctx) => json(await changePassword(ctx.app, ctx.session, await ctx.json())),
      // Guessing the current password is what an attacker with a stolen session would try: the sign-in limit applies here too.
      'login',
    ),
    api('GET', '/api/admin/sessions', (ctx) => json(listSessions(ctx.app, ctx.session))),
    api('POST', '/api/admin/sessions/revoke-others', async (ctx) => {
      await ctx.json()
      return json({ closed: revokeOtherSessions(ctx.app, ctx.session) })
    }),
    api('DELETE', '/api/admin/sessions/:id', (ctx) => {
      const { current } = revokeSession(ctx.app, ctx.session, ctx.params.id)
      return empty(204, current ? { 'Set-Cookie': clearedCookie(ctx.app) } : {})
    }),

    // ---- system (administrators only) ----
    api('GET', '/api/admin/system', (ctx) => json(systemData(ctx.app, session(ctx), ctx.req))),
    // The Gmail connection: what is known (no request to Google), and a real check (one request to Google). Status only.
    api('GET', '/api/admin/gmail/status', (ctx) => json(gmail.gmailStatus(ctx.app, ctx.session))),
    api('POST', '/api/admin/gmail/check', async (ctx) => {
      await ctx.json()
      return json(await gmail.gmailCheck(ctx.app, ctx.session))
    }),
    // The mailbox's messages (step 3): a manual synchronisation, and what it stored. Placing a message on a request is by hand.
    api('GET', '/api/admin/gmail/sync-status', (ctx) => json(gmail.syncStatus(ctx.app, ctx.session))),
    api('POST', '/api/admin/gmail/sync', async (ctx) => json(await gmail.runSync(ctx.app, ctx.session, await ctx.json()))),
    api('GET', '/api/admin/gmail/unassigned', (ctx) => {
      const page = gmail.unassignedMessages(ctx.app, ctx.session, ctx.query)
      return json(page.messages, { meta: { total: page.total, limit: page.limit, offset: page.offset } })
    }),
    api('GET', '/api/admin/gmail/messages/:id', (ctx) => json(gmail.readMessage(ctx.app, ctx.session, ctx.params.id))),
    api('PUT', '/api/admin/gmail/messages/:id/association', async (ctx) => json(gmail.associateMessage(ctx.app, ctx.session, ctx.params.id, await ctx.json()))),
    api('DELETE', '/api/admin/gmail/messages/:id/association', (ctx) => json(gmail.unassociateMessage(ctx.app, ctx.session, ctx.params.id))),
    api('GET', '/api/admin/inquiries/:id/emails', (ctx) => {
      const page = gmail.messagesOf(ctx.app, ctx.session, 'inquiry', ctx.params.id, ctx.query)
      return json(page.messages, { meta: { total: page.total, limit: page.limit, offset: page.offset } })
    }),
    api('GET', '/api/admin/quote-requests/:id/emails', (ctx) => {
      const page = gmail.messagesOf(ctx.app, ctx.session, 'quote_request', ctx.params.id, ctx.query)
      return json(page.messages, { meta: { total: page.total, limit: page.limit, offset: page.offset } })
    }),
    api('POST', '/api/admin/system/maintenance', async (ctx) => {
      await ctx.json()
      const who = requirePermission(ctx.session, 'system:write')
      const result = runMaintenance(ctx.app)
      audit(ctx.app, who, 'system.maintenance', 'system', null, { ...result })
      return json(result)
    }),
    api('POST', '/api/admin/system/publish', async (ctx) => {
      await ctx.json()
      const who = requirePermission(ctx.session, 'system:write')
      const hook = ctx.app.config.deployHookUrl
      if (!hook) throw new HttpError(409, 'conflict', 'No publish hook is configured (DEPLOY_HOOK_URL).')
      let ok = false
      try {
        ok = (await fetch(hook, { method: 'POST', signal: AbortSignal.timeout(10_000) })).ok
      } catch {
        ok = false
      }
      audit(ctx.app, who, ok ? 'site.publish' : 'site.publish_failed', 'system', null)
      if (!ok) throw new HttpError(502, 'bad_gateway', 'The publish hook did not accept the request.')
      return json({ published: true })
    }),
  ]
}
