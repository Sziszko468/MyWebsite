import type { AppContext } from '../../context.ts'
import { json } from '../../http/reply.ts'
import type { RouteDef } from '../../http/router.ts'
import { recordSubmission } from '../analytics/collect.ts'
import { parseContact, submitContact } from './service.ts'

/** `POST /api/contact`: the contact form's endpoint. */
export function contactRoutes(_app: AppContext): RouteDef[] {
  return [
    {
      method: 'POST',
      pattern: '/api/contact',
      area: 'api',
      limit: 'contact',
      handler: async (ctx) => {
        const body = await ctx.json()
        const input = parseContact(body, ctx.app.config.requireConsent)
        const result = submitContact(ctx.app, input, ctx.ipHash)
        // After the message is saved: whether to count it for the visit analytics. It never changes the answer (modules/analytics/collect.ts).
        recordSubmission(ctx, 'contact', body.measurement, result)
        ctx.log.info('contact received', { duplicate: result.duplicate })
        // 201 for a new message, 200 for the same message seen again: either way the visitor is told it was received.
        return json({ reference: result.reference, status: 'received', createdAt: result.createdAt }, { status: result.duplicate ? 200 : 201 })
      },
    },
  ]
}
