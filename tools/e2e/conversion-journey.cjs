// PROMPT 40: the ways from a first page to a request, in a real Chrome, against the BUILT website (first-party measurement) served by the real backend:
//
//   MSYS_NO_PATHCONV=1 VITE_API_URL=/ VITE_ANALYTICS_ENDPOINT=first-party VITE_SITE_URL=https://example.test npm run build
//   a FRESH scratch server with ANALYTICS_COLLECTION=true and RATE_LIMITS=false (everything comes from one address), then
//   AUDIT_PLAYWRIGHT=... node tools/e2e/conversion-journey.cjs --base=http://127.0.0.1:8788 --email=admin@example.test --password=... --db=<scratch>/app.sqlite [--out=<dir>]
//
// A  a visitor who agreed: the home page's block → a service → its package → the services page's starting points → a starting point → the request builder
//    opens with the need and the package chosen → the request is sent; the other starting points' buttons; "rather talk first?" → the consultation;
//    a project page → its service; the Lab and the Work page → their way on; the administration's "Landing pages" shows what happened, a click never as a request
// B  a phone: the starting point's bar appears only after the first screen, opens the builder, steps aside at the closing band; no sideways scrolling
// C  the keyboard reaches and opens the main button; reduced motion is respected
// D  a visitor who declined: the buttons work and nothing is sent
//
// It changes the booking settings and creates records: THROW-AWAY database only.
const fs = require('fs')
const path = require('path')
const { DatabaseSync } = require('node:sqlite')
const { launch, newPage } = require('../audit/lib.cjs')

const arg = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const BASE = arg('base', 'http://127.0.0.1:8788').replace(/\/$/, '')
const EMAIL = arg('email', '')
const PASSWORD = arg('password', '')
const DB = arg('db', '')
const OUT = arg('out', '')
if (OUT) fs.mkdirSync(OUT, { recursive: true })

let passed = 0
let failed = 0
let current = null
async function step(name, work) {
  try {
    await work()
    passed += 1
    console.log(`  ok    ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL  ${name}\n        ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 600)}`)
    if (current && OUT) await current.screenshot({ path: path.join(OUT, `FAIL-${failed}.png`), fullPage: true }).catch(() => undefined)
  }
}
const expect = (condition, message) => {
  if (!condition) throw new Error(message)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const stamp = Date.now().toString(36)
const query = (sql) => {
  const db = new DatabaseSync(DB, { readOnly: true })
  try {
    return db.prepare(sql).all()
  } finally {
    db.close()
  }
}

async function visitor(browser, options = {}) {
  const made = await newPage(browser, { width: 1440, height: 900, locale: 'en-GB', reduced: true, ...options })
  const seen = { events: [], problems: [] }
  made.page.on('pageerror', (error) => seen.problems.push(`pageerror ${error.message.slice(0, 160)}`))
  made.page.on('console', (message) => message.type() === 'error' && !/Failed to load resource|WebGL|GPU stall|swiftshader|ERR_FAILED|ERR_ABORTED/i.test(message.text()) && seen.problems.push(message.text().slice(0, 160)))
  made.page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/analytics/events')) seen.events.push(request.postData())
  })
  current = made.page
  return { ...made, seen }
}
// The question's buttons, by their words (the band's own name is in the page's language).
const consent = (page, answer) => page.locator('[data-bottom-bar]').getByRole('button', { name: answer, exact: true }).click({ timeout: 20000 })
const cart = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('cc-shop-cart-v1') || '{"lines":[]}'))
const noSideways = async (page, where) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `${where} scrolls sideways`)
async function go(page, selector, urlPart) {
  await page.locator(selector).first().click()
  await page.waitForURL((url) => url.pathname.includes(urlPart), { timeout: 20000 })
  await page.locator('h1').first().waitFor({ timeout: 20000 })
  await page.waitForTimeout(500)
}

/** From wherever the builder opened to the backend's 201. */
async function finishQuote(page, who) {
  const next = () => page.locator('main form button[type=submit]').last().click()
  for (let guard = 0; guard < 6; guard += 1) {
    if (await page.locator('main textarea').first().isVisible().catch(() => false)) break
    await next()
    await page.waitForTimeout(400)
  }
  await page.locator('main textarea').first().fill(`${who}: an ordering tool for a small workshop, with a page where customers see their orders.`)
  const groups = await page.evaluate(() => [...new Set([...document.querySelectorAll('main input[type=radio]')].map((r) => r.name))])
  for (const name of groups) await page.locator(`main input[type=radio][name="${name}"]`).first().check({ force: true })
  await next()
  await page.waitForTimeout(400)
  await next()
  await page.waitForTimeout(400)
  await page.getByLabel('Your name', { exact: true }).fill('Conversion Tester')
  await page.getByLabel('Email address', { exact: true }).fill(`${who}@example.test`)
  await page.locator('main input[type=checkbox]').first().check({ force: true })
  const response = page.waitForResponse((r) => r.url().includes('/api/quote-requests') && r.request().method() === 'POST', { timeout: 20000 })
  await next()
  const reply = await response
  expect(reply.status() === 201, `the quote request got ${reply.status()}`)
}

