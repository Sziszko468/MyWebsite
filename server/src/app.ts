import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import type { Config } from './config.ts'
import type { AppContext, Handler, RequestCtx, Stats } from './context.ts'
import type { Database } from './db/database.ts'
import { DatabaseUnavailableError, ConstraintError, HttpError, csrfFailed, notFound, unauthorized } from './http/errors.ts'
import { Limiters } from './http/rateLimit.ts'
import { canonicalRedirect } from './http/canonical.ts'
import { clientIp, parseCookies, readBody, readForm, readJson } from './http/request.ts'
import { empty, errorReply, type Reply } from './http/reply.ts'
import { Router, type RouteDef } from './http/router.ts'
import { corsHeaders, PREFLIGHT_HEADERS, securityHeaders } from './http/security.ts'
import { hmacHex } from './lib/crypto.ts'
import { redactText, registerSecret, type Logger } from './lib/logger.ts'
import type { Clock } from './lib/time.ts'
import { adminRoutes } from './modules/admin/routes.ts'
import { Assistant, type ModelProvider } from './modules/ai/gateway.ts'
import { aiRoutes } from './modules/ai/routes.ts'
import { adminAssistantRoutes } from './modules/ai/adminassistant/routes.ts'
import { analyticsRoutes } from './modules/analytics/routes.ts'
import { automationRoutes } from './modules/ai/automation/routes.ts'
import { automationCenterRoutes } from './modules/automation/routes.ts'
import { originIsThisHost, resolveSession, sameOrigin, sessionCookieName, verifySessionCsrf } from './modules/auth/sessions.ts'
import { consultationIndexable } from './modules/bookings/public.ts'
import { bookingRoutes } from './modules/bookings/routes.ts'
import { catalogRoutes } from './modules/catalog/routes.ts'
import { customerRoutes } from './modules/customers/routes.ts'
import { workRoutes } from './modules/projectwork/routes.ts'
import { communicationRoutes } from './modules/communications/routes.ts'
import { deliverableRoutes } from './modules/deliverables/routes.ts'
import { clientCookieName, resolveClientSession, verifyClientCsrf } from './modules/customers/sessions.ts'
import { contactRoutes } from './modules/contact/routes.ts'
import { createGmailApiClient } from './modules/gmail/api.ts'
import { GmailSync } from './modules/gmail/sync.ts'
import { createGmailTokenService } from './modules/gmail/tokenService.ts'
import { EmailChecks, type DnsResolver } from './modules/notifications/checks.ts'
import { Notifier } from './modules/notifications/notifier.ts'
import { emailRoutes } from './modules/notifications/routes.ts'
import type { Mailer } from './modules/notifications/mailer.ts'
import type { FetchLike } from './modules/notifications/resend.ts'
import { profileRoutes } from './modules/profile/routes.ts'
import { projectRoutes } from './modules/projects/routes.ts'
import { livePages } from './modules/projects/service.ts'
import { quoteRoutes } from './modules/quotes/routes.ts'
import { healthRoutes } from './modules/system/health.ts'
import { languageRedirect } from './modules/system/language.ts'
import { liveSitemap } from './modules/system/sitemap.ts'
import { serveAdminApp, serveStatic } from './modules/system/static.ts'

/** Whether the project page `/<lang>/work/<slug>/` exists right now: the project is published, has a page of its own, and has something to say in that language. */
function projectPageExists(app: AppContext, slug: string, language: string): boolean {
  return (livePages(app).get(slug) ?? []).includes(language as 'hu' | 'en' | 'nl')
}

/**
 * The composition root: it builds the context (database, clock, limiters, notifier), registers every module's
 * routes and turns a Node request into a `Reply`. This is the only place that knows the order of a request's life:
 * address and id, global limit, CORS, route match, route limit, session and CSRF for the admin, handler, error
 * to envelope, headers, log. `createApp` is what the tests build with an in-memory database; `main.ts` builds
 * the real one.
 */

export interface AppDeps {
  config: Config
  db: Database
  clock: Clock
  log: Logger
  mailer: Mailer | null
  /** For the e-mail checks: the way they reach a provider's and Cloudflare's APIs and the public DNS (tests pass fakes; the defaults are the real ones). */
  fetch?: FetchLike
  dns?: DnsResolver
  /** Where the assistant's model comes from; tests pass a mock, production leaves it out and the configured Anthropic model is used. */
  aiModel?: ModelProvider
}

