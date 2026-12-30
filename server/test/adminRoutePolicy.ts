/**
 * The access policy of the administration (PROMPT 25): for every route the server registers under `/api/admin`, who may call it.
 * `adminRoutes.test.ts` finds the routes by asking the router, so a route that is added without a line here makes that test fail, and
 * a line that no route matches any more does too. The test then checks each line against the running server: no session is 401,
 * a state-changing call without the CSRF token or from another origin is 403, an editor gets 403 exactly where the policy says
 * `admin`, and an administrator is never answered with a server error.
 *
 *   public         no session needed (only the sign-in itself; it must be rate limited)
 *   authenticated  any signed-in user: an editor and an administrator
 *   admin          an administrator only; an editor is answered 403 (modules/auth/permissions.ts: the delete and system permissions)
 *
 * Choosing a level for a new route is the point of the file: write the line by hand, and mean it. The levels are what the code does today
 * (they were read from the running server, then checked against the `requirePermission` calls of the modules); changing a line here
 * without changing the module is a failing test, not a change of policy.
 */
export type Access = 'public' | 'authenticated' | 'admin'

export const ADMIN_ROUTE_POLICY: Record<string, Access> = {
  'GET /api/admin/bookings': 'authenticated',
  'GET /api/admin/bookings/:id': 'authenticated',
  'GET /api/admin/bookings/:id/days': 'authenticated',
  'POST /api/admin/bookings/:id/actions': 'authenticated',
  'GET /api/admin/booking-config': 'authenticated',
  'PUT /api/admin/booking-settings': 'admin',
  'PUT /api/admin/booking-hours': 'admin',
  'POST /api/admin/consultation-types': 'admin',
  'PUT /api/admin/consultation-types/:code': 'admin',
  'GET /api/admin/projects': 'authenticated',
  'POST /api/admin/projects': 'authenticated',
  'GET /api/admin/project-settings': 'authenticated',
  'PUT /api/admin/project-settings': 'authenticated',
  'PUT /api/admin/project-order': 'authenticated',
  'GET /api/admin/project-preview': 'authenticated',
  'GET /api/admin/projects/:id': 'authenticated',
  'PUT /api/admin/projects/:id': 'authenticated',
  'PATCH /api/admin/projects/:id': 'authenticated',
  'DELETE /api/admin/projects/:id': 'admin',
  'GET /api/admin/projects/:id/preview': 'authenticated',
  'POST /api/admin/projects/:id/duplicate': 'authenticated',
  'GET /api/admin/projects/:id/preview-links': 'authenticated',
  'POST /api/admin/projects/:id/preview-links': 'authenticated',
  'DELETE /api/admin/projects/:id/preview-links/:link': 'authenticated',
  'POST /api/admin/projects/:id/publish': 'authenticated',
  'POST /api/admin/projects/:id/unpublish': 'authenticated',
  'POST /api/admin/projects/:id/archive': 'authenticated',
  'POST /api/admin/projects/:id/restore': 'authenticated',
  'GET /api/admin/media': 'authenticated',
  'POST /api/admin/media': 'authenticated',
  'GET /api/admin/media-storage': 'authenticated',
  'PUT /api/admin/media/:id': 'authenticated',
  'POST /api/admin/media/:id/replace': 'authenticated',
  'DELETE /api/admin/media/:id': 'admin',
  'GET /api/admin/texts': 'authenticated',
  'PUT /api/admin/texts/:key': 'authenticated',
  'GET /api/admin/profile': 'authenticated',
  'PUT /api/admin/profile': 'authenticated',
  'DELETE /api/admin/profile': 'authenticated',
  'GET /api/admin/ai': 'admin',
  'PUT /api/admin/ai/settings': 'admin',
  'POST /api/admin/ai/connection-test': 'admin',
  'POST /api/admin/ai/alerts/acknowledge': 'admin',
  'GET /api/admin/ai/usage': 'admin',
  'POST /api/admin/ai/knowledge/refresh': 'admin',
  'POST /api/admin/login': 'public',
  'POST /api/admin/logout': 'authenticated',
  'GET /api/admin/session': 'authenticated',
  'GET /api/admin/dashboard': 'authenticated',
  'GET /api/admin/inquiries': 'authenticated',
  'GET /api/admin/inquiries/:id': 'authenticated',
  'PATCH /api/admin/inquiries/:id': 'authenticated',
  'DELETE /api/admin/inquiries/:id': 'admin',
  'GET /api/admin/quote-requests': 'authenticated',
  'GET /api/admin/quote-requests/export.csv': 'authenticated',
  'GET /api/admin/quote-requests/overview': 'authenticated',
  'POST /api/admin/quote-requests': 'authenticated',
  'GET /api/admin/quote-requests/:id': 'authenticated',
  'GET /api/admin/quote-requests/:id/export': 'authenticated',
  'GET /api/admin/quote-requests/:id/export.json': 'authenticated',
  'PATCH /api/admin/quote-requests/:id': 'authenticated',
  'POST /api/admin/quote-requests/:id/resend-confirmation': 'authenticated',
  'POST /api/admin/quote-requests/:id/revoke-links': 'authenticated',
  'POST /api/admin/quote-requests/:id/quotes': 'authenticated',
  'POST /api/admin/inquiries/:id/quote-request': 'authenticated',
  'GET /api/admin/quotes/:id': 'authenticated',
  'PUT /api/admin/quotes/:id': 'authenticated',
  'DELETE /api/admin/quotes/:id': 'authenticated',
  'POST /api/admin/quotes/:id/send': 'authenticated',
  'POST /api/admin/quotes/:id/resend': 'authenticated',
  'POST /api/admin/quotes/:id/withdraw': 'authenticated',
  'DELETE /api/admin/quote-requests/:id': 'admin',
  'GET /api/admin/services': 'authenticated',
  'POST /api/admin/services': 'authenticated',
  'GET /api/admin/services/:slug': 'authenticated',
  'PUT /api/admin/services/:slug': 'authenticated',
  'DELETE /api/admin/services/:slug': 'admin',
  'GET /api/admin/packages': 'authenticated',
  'POST /api/admin/packages': 'authenticated',
  'GET /api/admin/packages/:code': 'authenticated',
  'PUT /api/admin/packages/:code': 'authenticated',
  'DELETE /api/admin/packages/:code': 'admin',
  'GET /api/admin/extras': 'authenticated',
  'POST /api/admin/extras': 'authenticated',
  'GET /api/admin/extras/:code': 'authenticated',
  'PUT /api/admin/extras/:code': 'authenticated',
  'DELETE /api/admin/extras/:code': 'admin',
  'GET /api/admin/content': 'authenticated',
  'POST /api/admin/content': 'authenticated',
  'GET /api/admin/content/:type/:slug': 'authenticated',
  'PUT /api/admin/content/:type/:slug': 'authenticated',
  'DELETE /api/admin/content/:type/:slug': 'admin',
  'PUT /api/admin/order/:kind': 'authenticated',
  'GET /api/admin/shop/documents/:code': 'authenticated',
  'PUT /api/admin/shop/documents/:code': 'authenticated',
  'POST /api/admin/shop/documents/:code/publish': 'authenticated',
  'POST /api/admin/shop/documents/:code/unpublish': 'authenticated',
  'GET /api/admin/translations': 'authenticated',
  'PUT /api/admin/translations/:group/:key/:lang': 'authenticated',
  'GET /api/admin/notifications': 'authenticated',
  'POST /api/admin/notifications/checks': 'admin',
  'POST /api/admin/notifications/test': 'admin',
  'PUT /api/admin/notifications/preferences': 'admin',
  'POST /api/admin/notifications/deliveries/:id/retry': 'authenticated',
  'GET /api/admin/settings': 'authenticated',
  'PUT /api/admin/settings/preferences': 'authenticated',
  'POST /api/admin/account/password': 'authenticated',
  'GET /api/admin/sessions': 'authenticated',
  'POST /api/admin/sessions/revoke-others': 'authenticated',
  'DELETE /api/admin/sessions/:id': 'authenticated',
  'GET /api/admin/system': 'admin',
  'POST /api/admin/system/maintenance': 'admin',
  'POST /api/admin/system/publish': 'admin',
  // Client portal: customers and their projects (clients:read and clients:projects for both roles; clients:write and system:write for the administrator).
  'GET /api/admin/client-settings': 'authenticated',
  'PUT /api/admin/client-settings': 'admin',
  'GET /api/admin/clients': 'authenticated',
  'POST /api/admin/clients': 'admin',
  'GET /api/admin/clients/:id': 'authenticated',
  'POST /api/admin/clients/:id/actions': 'admin',
  'POST /api/admin/clients/:id/links': 'admin',
  'DELETE /api/admin/clients/:id/links/:linkId': 'admin',
  'POST /api/admin/clients/:id/projects': 'admin',
  'GET /api/admin/client-projects/:id': 'authenticated',
  'PATCH /api/admin/client-projects/:id': 'authenticated',
  'POST /api/admin/client-projects/:id/status': 'authenticated',
  'POST /api/admin/client-projects/:id/milestones': 'authenticated',
  'PATCH /api/admin/client-projects/:id/milestones/:milestoneId': 'authenticated',
  'DELETE /api/admin/client-projects/:id/milestones/:milestoneId': 'authenticated',
  'POST /api/admin/client-projects/:id/updates': 'authenticated',
  'POST /api/admin/client-projects/:id/notes': 'authenticated',
  'POST /api/admin/client-projects/:id/documents/:documentId/publish': 'authenticated',
  // Project work and timeline (PROMPT 26): the task categories and the settings are the administrator's.
  'GET /api/admin/client-projects/:id/work': 'authenticated',
  'GET /api/admin/work/tasks': 'authenticated',
  'POST /api/admin/client-projects/:id/tasks': 'authenticated',
  'POST /api/admin/client-projects/:id/tasks/bulk-status': 'authenticated',
  'POST /api/admin/client-projects/:id/tasks/reorder': 'authenticated',
  'GET /api/admin/client-projects/:id/tasks/:taskId': 'authenticated',
  'PATCH /api/admin/client-projects/:id/tasks/:taskId': 'authenticated',
  'DELETE /api/admin/client-projects/:id/tasks/:taskId': 'authenticated',
  'POST /api/admin/client-projects/:id/tasks/:taskId/status': 'authenticated',
  'POST /api/admin/client-projects/:id/tasks/:taskId/dependencies': 'authenticated',
  'DELETE /api/admin/client-projects/:id/tasks/:taskId/dependencies/:dependsOnId': 'authenticated',
  'POST /api/admin/client-projects/:id/tasks/:taskId/notes': 'authenticated',
  'POST /api/admin/client-projects/:id/tasks/:taskId/action': 'authenticated',
  'PATCH /api/admin/client-projects/:id/actions/:actionId': 'authenticated',
  'POST /api/admin/client-projects/:id/actions/:actionId/review': 'authenticated',
  'POST /api/admin/client-projects/:id/actions/:actionId/accept': 'authenticated',
  'POST /api/admin/client-projects/:id/actions/:actionId/changes': 'authenticated',
  'POST /api/admin/client-projects/:id/actions/:actionId/cancel': 'authenticated',
  'GET /api/admin/client-projects/:id/work-notifications': 'authenticated',
  'GET /api/admin/task-categories': 'authenticated',
  'POST /api/admin/task-categories': 'admin',
  'POST /api/admin/task-categories/suggested': 'admin',
  'PATCH /api/admin/task-categories/:id': 'admin',
  'DELETE /api/admin/task-categories/:id': 'admin',
  'GET /api/admin/work-settings': 'authenticated',
  'PUT /api/admin/work-settings': 'admin',
  // Deliverables, feedback and approval (PROMPT 27).
  'GET /api/admin/client-projects/:id/deliverables': 'authenticated',
  'POST /api/admin/client-projects/:id/deliverables': 'authenticated',
  'GET /api/admin/client-projects/:id/deliverables/:deliverableId': 'authenticated',
  'PATCH /api/admin/client-projects/:id/deliverables/:deliverableId': 'authenticated',
  'DELETE /api/admin/client-projects/:id/deliverables/:deliverableId': 'authenticated',
  'POST /api/admin/client-projects/:id/deliverables/:deliverableId/versions': 'authenticated',
  'PATCH /api/admin/client-projects/:id/deliverables/:deliverableId/versions/:versionId': 'authenticated',
  'POST /api/admin/client-projects/:id/deliverables/:deliverableId/versions/:versionId/publish': 'authenticated',
  'POST /api/admin/client-projects/:id/deliverables/:deliverableId/archive': 'authenticated',
  'POST /api/admin/client-projects/:id/deliverables/:deliverableId/comments/:commentId/replies': 'authenticated',
  'POST /api/admin/client-projects/:id/deliverables/:deliverableId/comments/:commentId/resolve': 'authenticated',
  'POST /api/admin/client-projects/:id/deliverables/:deliverableId/comments/:commentId/reopen': 'authenticated',
  'POST /api/admin/client-projects/:id/deliverables/:deliverableId/notes': 'authenticated',
  'POST /api/admin/client-projects/:id/deliverables/:deliverableId/approvals': 'authenticated',
  'POST /api/admin/client-projects/:id/deliverables/:deliverableId/approvals/:approvalId/cancel': 'authenticated',
  'GET /api/admin/deliverable-settings': 'authenticated',
  'PUT /api/admin/deliverable-settings': 'admin',
  // Client communication (PROMPT 28).
  'GET /api/admin/communications/overview': 'authenticated',
  'GET /api/admin/communications/search': 'authenticated',
  'GET /api/admin/communications/contexts': 'authenticated',
  'GET /api/admin/communications': 'authenticated',
  'POST /api/admin/communications': 'authenticated',
  'GET /api/admin/communications/:reference': 'authenticated',
  'GET /api/admin/communications/:reference/search': 'authenticated',
  'POST /api/admin/communications/:reference/messages': 'authenticated',
  'PATCH /api/admin/communications/:reference/messages/:id': 'authenticated',
  'DELETE /api/admin/communications/:reference/messages/:id': 'authenticated',
  'POST /api/admin/communications/:reference/status': 'authenticated',
  'POST /api/admin/communications/:reference/read': 'authenticated',
  'GET /api/admin/communication-settings': 'authenticated',
  'PUT /api/admin/communication-settings': 'admin',
  // The AI admin assistant (PROMPT 31, assistant:use; the usage ledger is system:read) and its proposed actions (PROMPT 33: a person decides their own, or with system:write anybody's).
  'GET /api/admin/ai-assistant/config': 'authenticated',
  'GET /api/admin/ai-assistant/conversations': 'authenticated',
  'GET /api/admin/ai-assistant/conversations/:id': 'authenticated',
  'DELETE /api/admin/ai-assistant/conversations/:id': 'authenticated',
  'GET /api/admin/ai-assistant/contexts': 'authenticated',
  'POST /api/admin/ai-assistant/chat': 'authenticated',
  'GET /api/admin/ai-assistant/usage': 'admin',
  'GET /api/admin/automation/config': 'authenticated',
  'GET /api/admin/automation/actions': 'authenticated',
  'GET /api/admin/automation/actions/:reference': 'authenticated',
  'POST /api/admin/automation/actions/:reference/approve': 'authenticated',
  'POST /api/admin/automation/actions/:reference/reject': 'authenticated',
  'POST /api/admin/automation/actions/:reference/cancel': 'authenticated',
  'POST /api/admin/automation/actions/:reference/retry': 'authenticated',
  'GET /api/admin/automation/integrity': 'admin',
  // The Automation Center (PROMPT 41): the administrator only, every route (system:read to look, system:write to act).
  'GET /api/admin/automation-center/config': 'admin',
  'GET /api/admin/automation-center/overview': 'admin',
  'GET /api/admin/automation-center/automations': 'admin',
  'POST /api/admin/automation-center/automations': 'admin',
  'GET /api/admin/automation-center/automations/:reference': 'admin',
  'PUT /api/admin/automation-center/automations/:reference': 'admin',
  'POST /api/admin/automation-center/automations/:reference/activate': 'admin',
  'POST /api/admin/automation-center/automations/:reference/withdraw': 'admin',
  'POST /api/admin/automation-center/automations/:reference/pause': 'admin',
  'POST /api/admin/automation-center/automations/:reference/resume': 'admin',
  'POST /api/admin/automation-center/automations/:reference/disable': 'admin',
  'POST /api/admin/automation-center/automations/:reference/cancel': 'admin',
  'POST /api/admin/automation-center/automations/:reference/approve': 'admin',
  'POST /api/admin/automation-center/automations/:reference/run': 'admin',
  'POST /api/admin/automation-center/evaluate': 'admin',
  'GET /api/admin/automation-center/runs': 'admin',
  'GET /api/admin/automation-center/runs/:reference': 'admin',
  // Business analytics (PROMPT 32, 39): any signed-in user; each section checks its own permission.
  'GET /api/admin/analytics': 'authenticated',
  'GET /api/admin/analytics/export': 'authenticated',
  // Gmail: the connection, synchronisation and unplaced mail are system rights; a message placed on a request follows the request.
  'GET /api/admin/gmail/status': 'admin',
  'POST /api/admin/gmail/check': 'admin',
  'GET /api/admin/gmail/sync-status': 'admin',
  'POST /api/admin/gmail/sync': 'admin',
  'GET /api/admin/gmail/unassigned': 'admin',
  'GET /api/admin/gmail/messages/:id': 'authenticated',
  'PUT /api/admin/gmail/messages/:id/association': 'authenticated',
  'DELETE /api/admin/gmail/messages/:id/association': 'authenticated',
  'GET /api/admin/inquiries/:id/emails': 'authenticated',
  'GET /api/admin/quote-requests/:id/emails': 'authenticated',
}

