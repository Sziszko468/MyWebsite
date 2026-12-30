// PROMPT 39: the visitor analytics in a real Chrome, against the BUILT website served by the real backend with measurement on (see README.md):
//
//   MSYS_NO_PATHCONV=1 VITE_API_URL=/ VITE_ANALYTICS_ENDPOINT=first-party VITE_SITE_URL=https://example.test npm run build
//   a scratch server with ANALYTICS_COLLECTION=true, then
//   AUDIT_PLAYWRIGHT=... node tools/e2e/growth-journey.cjs --base=http://127.0.0.1:8788 --email=admin@example.test --password=... --db=<scratch>/app.sqlite [--out=<dir>]
//
// A  a visitor arriving by a campaign link: nothing before consent, then pages, a project and its button, a service, the Lab, a language switch,
//    a quote request, a consultation booking and a contact message; the administrator reads exactly that in the funnels, acquisition, engagement and observations
// B  a visitor who declines, and a browser that sends Global Privacy Control: no request, no storage, no measurement with the form
// C  the measurement unreachable (aborted, answering 500, never answering): the quote request and the booking go through as ever
// D  consent taken back; a signed-in administrator on the public site; the privacy notice in three languages; a phone
//
// Needs a FRESH scratch server started with RATE_LIMITS=false (the whole journey comes from one address: the forms' limits and the global limit would stop it) and a
// THROW-AWAY database.
const fs = require('fs')
const path = require('path')
const { DatabaseSync } = require('node:sqlite')
const { launch, newPage } = require('../audit/lib.cjs')

const arg = (name, fallback) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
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
const TOKEN = 'SECRETTOKEN-do-not-keep-123'
const LANDING = `/en/?utm_source=newsletter&utm_medium=email&utm_campaign=Spring+Launch&token=${TOKEN}`

/** Rows of the throw-away database, read only. */
const query = (sql) => {
  const db = new DatabaseSync(DB, { readOnly: true })
  try {
    return db.prepare(sql).all()
  } finally {
    db.close()
  }
}
const counts = () => query('SELECT (SELECT COUNT(*) FROM analytics_visits) AS visits, (SELECT COUNT(*) FROM analytics_events) AS events, (SELECT COUNT(*) FROM lead_attribution) AS leads')[0]

/** A visitor's browser that records what it sends to the measurement and the forms, and any error of the page. */
async function visitor(browser, options = {}) {
  const made = await newPage(browser, { width: 1440, height: 900, locale: 'en-GB', reduced: true, ...options })
  const { page } = made
  const seen = { events: [], statuses: [], forms: [], problems: [] }
  page.on('pageerror', (error) => seen.problems.push(`pageerror ${error.message.slice(0, 160)}`))
  page.on('console', (message) => message.type() === 'error' && !/Failed to load resource|WebGL|GPU stall|swiftshader|ERR_FAILED|ERR_ABORTED/i.test(message.text()) && seen.problems.push(message.text().slice(0, 160)))
  page.on('request', (request) => {
    const url = request.url()
    if (request.method() !== 'POST' || !url.includes('/api/')) return
    const body = request.postData()
    if (url.includes('/api/analytics/events')) seen.events.push(body ? JSON.parse(body) : null)
    else seen.forms.push({ url: new URL(url).pathname, body: body ? JSON.parse(body) : null })
  })
  page.on('response', (response) => response.url().includes('/api/analytics/events') && seen.statuses.push(response.status()))
  current = page
  return { ...made, seen }
}
const names = (seen) => seen.events.flatMap((batch) => (batch ? batch.events.map((e) => e.name) : []))
const storage = (page) => page.evaluate(() => ({ session: sessionStorage.getItem('cc-visit-v1'), local: localStorage.getItem('cc-measure-v1') }))
const banner = (page) => page.getByRole('region', { name: 'Measurement and privacy' })
const noSideways = async (page, where) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `${where} scrolls sideways`)