export interface App {
  context: AppContext
  server: Server
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>
  /** The registered routes, as they are (the route coverage test discovers the administration's from here). */
  routes(): readonly RouteDef[]
  /** Starts background work (the outbox timer). */
  start(): void
  close(): Promise<void>
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/

export function createApp(deps: AppDeps): App {
  const { config, db, clock, log } = deps
  // Whatever a provider's error text or a library's exception quotes of these is masked in every log line and every stored reason.
  for (const secret of [config.email.apiKey, config.email.webhookSecret, config.email.smtp?.password, config.email.cloudflare?.apiToken, config.ai.apiKey, config.gmail.clientSecret, config.gmail.refreshToken, config.backup.encryptionKey?.toString('base64'), config.backup.encryptionKey?.toString('hex')]) registerSecret(secret)
  const stats: Stats = { startedAt: Date.now(), requests: 0, clientErrors: 0, serverErrors: 0, rateLimited: 0 }
  const limiters = new Limiters(clock, config.rateLimitsEnabled)
  const notifier = new Notifier({ db, config, clock, log, mailer: deps.mailer })
  const emailChecks = new EmailChecks({ config, db, clock, log, fetch: deps.fetch, dns: deps.dns })
  // The Gmail connection is built once, here, from the one configuration: its token cache and its last check belong to the process.
  const gmail = createGmailTokenService(config.gmail, { fetch: deps.fetch, clock, log })
  const context = { config, db, clock, log, limiters, notifier, emailChecks, gmail, stats } as AppContext
  context.assistant = new Assistant(context, deps.aiModel ?? null)
  // The Gmail API and the synchronisation that uses it: built once, over the token service above and the same injected fetch.
  context.gmailSync = new GmailSync({ config: config.gmail, db, clock, log, api: createGmailApiClient(gmail, { fetch: deps.fetch }) })

  const router = new Router()
  router.add(...healthRoutes(context), ...contactRoutes(context), ...quoteRoutes(context), ...bookingRoutes(context), ...customerRoutes(context), ...workRoutes(context), ...deliverableRoutes(context), ...communicationRoutes(context), ...catalogRoutes(context), ...projectRoutes(context), ...profileRoutes(context), ...emailRoutes(context), ...aiRoutes(context), ...adminAssistantRoutes(), ...automationRoutes(), ...automationCenterRoutes(), ...analyticsRoutes(), ...adminRoutes(context))

  const sweeper = setInterval(() => {
    limiters.sweep()
    context.assistant.sweep()
  }, 60_000)
  sweeper.unref()

  function toReply(error: unknown, requestId: string, requestLog: Logger): Reply {
    if (error instanceof HttpError) return errorReply(error, requestId)
    if (error instanceof DatabaseUnavailableError) {
      requestLog.error('database unavailable', { error })
      return errorReply(new HttpError(503, 'service_unavailable', 'The service is temporarily unavailable.', { headers: { 'Retry-After': '30' } }), requestId)
    }
    requestLog.error('unhandled error', { error: error instanceof Error ? { name: error.name, message: redactText(error.message) } : 'unknown', constraint: error instanceof ConstraintError ? error.kind : undefined })
    return errorReply(new HttpError(500, 'internal_error', 'Something went wrong on our side.'), requestId)
  }

  async function dispatch(ctx: RequestCtx, def: RouteDef): Promise<Reply> {
    const { app } = ctx
    if (def.limit) app.limiters.check(def.limit, ctx.ip)

    if (def.area === 'api') {
      const unsafe = !SAFE.has(ctx.method)
      // A browser on another site cannot read an answer without CORS, but it could still send a request: refuse it.
      // A page of this very server (the website served from the same process) is not another site.
      if (unsafe && ctx.origin && !app.config.corsOrigins.includes(ctx.origin) && !originIsThisHost(ctx, ctx.origin) && !def.auth) throw new HttpError(403, 'origin_not_allowed', 'This origin is not allowed to use the API.')
    }
    if (def.area === 'admin' && !SAFE.has(ctx.method) && !sameOrigin(ctx)) throw new HttpError(403, 'origin_not_allowed', 'Requests must come from the admin pages.')
    if (def.area === 'portal') {
      // The client portal's API carries a cookie, so it is same-origin only, like the administration's: a page of another site cannot make the browser change anything.
      if (!SAFE.has(ctx.method) && !sameOrigin(ctx)) throw new HttpError(403, 'origin_not_allowed', 'Requests must come from the portal pages.')
      if (def.customerAuth) {
        // The customer is whoever the cookie says, and nothing in the request can say otherwise.
        ctx.customer = resolveClientSession(app, ctx.cookies[clientCookieName(app)])
        if (!ctx.customer) throw unauthorized()
        if (!SAFE.has(ctx.method)) {
          const header = ctx.req.headers['x-csrf-token']
          if (!verifyClientCsrf(ctx.customer, typeof header === 'string' ? header : null)) throw csrfFailed()
        }
      }
    }

    if (def.auth) {
      app.limiters.check('admin', ctx.ip)
      ctx.session = resolveSession(app, ctx.cookies[sessionCookieName(app)])
      if (!ctx.session) throw unauthorized()
      if (!SAFE.has(ctx.method)) {
        const header = ctx.req.headers['x-csrf-token']
        const token = typeof header === 'string' ? header : String((await ctx.form().catch(() => new URLSearchParams())).get('_csrf') ?? '')
        if (!verifySessionCsrf(ctx.session, token || null)) throw csrfFailed()
      }
    }
    const handler: Handler = def.handler
    return handler(ctx)
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = performance.now()
    stats.requests += 1
    const inbound = req.headers['x-request-id']
    const requestId = typeof inbound === 'string' && REQUEST_ID.test(inbound) ? inbound : randomUUID()
    const ip = clientIp(req, config.trustProxy)
    const requestLog = log.child({ requestId })
    let area: RouteDef['area'] = 'api'
    let label = 'unmatched'
    let reply: Reply
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : null
    const method = (req.method ?? 'GET').toUpperCase()

    try {
      if ((req.url ?? '').length > 2048) throw new HttpError(414, 'not_found', 'The address is too long.')
      const url = new URL(req.url ?? '/', 'http://localhost')
      area = url.pathname === '/admin' || url.pathname.startsWith('/admin/') || url.pathname.startsWith('/api/admin/') ? 'admin' : url.pathname.startsWith('/api/portal/') ? 'portal' : url.pathname.startsWith('/api/') ? 'api' : 'static'
      limiters.check('global', ip)
      const redirect = area === 'static' && config.staticDir ? languageRedirect({ countryHeader: config.countryHeader, method, pathname: url.pathname, search: url.search, headers: req.headers }) : null
      // PROMPT 25: with CANONICAL_REDIRECT on, a page asked for on another host than PUBLIC_URL's is sent to PUBLIC_URL (http/canonical.ts).
      const canonical = config.canonicalRedirect && config.publicUrl ? canonicalRedirect({ publicUrl: config.publicUrl, method, host: req.headers.host, pathname: url.pathname, search: url.search }) : null

      let formCache: Promise<URLSearchParams> | null = null
      // A client that closes the connection before the response was written completely cancels what the request started.
      const gone = new AbortController()
      res.on('close', () => {
        if (!res.writableFinished) gone.abort()
      })
      const ctx: RequestCtx = {
        app: context,
        req,
        method,
        path: url.pathname,
        query: url.searchParams,
        params: {},
        ip,
        ipHash: hmacHex(config.appSecret, ip),
        requestId,
        log: requestLog,
        cookies: parseCookies(req.headers.cookie),
        origin,
        session: null,
        customer: null,
        json: () => readJson(req, config.bodyLimitBytes),
        form: () => (formCache ??= readForm(req, config.bodyLimitBytes)),
        raw: () => readBody(req, config.bodyLimitBytes),
        body: (limit) => readBody(req, limit),
        signal: gone.signal,
      }

      if (canonical !== null) {
        label = 'canonical'
        reply = empty(canonical.status, canonical.headers)
      } else if (method === 'OPTIONS') {
        const cors = area === 'api' ? corsHeaders(origin, config) : null
        reply = cors ? empty(204, { ...cors, ...PREFLIGHT_HEADERS }) : empty(204)
        label = 'preflight'
      } else {
        const match = router.match(method === 'HEAD' ? 'GET' : method, url.pathname)
        if (match.kind === 'found') {
          label = match.def.pattern
          area = match.def.area
          ctx.params = match.params
          reply = await dispatch(ctx, match.def)
          if (area === 'api') {
            const cors = corsHeaders(origin, config)
            if (cors) reply = { ...reply, headers: { ...reply.headers, ...cors } }
          }
        } else if (match.kind === 'method') {
          throw new HttpError(405, 'method_not_allowed', 'This method is not allowed here.', { headers: { Allow: match.allowed.join(', ') } })
        } else if (redirect !== null) {
          // An address without a language, with COUNTRY_HEADER set: the visitor's language (the same rule as the edge Worker's).
          label = 'language'
          reply = redirect
        } else if (area === 'static' && config.staticDir && (method === 'GET' || method === 'HEAD')) {
          // The sitemap is a live answer: the built one, with the project pages that exist now (an unpublished project is not in it).
          let served = url.pathname === '/sitemap.xml' ? liveSitemap(context, config.staticDir) : null
          served ??= serveStatic(config.staticDir, url.pathname, url.search)
          // A project page exists only while the project is published, has a page of its own and has something to say in that language.
          // The build's prerendered file is not the truth: after an unpublish it is a stale, indexable page, so it is not served.
          // A project published after the site was built has no prerendered page: answer with the Work page's shell (200) so the browser
          // starts the application, which draws the project from the API.
          const projectPage = /^\/(hu|en|nl)\/work\/([a-z0-9][a-z0-9-]{1,59})\/?$/.exec(url.pathname)
          if (projectPage && !['preview', 'new'].includes(projectPage[2])) {
            if (!projectPageExists(context, projectPage[2], projectPage[1])) {
              const missing = serveStatic(config.staticDir, '/404.html')
              if (missing) served = { ...missing, status: 404, headers: { ...missing.headers, 'X-Robots-Tag': 'noindex' } }
            } else if (!served || served.status === 404) {
              const shell = serveStatic(config.staticDir, `/${projectPage[1]}/work/`)
              if (shell && shell.status === 200) served = shell
            }
          }
          // A customer's private page (`/hu/quote/<secret>`, `/hu/request/<secret>`) is never prerendered, whatever the secret is: the same quiet
          // shell answers for every address, is never cached or indexed, and the application then asks the API with the secret.
          const customerPage = /^\/(hu|en|nl)\/(quote|request)\/[A-Za-z0-9_-]{20,64}\/?$/.exec(url.pathname)
          if (customerPage && (!served || served.status === 404)) {
            const shell = serveStatic(config.staticDir, `/${customerPage[1]}/${customerPage[2]}/`)
            if (shell && shell.status === 200) served = { ...shell, headers: { ...shell.headers, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' } }
          }
          // A preview link (`/hu/work/preview/link/<secret>`, PROMPT 22) is the same kind of page: never prerendered, answered with the Work page's shell,
          // never cached or indexed, and without a referrer, so the secret in the address does not travel further. The application asks the API with it.
          const previewLink = /^\/(hu|en|nl)\/work\/preview\/link\/[A-Za-z0-9_-]{20,64}\/?$/.exec(url.pathname)
          if (previewLink && (!served || served.status === 404)) {
            const shell = serveStatic(config.staticDir, `/${previewLink[1]}/work/`)
            if (shell && shell.status === 200) served = { ...shell, headers: { ...shell.headers, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' } }
          }
          // A customer's booking page (`/hu/consultation/booking/<secret>`) is the same kind of private page: the application's quiet shell, never cached or indexed,
          // never carrying the address to another site.
          const bookingPage = /^\/(hu|en|nl)\/consultation\/booking\/[A-Za-z0-9_-]{20,64}\/?$/.exec(url.pathname)
          if (bookingPage && (!served || served.status === 404)) {
            const shell = serveStatic(config.staticDir, `/${bookingPage[1]}/consultation/booking/`)
            if (shell && shell.status === 200) served = { ...shell, headers: { ...shell.headers, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' } }
          }
          // The client portal (`/hu/client-portal/`, and every address below it: a project, the account, the page that opens a sign-in link) is one application
          // shell. It is never prerendered with anyone's data, never cached or indexed, and never carries its address to another site.
          const portalPage = /^\/(hu|en|nl)\/client-portal(?:\/[A-Za-z0-9_\-/]*)?$/.exec(url.pathname)
          if (portalPage) {
            const shell = serveStatic(config.staticDir, `/${portalPage[1]}/client-portal/`)
            if (shell && shell.status === 200) served = { ...shell, headers: { ...shell.headers, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' } }
          }
          // The booking page itself says so, and is not listed, while booking is not open: the prerendered page cannot know, the backend does. The sitemap asks
          // the same question (`consultationIndexable`), so the page and the sitemap never disagree.
          const consultationPage = /^\/(hu|en|nl)\/consultation\/?$/.exec(url.pathname)
          if (consultationPage && served && served.status === 200 && !consultationIndexable(context)) served = { ...served, headers: { ...served.headers, 'X-Robots-Tag': 'noindex' } }
          if (!served) throw notFound('The address')
          label = 'static'
          reply = served
        } else if (area === 'static' && config.staticDir) {
          throw new HttpError(405, 'method_not_allowed', 'This method is not allowed here.', { headers: { Allow: 'GET, HEAD' } })
        } else if (area === 'admin' && !url.pathname.startsWith('/api/') && (method === 'GET' || method === 'HEAD')) {
          // `/admin` and everything below it is the administration application; it routes its own addresses in the browser.
          label = 'admin-app'
          reply = serveAdminApp(config.staticDir)
        } else {
          throw notFound('The address')
        }
      }
    } catch (error) {
      reply = toReply(error, requestId, requestLog)
      if (reply.status === 429) stats.rateLimited += 1
    }

    if (reply.status >= 500) stats.serverErrors += 1
    else if (reply.status >= 400) stats.clientErrors += 1
    if (reply.stream && method !== 'HEAD' && !res.headersSent) {
      // A streamed answer: headers now, then each chunk as it arrives; the stream is cancelled if the client leaves.
      res.writeHead(reply.status, { ...securityHeaders(area, config), ...reply.headers, 'X-Request-Id': requestId, 'X-Accel-Buffering': 'no' })
      res.flushHeaders()
      const reader = reply.stream.getReader()
      res.on('close', () => void reader.cancel().catch(() => undefined))
      try {
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          if (!res.write(chunk.value)) await new Promise<void>((resolve) => res.once('drain', resolve).once('close', resolve))
          if (res.destroyed) break
        }
        res.end()
      } catch (error) {
        requestLog.warn('streamed response failed', { error: error instanceof Error ? { name: error.name, message: redactText(error.message) } : 'unknown' })
        res.destroy()
      }
      requestLog.info('request', { method, route: label, status: reply.status, ms: Math.round(performance.now() - started) })
      return
    }
    if (reply.stream) void reply.stream.cancel().catch(() => undefined)
    const body = method === 'HEAD' || reply.status === 204 || reply.status === 304 ? '' : reply.body
    const headers: Record<string, string | number> = {
      ...securityHeaders(area, config),
      ...reply.headers,
      'Content-Length': Buffer.byteLength(body),
      'X-Request-Id': requestId,
    }
    if (!res.headersSent) {
      res.writeHead(reply.status, headers)
      res.end(body)
    }
    requestLog.info('request', { method, route: label, status: reply.status, ms: Math.round(performance.now() - started) })
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      log.error('request handler failed', { error })
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end('{"error":{"code":"internal_error","message":"Something went wrong on our side."}}')
    })
  })
  server.requestTimeout = 30_000
  server.headersTimeout = 15_000
  server.keepAliveTimeout = 5_000

  return {
    context,
    server,
    handle,
    routes: () => router.list(),
    start: () => notifier.start(),
    async close() {
      clearInterval(sweeper)
      await notifier.stop()
      // The assistant first: no new answer is accepted, the ones being written get a few seconds to finish, and what is left is cancelled and
      // reconciled (so no reservation stays hanging and what was paid for is booked) while the database is still open.
      await context.assistant.shutdown().catch((error) => log.error('error while stopping the assistant', { error }))
      // Stop accepting, drop connections nobody is using, let the requests in progress finish; after a grace period cut what is left.
      await new Promise<void>((resolve) => {
        if (!server.listening) return resolve()
        const cut = setTimeout(() => server.closeAllConnections?.(), 5000)
        cut.unref()
        server.close(() => {
          clearTimeout(cut)
          resolve()
        })
        server.closeIdleConnections?.()
      })
    },
  }
}
