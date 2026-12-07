// The Automation Center (PROMPT 41) in a real Chrome: its five views, the form, one automation of each state and one run of each kind, at every width x theme x language, for layout and
// accessibility.
//
//   node tools/audit/audit-automation-center.cjs --base=http://127.0.0.1:8795 --email=admin@example.test --password=... \
//        [--sizes=1440x900,1024x768,768x1024,390x844,320x640] [--themes=dark,light] [--langs=en,hu,nl] [--out=report.json]
//
// It needs a scratch backend (throw-away database) on which tools/e2e/automation-center-journey.cjs has run: that journey leaves an automation in every state and runs of several
// kinds, and the audit picks one of each. It never changes anything. Per view it checks:
//   - layout: sideways scrolling, elements outside the viewport, controls under 24x24 px (WCAG 2.5.8), controls with no accessible name, exactly one h1;
//   - accessibility: axe-core (WCAG 2.0/2.1/2.2 A and AA, best practice) with the page's real Content-Security-Policy (this includes colour contrast, in both themes);
//   - content: no raw key, "undefined", "NaN" or open placeholder is visible, no code of the server (a type, a state, a reason, a permission) is shown as it is, every state has its
//     word, no console error;
//   - reduced motion: nothing animates (the page is loaded with reduced motion on).
// Exit code 1 when anything is found.
const { launch, axeRun } = require('./lib.cjs')

const arg = (name, fallback) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const BASE = arg('base', 'http://127.0.0.1:8795').replace(/\/$/, '')
const EMAIL = arg('email', process.env.ADMIN_EMAIL || '')
const PASSWORD = arg('password', process.env.ADMIN_PASSWORD || '')
const SIZES = arg('sizes', '1440x900,1024x768,768x1024,390x844,320x640').split(',').map((s) => s.split('x').map(Number))
const THEMES = arg('themes', 'dark,light').split(',')
const LANGS = arg('langs', 'en,hu,nl').split(',')
const OUT = arg('out', '')
if (!EMAIL || !PASSWORD) {
  console.error('Give --email and --password (or ADMIN_EMAIL and ADMIN_PASSWORD) of an administrator in a throw-away database.')
  process.exit(2)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const LOCALE = { en: 'en-GB', hu: 'hu-HU', nl: 'nl-NL' }
/** The codes of the server that must never be shown as they are. */
const RAW =
  /\b(awaiting_approval|read_only|stale_request_triage|overdue_tasks|pending_approvals|failed_jobs|maintenance_reminders|measurement_gaps|upcoming_deadlines|nothing_found|would_propose|proposals_created|insufficient_data|collection_off|approval_invalidated|approval_requested|repeated_failures|by_admin|maintenance_and_on_request|ai_automation_off|not_active|configuration_changed|requests:read|requests:write|clients:read|system:read|system:write|analytics_collection|ai_automation)\b/

async function settle(page) {
  await page.waitForLoadState('networkidle').catch(() => {})
  for (let i = 0; i < 60; i += 1) {
    if (!(await page.$('[aria-busy="true"]'))) break
    await sleep(100)
  }
  await sleep(300)
}

function measure(page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth
    const offenders = []
    const small = []
    const unnamed = []
    for (const el of document.querySelectorAll('body *')) {
      const box = el.getBoundingClientRect()
      if (box.width === 0 || box.height === 0) continue
      const style = getComputedStyle(el)
      if (style.visibility === 'hidden' || style.display === 'none') continue
      let scrolls = false
      for (let p = el.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX
        if ((o === 'auto' || o === 'scroll') && p.scrollWidth > p.clientWidth) {
          scrolls = true
          break
        }
      }
      if (!scrolls && !el.closest('svg') && box.right > vw + 1) offenders.push(`${el.tagName.toLowerCase()}.${String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className).slice(0, 30)}:${Math.round(box.right)}`)
      if (el.matches('a[href],button,select,input:not([type=hidden]),textarea,summary,[role=tab],[role=switch]')) {
        const inline = el.tagName === 'A' && style.display.startsWith('inline') && el.closest('p, li, dd, td, th')
        if (!inline && !(el.type === 'checkbox' || el.type === 'radio') && (box.height < 24 || box.width < 24)) small.push(`${el.tagName.toLowerCase()}:${Math.round(box.width)}x${Math.round(box.height)}:${(el.textContent || '').trim().slice(0, 14)}`)
        const name = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || '').trim()
        if (!name && !(el.labels && el.labels.length) && !el.getAttribute('aria-labelledby')) unnamed.push(el.outerHTML.slice(0, 80))
      }
    }
    const animated = [...document.querySelectorAll('body *')]
      .filter((el) => {
        const s = getComputedStyle(el)
        return s.animationName !== 'none' && parseFloat(s.animationDuration) > 0.01
      })
      .map((el) => el.tagName.toLowerCase())
    return { overflow: document.documentElement.scrollWidth - vw, offenders: [...new Set(offenders)].slice(0, 4), small: [...new Set(small)].slice(0, 4), unnamed: unnamed.slice(0, 3), h1: document.querySelectorAll('h1').length, animated: animated.slice(0, 3) }
  })
}