/** In-app navigation, as a visitor does it: follow a link on the page. */
async function follow(page, selector, urlPart) {
  await page.locator(selector).first().click()
  await page.waitForURL((url) => url.pathname.includes(urlPart), { timeout: 20000 })
  await page.waitForTimeout(700)
}

const next = (page) => page.locator('main form button[type=submit]').last().click()

/** The request builder from its first step to the backend's 201. */
async function sendQuote(page, who) {
  await page.goto(`${BASE}/en/services/configure`, { waitUntil: 'load' })
  await page.waitForSelector('form h2')
  await page.getByRole('checkbox', { name: /New website/ }).check({ force: true })
  await next(page)
  await page.waitForFunction(() => /package/i.test(document.querySelector('form h2')?.textContent ?? ''))
  await page.getByRole('radio', { name: /Launch/ }).check({ force: true })
  for (let guard = 0; guard < 5; guard += 1) {
    if (await page.locator('main textarea').first().isVisible().catch(() => false)) break
    await next(page)
    await page.waitForTimeout(400)
  }
  await page.locator('main textarea').first().fill(`${who}: a small website for a bakery with opening hours and a contact form.`)
  const groups = await page.evaluate(() => [...new Set([...document.querySelectorAll('main input[type=radio]')].map((r) => r.name))])
  for (const name of groups) await page.locator(`main input[type=radio][name="${name}"]`).first().check({ force: true })
  await next(page)
  await page.waitForTimeout(400)
  await next(page)
  await page.waitForTimeout(400)
  await page.getByLabel('Your name', { exact: true }).fill('Growth Tester')
  await page.getByLabel('Email address', { exact: true }).fill(`${who}@example.test`)
  await page.locator('main input[type=checkbox]').first().check({ force: true })
  const response = page.waitForResponse((r) => r.url().includes('/api/quote-requests') && r.request().method() === 'POST', { timeout: 20000 })
  await next(page)
  const reply = await response
  expect(reply.status() === 201, `the quote request got ${reply.status()}`)
}

/** A consultation booked through the page, to the confirmation. */
async function book(page, who) {
  await page.goto(`${BASE}/en/consultation/`, { waitUntil: 'load' })
  await page.getByRole('radio', { name: /Discovery call/ }).check({ timeout: 20000 })
  await page.getByRole('button', { name: 'Continue' }).click()
  const day = page.locator('button[data-state="available"]').first()
  await day.waitFor({ timeout: 15000 })
  await day.click()
  const times = page.locator('fieldset input[type=radio]')
  await times.first().waitFor({ timeout: 10000 })
  await times.first().check()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Growth Tester')
  await page.getByLabel('Email address', { exact: true }).fill(`${who}@example.test`)
  await page.getByRole('checkbox', { name: /I understand that my details/ }).check()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Confirm booking' }).click()
  await page.getByRole('heading', { name: 'Booking confirmed' }).waitFor({ timeout: 15000 })
}

async function sendContact(page, who) {
  await page.goto(`${BASE}/en/contact`, { waitUntil: 'load' })
  await page.getByLabel('Name', { exact: false }).first().waitFor()
  await page.locator('main form input[autocomplete=name]').fill('Growth Tester')
  await page.locator('main form input[type=email]').fill(`${who}@example.test`)
  await page.locator('main form input[type=radio]').first().check({ force: true })
  await page.locator('main form input[autocomplete=off]').first().fill('A question about a website')
  await page.locator('main form textarea').fill('I would like to know whether you could build a small website for my shop.')
  await page.locator('main form input[type=checkbox]').first().check({ force: true })
  const response = page.waitForResponse((r) => r.url().includes('/api/contact') && r.request().method() === 'POST', { timeout: 20000 })
  await page.locator('main form button[type=submit]').click()
  const reply = await response
  expect(reply.status() === 201, `the message got ${reply.status()}`)
}

