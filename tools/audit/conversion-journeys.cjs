// The visitor's ways towards a request (PROMPT 40), measured in a real Chrome on a BUILT website served by a scratch backend, so it can be run before and after a change
// and the two compared. Per page and width it records what a visitor can do next: every link and button in the page's main content that leads towards a request
// (a service, a package, the request builder, the Full Experience form, the consultation, the contact page), where the first of them is (in screens from the top),
// whether a phone gets a bar that stays on screen, and every internal link that does not lead to a page that exists.
//
//   AUDIT_PLAYWRIGHT=... node tools/audit/conversion-journeys.cjs --base=http://127.0.0.1:8797 [--email=admin@example.test --password=...] [--lang=en] [--out=report.json]
//
// With --email and --password the consultation booking is opened first through the administration (a THROW-AWAY database only), so its links are measured too.
// In Git Bash, run with MSYS_NO_PATHCONV=1 when --pages starts with "/": otherwise "/" becomes a Windows path.
const fs = require('fs')
const { launch, newPage } = require('./lib.cjs')

const arg = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const BASE = arg('base', 'http://127.0.0.1:8797').replace(/\/$/, '')
const LANG = arg('lang', 'en')
const OUT = arg('out', '')
const EMAIL = arg('email', '')
const PASSWORD = arg('password', '')
const PAGES = (arg('pages', '') || '/,/services,/services/website,/services/webapp,/services/ui,/services/integrations,/services/packages/launch,/services/packages/grow,/services/packages/care,/services/full-experience,/work,/work/spendly,/work/bookinghub,/work/logistics-platform,/lab,/about,/contact,/consultation').split(',')
const WIDTHS = [
  [390, 844],
  [1440, 900],
]

/** What a link is for, from its address alone. */
function kindOf(path) {
  if (/^\/services\/configure/.test(path)) return 'builder'
  if (/^\/services\/full-experience\/start/.test(path)) return 'full-experience-form'
  if (/^\/services\/full-experience/.test(path)) return 'full-experience'
  if (/^\/services\/packages\//.test(path)) return 'package'
  if (/^\/services\/cart/.test(path)) return 'cart'
  if (/^\/services\/[a-z-]+/.test(path)) return 'service'
  if (/^\/services\/?$/.test(path)) return 'services'
  if (/^\/consultation/.test(path)) return 'consultation'
  if (/^\/contact/.test(path)) return 'contact'
  if (/^\/work\/[^/]+\/demo/.test(path)) return 'demo'
  if (/^\/work\/./.test(path)) return 'project'
  return null
}
const TOWARDS = new Set(['builder', 'full-experience-form', 'full-experience', 'package', 'cart', 'service', 'services', 'consultation', 'contact'])

async function openBooking(browser) {
  const context = await browser.newContext()
  const login = await context.request.post(`${BASE}/api/admin/login`, { data: { email: EMAIL, password: PASSWORD }, headers: { Origin: BASE } })
  if (login.status() !== 200) throw new Error(`sign-in got ${login.status()}`)
  const csrf = (await login.json()).data.csrfToken
  const put = (url, data) => context.request.put(`${BASE}${url}`, { data, headers: { Origin: BASE, 'X-CSRF-Token': csrf } })
  await put('/api/admin/consultation-types/discovery', { durationMinutes: 30, enabled: true })
  await put('/api/admin/booking-hours', { hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '00:00', end: '24:00' })) })
  const settings = await put('/api/admin/booking-settings', { enabled: true, timeZone: 'Europe/Budapest', slotStepMinutes: 60, bufferMinutes: 0, minNoticeHours: 1, horizonDays: 60 })
  if (settings.status() >= 300) throw new Error(`booking settings got ${settings.status()}`)
  await context.close()
}