async function administrator(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'en-GB', reducedMotion: 'reduce' })
  const login = await context.request.post(`${BASE}/api/admin/login`, { data: { email: EMAIL, password: PASSWORD }, headers: { Origin: BASE } })
  expect(login.status() === 200, `sign-in got ${login.status()}`)
  const csrf = (await login.json()).data.csrfToken
  const send = async (method, url, data) => {
    const reply = await context.request.fetch(`${BASE}${url}`, { method, data, headers: { Origin: BASE, 'X-CSRF-Token': csrf } })
    expect(reply.status() < 300, `${method} ${url} got ${reply.status()}`)
    return (await reply.json()).data
  }
  return { context, send, section: async (name) => (await send('GET', `/api/admin/analytics?section=${name}&period=today`)).section }
}

;(async () => {
  if (!EMAIL || !PASSWORD || !DB) throw new Error('usage: --base= --email= --password= --db=<sqlite> [--out=]')
  const browser = await launch()
  const owner = await administrator(browser)
  await owner.send('PUT', '/api/admin/consultation-types/discovery', { durationMinutes: 30, enabled: true })
  await owner.send('PUT', '/api/admin/booking-hours', { hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '00:00', end: '24:00' })) })
  await owner.send('PUT', '/api/admin/booking-settings', { enabled: true, timeZone: 'Europe/Budapest', slotStepMinutes: 60, bufferMinutes: 0, minNoticeHours: 1, horizonDays: 60 })

  console.log('A  From a first page to a request, with measurement agreed')
  const a = await visitor(browser)
  await step('the home page’s “Web Applications” block opens the service, whose package card opens the package', async () => {
    await a.page.goto(`${BASE}/en/`, { waitUntil: 'load' })
    await consent(a.page, 'Accept')
    await a.page.locator('[data-cta="build-service"][href="/en/services/webapp"]').scrollIntoViewIfNeeded()
    await go(a.page, '[data-cta="build-service"][href="/en/services/webapp"]', '/services/webapp')
    await a.page.locator('[data-cta="package-link"][href="/en/services/packages/build"]').scrollIntoViewIfNeeded()
    await go(a.page, '[data-cta="package-link"][href="/en/services/packages/build"]', '/services/packages/build')
  })
  await step('the services page lists the five starting points; “A business platform or an online shop” opens its page', async () => {
    await a.page.goto(`${BASE}/en/services`, { waitUntil: 'load' })
    const points = a.page.locator('[data-cta="starting-point"]')
    await points.first().scrollIntoViewIfNeeded()
    expect((await points.count()) === 5, `${await points.count()} starting points`)
    await go(a.page, '[data-cta="starting-point"][href="/en/services/business-platforms"]', '/services/business-platforms')
    expect((await a.page.locator('h1').innerText()).toUpperCase().includes('E-COMMERCE AND BUSINESS PLATFORMS'), 'the title')
    for (const id of ['fit', 'get', 'how', 'work', 'suits', 'trust', 'faq', 'final']) expect((await a.page.locator(`#${id}`).count()) === 1, `section ${id}`)
    expect(/No online shop is in the portfolio yet/.test(await a.page.locator('#get').innerText()), 'the honest note')
  })
  await step('its main button opens the request builder with a web application and Build chosen, and the request goes through', async () => {
    await go(a.page, '#hero [data-cta="solution-primary"]', '/services/configure')
    const lines = (await cart(a.page)).lines
    expect(lines.some((line) => line.need === 'webapp' && line.plan === 'build'), `cart ${JSON.stringify(lines)}`)
    await finishQuote(a.page, `conversion-a-${stamp}`)
  })
  await step('digital experiences: the main button opens the FULL EXPERIENCE form, the second one the builder with “Building from your design” and Grow', async () => {
    await a.page.goto(`${BASE}/en/services/digital-experiences`, { waitUntil: 'load' })
    await a.page.locator('h1').waitFor()
    expect((await a.page.locator('#work a[href^="/en/lab/"]').count()) === 3, 'three Lab experiences to try')
    await go(a.page, '#hero [data-cta="solution-primary"]', '/services/full-experience/start')
    await a.page.goto(`${BASE}/en/services/digital-experiences`, { waitUntil: 'load' })
    await go(a.page, '#hero [data-cta="solution-alternative"]', '/services/configure')
    expect((await cart(a.page)).lines.some((line) => line.need === 'ui' && line.plan === 'grow'), 'ui with Grow')
  })
  await step('“Rather talk first?” leads to the consultation while booking is open, and to the contact page always', async () => {
    await a.page.goto(`${BASE}/en/services/maintenance`, { waitUntil: 'load' })
    const talk = a.page.locator('#final [data-cta="next-consultation"]')
    await talk.waitFor({ timeout: 15000 })
    expect((await a.page.locator('#final [data-cta="next-contact"]').count()) === 1, 'the contact link')
    await go(a.page, '#final [data-cta="next-consultation"]', '/consultation')
  })
  await step('a project page names its services under its first screen; one opens the service', async () => {
    await a.page.goto(`${BASE}/en/work/logistics-platform`, { waitUntil: 'load' })
    const strip = a.page.locator('[data-cta="project-service"]')
    await strip.first().waitFor({ timeout: 15000 })
    expect((await strip.count()) === 2, `${await strip.count()} service links`)
    const top = await strip.first().evaluate((el) => el.getBoundingClientRect().top + scrollY)
    expect(top < 3 * 900, `the strip is ${Math.round(top / 900)} screens down`)
    await go(a.page, '[data-cta="project-service"][href="/en/services/webapp"]', '/services/webapp')
  })
  await step('the Lab’s closing band names custom digital experiences; the Work page ends with the way to the services', async () => {
    await a.page.goto(`${BASE}/en/lab`, { waitUntil: 'load' })
    await a.page.locator('[data-cta="lab-experiences"]').scrollIntoViewIfNeeded()
    await go(a.page, '[data-cta="lab-experiences"]', '/services/digital-experiences')
    await a.page.goto(`${BASE}/en/work`, { waitUntil: 'load' })
    await a.page.locator('#start [data-cta="starting-point"]').scrollIntoViewIfNeeded()
    await go(a.page, '#start [data-cta="starting-point"]', '/services')
    await sleep(1500)
    expect(a.seen.problems.length === 0, a.seen.problems.join(' | '))
  })
  await step('what was sent to the measurement: button names and pages only, never a typed word', async () => {
    const stored = query("SELECT name, page, props FROM analytics_events WHERE name = 'cta_clicked'")
    const pairs = stored.map((row) => `${row.page} ${JSON.parse(row.props).cta}`)
    for (const wanted of ['/ build-service', '/services/webapp package-link', '/services starting-point', '/services/business-platforms solution-primary', '/services/digital-experiences solution-alternative', '/services/maintenance next-consultation', '/work/logistics-platform project-service', '/lab lab-experiences', '/work starting-point']) expect(pairs.includes(wanted), `${wanted} not stored (${pairs.join(', ')})`)
    const everything = JSON.stringify(query('SELECT * FROM analytics_events'))
    expect(!/conversion-a-|example\.test|workshop|Conversion Tester/.test(everything), 'something typed was stored')
    // Choosing the starting point's package for the visitor is not reported as the visitor's own choice.
    const selected = query("SELECT props FROM analytics_events WHERE name = 'package_selected'").map((row) => JSON.parse(row.props))
    expect(!selected.some((props) => props.need === 'webapp' && props.plan === 'build'), `the suggested Build was counted as a selection: ${JSON.stringify(selected)}`)
  })
  await step('the administration’s “Landing pages” shows it: the pages, the buttons by page, the request as sent only once the server stored it', async () => {
    const landings = await owner.section('landings')
    const value = (id) => landings.metrics.find((m) => m.id === id).value
    expect(value('landingVisits') >= 1 && value('landingCtaVisits') >= 1 && value('landingSubmittedVisits') === 1, JSON.stringify(landings.metrics.map((m) => [m.id, m.value])))
    const row = landings.tables.find((t) => t.id === 'landingPerformance').rows.find((r) => r[0] === '/services/business-platforms')
    expect(row && row[2] >= 1 && row[6] === 1, `business platforms ${JSON.stringify(row)}`)
    const buttons = landings.tables.find((t) => t.id === 'ctaPerformance').rows
    expect(buttons.some((r) => r[0] === '/services/business-platforms' && r[1] === 'solution-primary' && r[2] === 1), JSON.stringify(buttons))
    const conversion = await owner.section('conversion')
    expect(conversion.metrics.find((m) => m.id === 'growthQuoteSubmissions').value === 1, 'one request, from the server’s own record')
    const page = await owner.context.newPage()
    current = page
    const problems = []
    page.on('pageerror', (error) => problems.push(error.message))
    await page.goto(`${BASE}/admin/analytics?section=landings&period=today`, { waitUntil: 'networkidle' })
    await page.getByRole('tab', { name: 'Landing pages' }).waitFor({ timeout: 20000 })
    await page.getByText('Starting points', { exact: true }).first().waitFor({ timeout: 15000 })
    const text = await page.locator('[role=tabpanel]:not([hidden])').innerText()
    expect(/Buttons by page/.test(text) && /How far visits get/.test(text) && /A starting point/.test(text) && /Starting point: main button/.test(text), 'the tables and their words')
    expect(!/landing_|starting_point|solution-primary|undefined|NaN/.test(text), 'a raw key is on screen')
    if (OUT) await page.screenshot({ path: path.join(OUT, 'admin-landings.png'), fullPage: true })
    expect(problems.length === 0, problems.join(' | '))
    await page.close()
  })
  await a.context.close()

  console.log('B  A phone')
  for (const width of [390, 320]) {
    await step(`${width} px: the bar appears after the first screen, opens the builder with the need and Care, and steps aside at the closing band`, async () => {
      const m = await visitor(browser, { width, height: 760, mobile: true, locale: 'hu-HU' })
      await m.page.goto(`${BASE}/hu/services/maintenance`, { waitUntil: 'load' })
      await consent(m.page, 'Elfogadom')
      const bar = m.page.locator('[data-cta="solution-primary"]').last()
      // The bar says it is shown with data-visible; hidden, it is translated away and inert.
      const shown = () => bar.evaluate((el) => el.closest('[data-bottom-bar][data-visible]') !== null && !el.closest('[inert]'))
      expect(!(await shown()), 'the bar covers the first screen')
      await m.page.evaluate(() => window.scrollTo(0, innerHeight * 2.5))
      await sleep(900)
      expect(await shown(), 'the bar did not appear after the first screen')
      await noSideways(m.page, 'the page')
      await m.page.locator('#final').scrollIntoViewIfNeeded()
      await sleep(900)
      expect(!(await shown()), 'the bar covers the closing band')
      await m.page.evaluate(() => window.scrollTo(0, innerHeight * 2.5))
      await sleep(900)
      await bar.click()
      await m.page.waitForURL((url) => url.pathname.includes('/services/configure'), { timeout: 15000 })
      expect((await cart(m.page)).lines.some((line) => line.need === 'improve' && line.plan === 'care'), 'improve with Care')
      for (const where of ['/hu/services/packages/grow', '/hu/services/full-experience', '/hu/services/business-platforms', '/hu/work/bookinghub']) {
        await m.page.goto(`${BASE}${where}`, { waitUntil: 'load' })
        await m.page.locator('h1').first().waitFor()
        await noSideways(m.page, where)
      }
      expect(m.seen.problems.length === 0, m.seen.problems.join(' | '))
      await m.context.close()
    })
  }

  console.log('C  The keyboard and reduced motion')
  await step('the keyboard reaches the main button from the top of the page and opens the builder; nothing animates with reduced motion', async () => {
    const k = await visitor(browser)
    await k.page.goto(`${BASE}/en/services/business-platforms`, { waitUntil: 'load' })
    await consent(k.page, 'No, thanks')
    await k.page.locator('h1').waitFor()
    let reached = false
    for (let i = 0; i < 40 && !reached; i += 1) {
      await k.page.keyboard.press('Tab')
      reached = await k.page.evaluate(() => document.activeElement?.getAttribute('data-cta') === 'solution-primary')
    }
    expect(reached, 'not reached in 40 presses')
    const animated = await k.page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running' && animation.effect?.getTiming().iterations === Infinity).length)
    expect(animated === 0, `${animated} endless animations with reduced motion`)
    await k.page.keyboard.press('Enter')
    await k.page.waitForURL((url) => url.pathname.includes('/services/configure'), { timeout: 15000 })
    await k.context.close()
  })

  console.log('D  A visitor who declined')
  await step('the buttons work, and nothing is sent', async () => {
    const before = query('SELECT COUNT(*) AS n FROM analytics_events')[0].n
    const d = await visitor(browser)
    await d.page.goto(`${BASE}/en/services/digital-experiences`, { waitUntil: 'load' })
    await consent(d.page, 'No, thanks')
    await go(d.page, '#hero [data-cta="solution-primary"]', '/services/full-experience/start')
    await sleep(1500)
    expect(d.seen.events.length === 0, `${d.seen.events.length} measurement requests`)
    expect(query('SELECT COUNT(*) AS n FROM analytics_events')[0].n === before, 'something was stored')
    await d.context.close()
  })

  await owner.context.close()
  await browser.close()
  console.log(`\n${passed} / ${passed + failed} steps passed`)
  process.exit(failed ? 1 : 0)
})().catch((error) => {
  console.error(error)
  process.exit(2)
})