/** The part of a registered route this file needs (the router's own `RouteDef` has the handler too). */
export interface RouteInfo {
  method: string
  pattern: string
  area: string
  auth?: boolean
  limit?: string
}

export const routeKey = (route: Pick<RouteInfo, 'method' | 'pattern'>): string => `${route.method} ${route.pattern}`

/** A route that belongs to the administration: under `/api/admin`, in the admin area, or one that asks for a session wherever it lives. */
export const isAdminSurface = (route: RouteInfo): boolean => route.auth === true || route.area === 'admin' || route.pattern.startsWith('/api/admin')

export interface PolicyReport {
  /** Routes the server has and the policy does not mention. */
  missing: string[]
  /** Lines of the policy that no route matches. */
  stale: string[]
  /** Routes that are not public in the policy but are not behind `auth: true` in the router. */
  withoutSession: string[]
  /** Routes that are public in the policy and carry no rate limit. */
  publicWithoutLimit: string[]
  /** Routes that are `auth: true` in the router but listed as public. */
  publicButAuthenticated: string[]
}

/** Compares what the router has with the policy. Pure: the test feeds it the real routes, and a synthetic list to prove it notices. */
export function comparePolicy(routes: readonly RouteInfo[], policy: Record<string, Access> = ADMIN_ROUTE_POLICY): PolicyReport {
  const surface = routes.filter(isAdminSurface)
  const keys = new Set(surface.map(routeKey))
  return {
    missing: surface.filter((route) => policy[routeKey(route)] === undefined).map(routeKey),
    stale: Object.keys(policy).filter((key) => !keys.has(key)),
    withoutSession: surface.filter((route) => policy[routeKey(route)] !== undefined && policy[routeKey(route)] !== 'public' && route.auth !== true).map(routeKey),
    publicWithoutLimit: surface.filter((route) => policy[routeKey(route)] === 'public' && !route.limit).map(routeKey),
    publicButAuthenticated: surface.filter((route) => policy[routeKey(route)] === 'public' && route.auth === true).map(routeKey),
  }
}

/** Values for the `:name` segments that reach the handler's permission check: numbers where an id is a number, a real type, kind and group. */
const PARAMETERS: Record<string, string> = { id: '999999', link: '999999', type: 'faq', kind: 'services', code: 'comparison', group: 'services', lang: 'hu' }

export const concretePath = (pattern: string): string => pattern.replace(/:([A-Za-z]+)/g, (_match, name: string) => PARAMETERS[name] ?? 'x')