;(async () => {
  const browser = await launch()
  if (EMAIL && PASSWORD) await openBooking(browser)
  const exists = new Map()
  const report = []
  for (const [width, height] of WIDTHS) {
    for (const path of PAGES) {
      const { context, page } = await newPage(browser, { width, height, mobile: width < 500, reduced: true, scheme: 'dark' })
      await page.goto(`${BASE}/${LANG}${path === '/' ? '/' : path}`, { waitUntil: 'load' })
      await page.locator('h1').first().waitFor({ timeout: 20000 }).catch(() => undefined)
      await page.waitForTimeout(1500)
      const found = await page.evaluate((lang) => {
        const main = document.querySelector('main') ?? document.body
        const strip = (href) => {
          const url = new URL(href, location.href)
          if (url.origin !== location.origin) return null
          return { path: url.pathname.replace(new RegExp(`^/${lang}(?=/|$)`), '') || '/', hash: url.hash }
        }
        const items = []
        for (const el of main.querySelectorAll('a[href]')) {
          const target = strip(el.getAttribute('href'))
          if (!target) continue
          const box = el.getBoundingClientRect()
          const style = getComputedStyle(el)
          const visible = box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && !el.closest('[hidden], [aria-hidden="true"]')
          // Navigation (breadcrumbs, a page index) and a jump within the same page are ways around, not steps towards a request.
          const here = location.pathname.replace(new RegExp(`^/${lang}(?=/|$)`), '').replace(/\/$/, '') || '/'
          // (A marked call to action inside a navigation band, like the contact button at the end of a project page, is a step.)
          const around = (!!el.closest('nav') && !el.hasAttribute('data-cta')) || ((target.path.replace(/\/$/, '') || '/') === here && target.hash !== '')
          items.push({ around, text: (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 60), path: target.path.replace(/\/$/, '') || '/', hash: target.hash, cta: el.getAttribute('data-cta'), y: Math.round(box.top + scrollY), visible, fixed: !!el.closest('[data-bottom-bar], [class*="sticky" i]') })
        }
        return { h1: (document.querySelector('h1')?.innerText ?? '').trim().slice(0, 80), height: document.documentElement.scrollHeight, items }
      }, LANG)
      // A bar that stays on a phone's screen: scroll two screens down and look for a fixed element near the bottom that holds a link towards a request.
      let stickyBar = null
      if (width < 500) {
        await page.evaluate((h) => window.scrollTo(0, h * 2), height)
        await page.waitForTimeout(700)
        stickyBar = await page.evaluate(() => {
          for (const el of document.querySelectorAll('body *')) {
            const style = getComputedStyle(el)
            if (style.position !== 'fixed' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue
            const box = el.getBoundingClientRect()
            if (box.height === 0 || box.top < innerHeight / 2 || el.closest('[aria-label*="easurement" i], [data-consent]')) continue
            const link = el.querySelector('a[href]')
            if (link) return (link.innerText || '').trim().slice(0, 40) + ' → ' + new URL(link.href).pathname
          }
          return null
        })
      }
      for (const item of found.items) {
        if (!exists.has(item.path)) {
          const response = await page.request.get(`${BASE}/${LANG}${item.path === '/' ? '/' : item.path}`, { maxRedirects: 3 }).catch(() => null)
          exists.set(item.path, response ? response.status() : 0)
        }
      }
      const toward = found.items.filter((item) => item.visible && !item.around && TOWARDS.has(kindOf(item.path) ?? ''))
      const first = toward.sort((a, b) => a.y - b.y)[0] ?? null
      report.push({
        page: path,
        width,
        h1: found.h1,
        screens: Math.round((found.height / height) * 10) / 10,
        firstTowardRequest: first ? { text: first.text, to: first.path + first.hash, screen: Math.round((first.y / height) * 10) / 10 } : null,
        towards: [...new Set(toward.map((item) => `${kindOf(item.path)} ${item.path}${item.hash}`))],
        ctas: [...new Set(found.items.filter((item) => item.cta).map((item) => item.cta))],
        stickyBar,
        broken: [...new Set(found.items.filter((item) => exists.get(item.path) !== 200).map((item) => `${item.path} (${exists.get(item.path)})`))],
      })
      await context.close()
    }
  }
  await browser.close()
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(report, null, 2))
  for (const row of report) {
    console.log(`${String(row.width).padEnd(5)} ${row.page.padEnd(28)} ${String(row.screens).padStart(5)} screens · first step towards a request: ${row.firstTowardRequest ? `${row.firstTowardRequest.screen} screens down, "${row.firstTowardRequest.text}" → ${row.firstTowardRequest.to}` : 'NONE'}${row.width < 500 ? ` · phone bar: ${row.stickyBar ?? 'none'}` : ''}${row.broken.length ? ` · BROKEN ${row.broken.join(', ')}` : ''}`)
    console.log(`      leads to: ${row.towards.join(' | ') || '—'}`)
  }
})().catch((error) => {
  console.error(error)
  process.exit(3)
})
