import { randomBytes } from 'node:crypto'
import { expect } from 'vitest'
import type { TestServer } from './helpers.ts'
import { makeWorkKit, type WorkKit } from './workKit.ts'

/** What the Automation Center tests share (PROMPT 41): a server with a customer's project (for tasks and milestones), an administrator and an editor, and calls to the API. */

export interface Reply {
  status: number
  json: any
  text: string
}

export interface AutomationKit {
  work: WorkKit
  s: TestServer
  call(method: string, path: string, body?: unknown, as?: 'admin' | 'editor' | 'none'): Promise<Reply>
  /** Creates an automation and returns its detail. */
  create(type: string, extra?: { params?: Record<string, unknown>; schedule?: Record<string, unknown> | null; label?: string }): Promise<any>
  /** A lifecycle step with the version the caller saw. */
  step(reference: string, name: string, version: number): Promise<Reply>
  /** Creates and switches on a read-only automation; returns its detail. */
  active(type: string, extra?: Parameters<AutomationKit['create']>[1]): Promise<any>
  run(reference: string, options?: { key?: string; simulated?: boolean }): Promise<Reply>
  detail(reference: string): Promise<any>
  /** New sign-ins for the administrator and the editor (after the clock moved past the sessions' idle time). The same header objects are updated, so every helper uses them. */
  refresh(): Promise<void>
  close(): Promise<void>
}

export const key = (): string => randomBytes(12).toString('hex')

export async function makeAutomationKit(env: Record<string, string> = {}): Promise<AutomationKit> {
  const work = await makeWorkKit({ env })
  const s = work.kit.server
  const heads = { admin: work.kit.admin, editor: work.kit.editor, none: {} as Record<string, string> }
  let refreshes = 0
  const call: AutomationKit['call'] = (method, path, body, as = 'admin') => s.api(`/api/admin/automation-center${path}`, { method, body, headers: heads[as] })
  const kit: AutomationKit = {
    work,
    s,
    call,
    async create(type, extra = {}) {
      const reply = await call('POST', '/automations', { type, ...(extra.params ? { params: extra.params } : {}), ...(extra.schedule !== undefined ? { schedule: extra.schedule } : {}), ...(extra.label ? { label: extra.label } : {}) })
      expect(reply.status, reply.text).toBe(201)
      return reply.json.data
    },
    step: (reference, name, version) => call('POST', `/automations/${reference}/${name}`, { version }),
    async active(type, extra) {
      const made = await kit.create(type, extra)
      const reply = await kit.step(made.reference, 'activate', made.version)
      expect(reply.status, reply.text).toBe(200)
      expect(reply.json.data.status).toBe('active')
      return reply.json.data
    },
    run: (reference, options = {}) => call('POST', `/automations/${reference}/run`, { idempotencyKey: options.key ?? key(), ...(options.simulated !== undefined ? { simulated: options.simulated } : {}) }),
    async detail(reference) {
      const reply = await call('GET', `/automations/${reference}`)
      expect(reply.status, reply.text).toBe(200)
      return reply.json.data
    },
    async refresh() {
      refreshes += 1
      const admin = await s.signIn('admin', `owner-${refreshes}@site.test`)
      const editor = await s.signIn('editor', `editor-${refreshes}@site.test`)
      Object.assign(heads.admin, { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf })
      Object.assign(heads.editor, { Cookie: editor.cookie, 'X-CSRF-Token': editor.csrf })
    },
    close: () => work.close(),
  }
  return kit
}