function content(page) {
  return page.evaluate((rawSource) => {
    const main = document.querySelector('main') || document.body
    const text = main.innerText
    const raw = new RegExp(rawSource)
    return {
      length: text.length,
      heading: !!document.querySelector('h1'),
      junk: (text.match(/undefined|\[object|NaN|\{[a-zA-Z]+\}|\bnull\b/g) || []).slice(0, 3),
      codes: (text.match(raw) || []).slice(0, 3),
      pills: [...main.querySelectorAll('[data-state]')].filter((el) => !(el.textContent || '').trim()).length,
      regions: [...main.querySelectorAll('[role=group][tabindex="0"]')].filter((el) => !(el.getAttribute('aria-label') || '').trim()).length,
    }
  }, RAW.source)
}

;(async () => {
  const browser = await launch()
  const findings = []
  let checked = 0

  const boot = await browser.newContext({ bypassCSP: true, locale: 'en-GB' })
  const bootPage = await boot.newPage()
  await bootPage.goto(`${BASE}/admin/login`, { waitUntil: 'domcontentloaded' })
  await settle(bootPage)
  await bootPage.fill('input[type=email]', EMAIL)
  await bootPage.fill('input[type=password]', PASSWORD)
  await bootPage.click('button[type=submit]')
  await bootPage.waitForURL((u) => !u.pathname.endsWith('/login'), { timeout: 8000 }).catch(() => {})
  const state = await boot.storageState()
  if (!state.cookies.length) throw new Error('The sign-in did not work: no session.')
  const listed = await bootPage.evaluate(async () => ({
    automations: (await (await fetch('/api/admin/automation-center/automations')).json()).data.items.map((item) => ({ reference: item.reference, status: item.status })),
    runs: (await (await fetch('/api/admin/automation-center/runs')).json()).data.items.map((item) => ({ reference: item.reference, status: item.status, simulated: item.simulated, reason: item.reason })),
  }))
  await boot.close()
  const byStatus = new Map()
  for (const item of listed.automations) if (!byStatus.has(item.status)) byStatus.set(item.status, item)
  const runKinds = new Map()
  for (const run of listed.runs) {
    const kind = `${run.status}${run.simulated ? ' preview' : ''}${run.reason ? ` (${run.reason})` : ''}`
    if (!runKinds.has(kind)) runKinds.set(kind, run)
  }
  const pages = [
    { name: 'overview', path: '/admin/automation-center' },
    { name: 'automations', path: '/admin/automation-center?tab=automations' },
    { name: 'runs', path: '/admin/automation-center?tab=runs' },
    { name: 'approvals', path: '/admin/automation-center?tab=approvals' },
    { name: 'catalogue', path: '/admin/automation-center?tab=catalog' },
    { name: 'form', path: '/admin/automation-center/new?type=stale_request_triage' },
    ...[...byStatus.values()].map((item) => ({ name: `automation ${item.status}`, path: `/admin/automation-center/${item.reference}`, status: item.status })),
    ...[...runKinds.entries()].map(([kind, run]) => ({ name: `run ${kind}`, path: `/admin/automation-center/runs/${run.reference}` })),
    { name: 'analytics section', path: '/admin/analytics?section=automation' },
  ]
  for (const status of ['draft', 'awaiting_approval', 'active', 'paused', 'disabled', 'cancelled']) if (!byStatus.has(status)) findings.push({ view: 'setup', kind: 'content', what: `no ${status} automation to look at (run the journey first)` })

  for (const lang of LANGS) {
    for (const scheme of THEMES) {
      for (const [width, height] of SIZES) {
        const phone = width < 500
        const tag = `${lang} ${scheme} ${width}x${height}`
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, isMobile: phone, hasTouch: phone, locale: LOCALE[lang], reducedMotion: 'reduce', storageState: state })
        // The Automation Center and the analytics each remember their own language.
        await context.addInitScript(`try { localStorage.setItem('cc-admin-automation-language', '${lang}'); localStorage.setItem('cc-admin-analytics-language', '${lang}') } catch (e) {}`)
        const page = await context.newPage()
        const errors = []
        page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 160)))
        page.on('pageerror', (e) => errors.push(`pageerror ${String(e).slice(0, 160)}`))
        for (const target of pages) {
          const view = `${tag} ${target.name}`
          errors.length = 0
          await page.goto(`${BASE}${target.path}`, { waitUntil: 'domcontentloaded' })
          await settle(page)
          checked += 1
          const m = await measure(page)
          if (m.overflow > 0 || m.offenders.length || m.small.length || m.unnamed.length || m.h1 !== 1 || m.animated.length) findings.push({ view, kind: 'layout', ...m })
          for (const v of await axeRun(page)) findings.push({ view, kind: 'axe', id: v.id, impact: v.impact, nodes: v.nodes })
          const c = await content(page)
          if (!c.heading || c.length < 80) findings.push({ view, kind: 'content', what: 'the page drew nothing', ...c })
          if (c.junk.length) findings.push({ view, kind: 'content', what: 'raw text on screen', junk: c.junk })
          if (c.codes.length) findings.push({ view, kind: 'content', what: 'a code of the server shown as it is', codes: c.codes })
          if (c.pills > 0) findings.push({ view, kind: 'content', what: 'a state without its word' })
          if (c.regions > 0) findings.push({ view, kind: 'content', what: 'a scrollable region without a name' })
          if (errors.length) findings.push({ view, kind: 'console', errors: errors.slice(0, 3) })
        }
        await context.close()
      }
    }
  }
  await browser.close()
  if (OUT) require('fs').writeFileSync(OUT, JSON.stringify({ checked, pages: pages.map((p) => p.name), findings }, null, 2))
  console.log(`checked ${checked} views (${pages.length} pages: ${pages.map((p) => p.name).join(', ')}), ${findings.length} finding(s)`)
  for (const f of findings.slice(0, 40)) console.log(JSON.stringify(f).slice(0, 500))
  process.exit(findings.length ? 1 : 0)
})().catch((error) => {
  console.error(error)
  process.exit(3)
})