/** The administrator's own requests, with its cookie. */
async function administrator(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'en-GB', reducedMotion: 'reduce' })
  const login = await context.request.post(`${BASE}/api/admin/login`, { data: { email: EMAIL, password: PASSWORD }, headers: { Origin: BASE } })
  expect(login.status() === 200, `sign-in got ${login.status()}`)
  const csrf = (await login.json()).data.csrfToken
  const send = async (method, url, data) => {
    const reply = await context.request.fetch(`${BASE}${url}`, { method, data, headers: { Origin: BASE, 'X-CSRF-Token': csrf } })
    expect(reply.status() < 300, `${method} ${url} got ${reply.status()}: ${(await reply.text()).slice(0, 200)}`)
    return (await reply.json()).data
  }
  const section = async (name) => (await send('GET', `/api/admin/analytics?section=${name}&period=today`)).section
  return { context, send, section }
}

;(async () => {
  if (!EMAIL || !PASSWORD || !DB) throw new Error('usage: --base= --email= --password= --db=<sqlite> [--out=]')
  const browser = await launch()
  const owner = await administrator(browser)
  await owner.send('PUT', '/api/admin/consultation-types/discovery', { durationMinutes: 30, enabled: true })
  await owner.send('PUT', '/api/admin/booking-hours', { hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '00:00', end: '24:00' })) })
  await owner.send('PUT', '/api/admin/booking-settings', { enabled: true, timeZone: 'Europe/Budapest', slotStepMinutes: 60, bufferMinutes: 0, minNoticeHours: 1, horizonDays: 60 })

  console.log('A  A visitor from a campaign link, to a quote request, a booking and a message')
  const a = await visitor(browser)
  await step('nothing is made or sent before the visitor answers the question', async () => {
    await a.page.goto(`${BASE}${LANDING}`, { waitUntil: 'load' })
    await banner(a.page).waitFor({ timeout: 20000 })
    expect(/on this site’s own server/.test(await banner(a.page).innerText()), 'the question does not describe the own collector')
    await sleep(1500)
    const kept = await storage(a.page)
    expect(a.seen.events.length === 0 && kept.session === null && kept.local === null, `sent ${a.seen.events.length}, stored ${JSON.stringify(kept)}`)
  })
  await step('after agreeing, the page on screen is reported, and the server keeps it', async () => {
    await banner(a.page).getByRole('button', { name: 'Accept' }).click()
    await a.page.waitForResponse((r) => r.url().includes('/api/analytics/events'), { timeout: 10000 })
    await sleep(300)
    expect(names(a.seen).includes('page_viewed') && a.seen.statuses.every((s) => s === 202), `${names(a.seen)} ${a.seen.statuses}`)
    const visit = a.seen.events[0].visit
    expect(visit.touch.source === 'newsletter' && visit.touch.campaign === 'spring-launch' && visit.landing === '/', JSON.stringify(visit))
  })
  await step('pages, a project and its button, a service, a Lab experience and a language switch are reported once each as the visitor moves', async () => {
    await follow(a.page, 'header nav a[href="/en/work"]', '/work')
    await follow(a.page, 'main a[href="/en/work/spendly"]', '/work/spendly')
    await a.page.locator('[data-cta="project-contact"]').scrollIntoViewIfNeeded()
    await follow(a.page, '[data-cta="project-contact"]', '/contact')
    await a.page.goto(`${BASE}/en/services/website`, { waitUntil: 'load' })
    await a.page.locator('h1').waitFor()
    await sleep(900)
    await a.page.goto(`${BASE}/en/lab/liquid-matter`, { waitUntil: 'load' })
    await a.page.locator('h1').first().waitFor()
    await a.page.waitForTimeout(1200)
    const stage = a.page.locator('[data-lab-experiment] canvas, [data-lab-experiment] [tabindex="0"]').first()
    await stage.click({ position: { x: 300, y: 300 }, force: true })
    await a.page.waitForTimeout(300)
    await follow(a.page, 'a[hreflang="hu"]', '/hu/')
    await sleep(1500)
    // What the server stored is the truth: an event sent as a page is left goes by beacon, whose body the browser does not show to the test.
    const stored = Object.fromEntries(query('SELECT name, COUNT(*) AS n FROM analytics_events GROUP BY name').map((row) => [row.name, row.n]))
    for (const wanted of ['project_opened', 'cta_clicked', 'service_viewed', 'lab_experience_opened', 'lab_interaction', 'language_selected']) expect(stored[wanted] === 1, `${wanted}: ${stored[wanted] ?? 0} stored (${JSON.stringify(stored)})`)
    expect(counts().visits === 1, `the tab made ${counts().visits} visits`)
  })
  await step('the quote request goes through, carrying the visit and its campaign, and nothing of the address', async () => {
    await sendQuote(a.page, `growth-a-${stamp}`)
    const sent = a.seen.forms.find((f) => f.url === '/api/quote-requests')
    expect(sent.body.measurement?.visit.touch.campaign === 'spring-launch', JSON.stringify(sent.body.measurement))
    await sleep(1200)
    expect(names(a.seen).includes('form_started'), 'the form start was not reported')
  })
  await step('the consultation is booked through the page, with the visit', async () => {
    await book(a.page, `growth-b-${stamp}`)
    expect(a.seen.forms.find((f) => f.url === '/api/consultations/bookings').body.measurement?.v === 1, 'no measurement with the booking')
    await sleep(1200)
  })
  await step('a contact message goes through, with the visit', async () => {
    await sendContact(a.page, `growth-c-${stamp}`)
    expect(a.seen.forms.find((f) => f.url === '/api/contact').body.measurement?.v === 1, 'no measurement with the message')
    await sleep(1200)
    expect(a.seen.problems.length === 0, a.seen.problems.join(' | '))
  })
  await step('nothing the server stored holds the address’s other parameters, a typed word, a name or an e-mail address', async () => {
    const stored = JSON.stringify([query('SELECT * FROM analytics_visits'), query('SELECT * FROM analytics_events'), query('SELECT * FROM lead_attribution')])
    expect(!new RegExp(`${TOKEN}|example\\.test|Growth Tester|bakery`).test(stored), 'something private is stored')
    const c = counts()
    expect(c.visits === 1 && c.leads === 3, JSON.stringify(c))
  })
  await step('the administrator reads it: both funnels, the campaign, the project, the Lab and the language', async () => {
    const conversion = await owner.section('conversion')
    const stages = Object.fromEntries(conversion.extra.funnels.map((f) => [f.id, f.stages.map((s) => s.count)]))
    expect(JSON.stringify(stages) === JSON.stringify({ quote: [1, 1, 1, 1, 1], consultation: [1, 1, 1, 1, 1] }), JSON.stringify(stages))
    const value = (s, id) => s.metrics.find((m) => m.id === id).value
    expect(value(conversion, 'growthQuoteSubmissions') === 1 && value(conversion, 'growthBookingSubmissions') === 1 && value(conversion, 'growthContactSubmissions') === 1, 'submissions')
    const acquisition = await owner.section('acquisition')
    const campaign = acquisition.tables.find((t) => t.id === 'campaigns').rows.find((r) => r[0] === 'spring-launch')
    expect(campaign && campaign[1] === 'newsletter' && campaign[3] === 1 && campaign[6] === 1 && campaign[7] === 2 && campaign[8] === 0, JSON.stringify(campaign))
    const engagement = await owner.section('engagement')
    const project = engagement.tables.find((t) => t.id === 'projectEngagement').rows.find((r) => r[0] === 'spendly')
    expect(project && project[1] === 1 && project[3] === 1, JSON.stringify(project))
    const lab = engagement.tables.find((t) => t.id === 'labEngagement').rows.find((r) => r[0] === 'liquid-matter')
    expect(lab && lab[1] === 1 && lab[3] === 1, JSON.stringify(lab))
    const insights = await owner.section('insights')
    expect(insights.extra.insights.every((i) => i.status === 'insufficient'), 'an observation was made from one visit')
  })
  await step('the administration shows it: funnels, an about box with source and period, and “not enough data” observations', async () => {
    const page = await owner.context.newPage()
    current = page
    const problems = []
    page.on('pageerror', (error) => problems.push(error.message))
    await page.goto(`${BASE}/admin/analytics?section=conversion&period=today`, { waitUntil: 'networkidle' })
    await page.getByRole('combobox', { name: 'Language of this screen' }).selectOption('en').catch(() => undefined)
    await page.getByText('Quote funnel', { exact: true }).first().waitFor({ timeout: 20000 })
    await page.getByText('Sent a request').first().waitFor()
    const funnel = page.locator('[data-funnel="quote"]')
    await funnel.getByText('About these figures').click()
    await funnel.getByText('Visits that agreed to measurement (one per browser tab)').waitFor({ timeout: 5000 })
    expect(/period, visit language/.test(await funnel.innerText()), 'the filters are not named')
    await page.getByRole('tab', { name: 'Acquisition' }).click()
    await page.getByRole('cell', { name: 'newsletter' }).first().waitFor({ timeout: 15000 })
    expect((await page.locator('[data-collection="on"]').count()) === 1, 'the collection status is not shown')
    await page.getByRole('tab', { name: 'Observations' }).click()
    await page.getByText('No rule has enough data yet.').waitFor({ timeout: 15000 })
    if (OUT) await page.screenshot({ path: path.join(OUT, 'admin-observations.png'), fullPage: true })
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download CSV' }).click()
    const file = await (await download).path()
    expect(/\[table:insightRules\]/.test(fs.readFileSync(file, 'utf8')), 'the CSV lacks the rules')
    expect(problems.length === 0, problems.join(' | '))
    await page.close()
  })
  await a.context.close()

  console.log('B  Declining, and a browser that asks not to be tracked')
  await step('a visitor who declines sends nothing and keeps only the answer; the form goes without measurement', async () => {
    const before = counts()
    const b = await visitor(browser)
    await b.page.goto(`${BASE}${LANDING}`, { waitUntil: 'load' })
    await banner(b.page).getByRole('button', { name: 'No, thanks' }).click({ timeout: 20000 })
    await follow(b.page, 'header nav a[href="/en/work"]', '/work')
    await sendContact(b.page, `growth-d-${stamp}`)
    await sleep(1200)
    const kept = await storage(b.page)
    expect(b.seen.events.length === 0 && kept.session === null && kept.local === null, `${b.seen.events.length} ${JSON.stringify(kept)}`)
    expect(!('measurement' in b.seen.forms.find((f) => f.url === '/api/contact').body), 'measurement went with the form')
    expect(JSON.stringify(counts()) === JSON.stringify(before), `${JSON.stringify(before)} → ${JSON.stringify(counts())}`)
    await b.context.close()
  })
  await step('Global Privacy Control: no question, no request, nothing stored', async () => {
    const before = counts()
    const g = await visitor(browser, { extra: { extraHTTPHeaders: { 'Sec-GPC': '1' } } })
    await g.context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true, configurable: true }))
    await g.page.goto(`${BASE}${LANDING}`, { waitUntil: 'load' })
    await g.page.locator('h1').first().waitFor()
    await sleep(2000)
    await follow(g.page, 'header nav a[href="/en/work"]', '/work')
    expect((await banner(g.page).count()) === 0 && g.seen.events.length === 0, 'asked or sent')
    expect(JSON.stringify(counts()) === JSON.stringify(before), 'stored')
    await g.context.close()
  })

  console.log('C  The measurement is unreachable: the business goes on')
  await step('with the measurement aborted, answering 500 and never answering, the quote request and the booking go through', async () => {
    const c = await visitor(browser)
    let calls = 0
    await c.page.route('**/api/analytics/events', (route) => {
      calls += 1
      if (calls % 3 === 1) return route.abort()
      if (calls % 3 === 2) return route.fulfill({ status: 500, body: 'broken' })
      return new Promise(() => undefined)
    })
    await c.page.goto(`${BASE}${LANDING}`, { waitUntil: 'load' })
    await banner(c.page).getByRole('button', { name: 'Accept' }).click({ timeout: 20000 })
    await follow(c.page, 'header nav a[href="/en/work"]', '/work')
    await follow(c.page, 'main a[href="/en/work/spendly"]', '/work/spendly')
    const started = Date.now()
    await sendQuote(c.page, `growth-e-${stamp}`)
    await book(c.page, `growth-f-${stamp}`)
    expect(Date.now() - started < 60000, 'the flows took too long')
    expect(calls >= 3, `the measurement was only tried ${calls} times`)
    expect(c.seen.problems.length === 0, c.seen.problems.join(' | '))
    await c.context.close()
  })

  console.log('D  Taking consent back, a signed-in administrator, the notice, a phone')
  await step('taking consent back removes what the browser kept, and nothing more is sent', async () => {
    const d = await visitor(browser)
    await d.page.goto(`${BASE}/en/work`, { waitUntil: 'load' })
    await banner(d.page).getByRole('button', { name: 'Accept' }).click({ timeout: 20000 })
    await sleep(1500)
    expect((await storage(d.page)).session !== null, 'nothing was kept after agreeing')
    await d.page.getByRole('button', { name: 'Measurement settings' }).click()
    await banner(d.page).getByRole('button', { name: 'No, thanks' }).click()
    await sleep(500)
    const kept = await storage(d.page)
    expect(kept.session === null && kept.local === null, JSON.stringify(kept))
    const sentBefore = d.seen.events.length
    await follow(d.page, 'header nav a[href="/en/about"]', '/about')
    await sleep(1200)
    expect(d.seen.events.length === sentBefore, 'something was still sent')
    await d.context.close()
  })
  await step('a signed-in administrator on the public site is answered 204 and counted nowhere', async () => {
    const before = counts()
    const page = await owner.context.newPage()
    current = page
    const statuses = []
    page.on('response', (r) => r.url().includes('/api/analytics/events') && statuses.push(r.status()))
    await page.addInitScript(() => localStorage.setItem('cc-consent-v1', '{"v":1,"analytics":true}'))
    await page.goto(`${BASE}/en/work`, { waitUntil: 'load' })
    await sleep(2500)
    expect(statuses.length > 0 && statuses.every((s) => s === 204), `${statuses}`)
    expect(JSON.stringify(counts()) === JSON.stringify(before), 'counted')
    await page.evaluate(() => localStorage.removeItem('cc-consent-v1'))
    await page.close()
  })
  await step('the privacy notice describes the own collector and both stored items, in three languages', async () => {
    const p = await visitor(browser)
    for (const [lang, words] of [['hu', 'a saját szerverén gyűjti'], ['en', 'records on its own server'], ['nl', 'op zijn eigen server']]) {
      await p.page.goto(`${BASE}/${lang}/privacy`, { waitUntil: 'load' })
      await p.page.locator('#privacy-measurement').waitFor({ timeout: 20000 })
      const text = await p.page.locator('main').innerText()
      expect(text.includes(words) && text.includes('cc-visit-v1') && text.includes('cc-measure-v1'), `${lang}: the notice does not say it`)
    }
    await p.context.close()
  })
  for (const width of [390, 320]) {
    await step(`${width} px phone: the question fits, the builder and the notice do not scroll sideways`, async () => {
      const m = await visitor(browser, { width, height: 760, mobile: true })
      await m.page.goto(`${BASE}/hu/services/configure`, { waitUntil: 'load' })
      await m.page.locator('[data-bottom-bar]').first().waitFor({ timeout: 20000 })
      await noSideways(m.page, 'builder with the question')
      if (OUT) await m.page.screenshot({ path: path.join(OUT, `banner-${width}.png`) })
      await m.page.getByRole('button', { name: 'Elfogadom' }).click()
      await m.page.goto(`${BASE}/nl/privacy`, { waitUntil: 'load' })
      await m.page.locator('#privacy-measurement').waitFor()
      await noSideways(m.page, 'privacy')
      expect(m.seen.problems.length === 0, m.seen.problems.join(' | '))
      await m.context.close()
    })
  }

  await owner.context.close()
  await browser.close()
  console.log(`\n${passed} / ${passed + failed} steps passed`)
  process.exit(failed ? 1 : 0)
})().catch((error) => {
  console.error(error)
  process.exit(2)
})
