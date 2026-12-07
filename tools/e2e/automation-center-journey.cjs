// AUTOMATION CENTER (PROMPT 41), in a real Chrome: an administrator creates, reviews, switches on, previews, runs, pauses, approves, changes and switches off automations, checks what is
// due, filters the runs and reads the new analytics section; an editor is refused. The screens run against the BUILT administration served by the real backend with a throw-away
// database: the real routes, permissions, engine and database are in play. No model is called (the proposal type is deterministic), no e-mail is sent, nothing leaves the machine.
//
//   1. a scratch backend with a throw-away database, started with AI_AUTOMATION_ENABLED=true and RATE_LIMITS=false, an administrator AND an editor, then
//   2. AUDIT_PLAYWRIGHT=/path/to/playwright node tools/e2e/automation-center-journey.cjs --base=http://127.0.0.1:8795 \
//        --email=admin@example.test --password=... --editor=editor@example.test --editor-password=... --db=<scratch database> --mail=<scratch mail dir> [--out=<dir>]
//
// With --db the scratch database is read (read only) to prove what each press wrote; with --mail it counts the e-mails the server wrote (an automation must write none).
// It leaves automations in several states and runs of several results, which tools/audit/audit-automation-center.cjs then looks at on the SAME server.
const fs = require('fs')
const path = require('path')
const { launch, newPage } = require('../audit/lib.cjs')

const arg = (name, fallback) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const BASE = arg('base', 'http://127.0.0.1:8795').replace(/\/$/, '')
const EMAIL = arg('email', '')
const PASSWORD = arg('password', '')
const EDITOR = arg('editor', '')
const EDITOR_PASSWORD = arg('editor-password', '')
const OUT = arg('out', '')
const DB = arg('db', '')
const MAIL = arg('mail', '')
if (OUT) fs.mkdirSync(OUT, { recursive: true })
if (!EMAIL || !PASSWORD) {
  console.error('Give --email and --password of an administrator in a throw-away database.')
  process.exit(2)
}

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
    console.log(`  FAIL  ${name}\n        ${String(error.message || error).split('\n')[0]}`)
    if (current && OUT) {
      await current.screenshot({ path: path.join(OUT, `FAIL-${failed}.png`) }).catch(() => undefined)
      const text = await current.locator('main').innerText().catch(() => '')
      console.log(`        page: ${text.replace(/\s+/g, ' ').slice(0, 600)}`)
    }
  }
}
const expect = (condition, message) => {
  if (!condition) throw new Error(message)
}
const shot = async (page, name) => {
  if (OUT) await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: false })
}

const query = (sql, ...params) => {
  if (!DB) return null
  const { DatabaseSync } = require('node:sqlite')
  const handle = new DatabaseSync(DB, { readOnly: true })
  try {
    return handle.prepare(sql).all(...params)
  } finally {
    handle.close()
  }
}
const count = (sql, ...params) => {
  const rows = query(sql, ...params)
  return rows === null ? null : rows[0].n
}
const mails = () => (MAIL && fs.existsSync(MAIL) ? fs.readdirSync(MAIL).length : null)

async function signIn(browser, { email, password, width = 1440, height = 900, mobile = false, scheme = 'dark', language = 'en' }) {
  const { context, page } = await newPage(browser, { width, height, mobile, scheme, reduced: true, extra: { bypassCSP: true, locale: 'en-GB' } })
  // The screen's language to start with; a pick made on the screen is kept (this runs on every load, so it must not overwrite one).
  await context.addInitScript(`try { if (!localStorage.getItem('cc-admin-automation-language')) localStorage.setItem('cc-admin-automation-language', '${language}') } catch (e) {}`)
  const problems = []
  page.on('pageerror', (error) => problems.push(`pageerror ${error.message.slice(0, 160)}`))
  page.on('console', (message) => {
    // A refused request (the editor's 403) is logged by the browser itself; that is expected and checked on its own.
    if (message.type() === 'error' && !/Failed to load resource|status of 4\d\d/.test(message.text())) problems.push(message.text().slice(0, 160))
  })
  await page.goto(`${BASE}/admin/login`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('input[type=email]')
  await page.waitForTimeout(1200)
  await page.fill('input[type=email]', email)
  await page.fill('input[type=password]', password)
  await page.click('button[type=submit]')
  await page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 15000 })
  const csrf = await page.evaluate(async () => (await (await fetch('/api/admin/session')).json()).data.csrfToken)
  const call = (method, url, body) =>
    page.evaluate(
      async ([method, url, body, csrf]) => {
        const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: body === undefined ? undefined : JSON.stringify(body) })
        return { status: response.status, json: await response.json().catch(() => null) }
      },
      [method, url, body, csrf],
    )
  current = page
  return { context, page, call, problems }
}

const settle = async (page) => {
  await page.waitForLoadState('networkidle').catch(() => undefined)
  for (let index = 0; index < 50; index += 1) {
    if (!(await page.$('[aria-busy="true"]'))) break
    await page.waitForTimeout(100)
  }
}
const noSideways = async (page, label) => {
  const [scrollWidth, innerWidth] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth])
  expect(scrollWidth <= innerWidth + 1, `${label}: the page scrolls sideways (${scrollWidth} > ${innerWidth})`)
}
const until = async (condition, message) => {
  for (let index = 0; index < 100; index += 1) {
    if (await condition()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(message)
}
const mainText = (page) => page.locator('main').innerText()
const referenceOf = (page) => {
  const match = /\/automation-center\/(AUT-[A-Z0-9]{8})/.exec(page.url())
  if (!match) throw new Error(`not on an automation page: ${page.url()}`)
  return match[1]
}
/** The confirmation dialog: checks its question, then answers with the given button. */
async function answer(page, title, buttonName) {
  const dialog = page.locator('dialog[open]')
  await dialog.waitFor({ timeout: 5000 })
  expect((await dialog.innerText()).includes(title), `the dialog does not ask "${title}"`)
  await dialog.getByRole('button', { name: buttonName, exact: true }).click()
  await dialog.waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined)
  await until(async () => (await page.locator('dialog[open]').count()) === 0, 'the dialog did not close')
}
const pill = (page) => page.locator('header [data-state]').first()

;(async () => {
  const browser = await launch()
  const mailsAtStart = mails()
  const admin = await signIn(browser, { email: EMAIL, password: PASSWORD })
  const { page, call } = admin
  let readOnly = null
  let proposal = null

  console.log('The Automation Center (PROMPT 41)')

  await step('the overview says how scheduled automations run, with no claim of a separate scheduler', async () => {
    await page.goto(`${BASE}/admin/automation-center`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    expect((await page.locator('h1').innerText()).trim() === 'Automation Center', 'no "Automation Center" heading')
    const text = await mainText(page)
    expect(text.includes('There is no separate scheduler'), 'the scheduling note is missing')
    expect(text.includes('Nobody has checked yet.'), 'a fresh server claims an earlier check')
    expect(await page.getByRole('button', { name: 'Check what is due now' }).isVisible(), 'no "Check what is due now" button')
    await shot(page, '01-overview')
  })

  await step('the catalogue lists the 14 types with their risk, and the 10 things never automated', async () => {
    await page.getByRole('tab', { name: 'What it can do' }).click()
    await until(async () => page.url().includes('tab=catalog'), 'the tab is not in the address')
    const text = await mainText(page)
    for (const name of ['Overdue tasks', 'Quote requests and quotations waiting', 'Proposals for quote requests left new', 'Read and report', 'Prepare proposals', 'What is never automated']) {
      expect(text.includes(name), `the catalogue lacks "${name}"`)
    }
    const config = await call('GET', '/api/admin/automation-center/config')
    expect(config.json.data.types.length === 14, `the server lists ${config.json.data.types.length} types`)
    expect(config.json.data.unsupported.length === 10, 'the unsupported list is not 10 long')
    expect(config.json.data.scheduling === 'maintenance_and_on_request', 'the server claims another kind of scheduling')
    await shot(page, '02-catalog')
  })

  await step('a read-only automation is created as a draft from the form, with a daily schedule and a name', async () => {
    await page.goto(`${BASE}/admin/automation-center/new?type=overdue_tasks`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    expect((await page.getByLabel('Type', { exact: true }).inputValue()) === 'overdue_tasks', 'the form did not start from the chosen type')
    await page.getByLabel('Name (optional)').fill('Morning overdue check')
    await page.getByRole('combobox', { name: 'When it runs' }).selectOption('daily')
    await page.locator('input[type=time]').fill('07:30')
    await page.getByRole('button', { name: 'Create as a draft' }).click()
    await page.waitForURL(/\/automation-center\/AUT-[A-Z0-9]{8}$/, { timeout: 10000 })
    await settle(page)
    readOnly = referenceOf(page)
    const text = await mainText(page)
    expect(text.includes('Created as a draft.'), 'no confirmation of the creation')
    expect((await pill(page).innerText()).trim() === 'Draft', 'it is not a draft')
    expect(text.includes('Every day at 07:30'), 'the schedule is not worded')
    expect(text.includes('Read and report'), 'the risk is not shown')
    if (DB) expect(count('SELECT COUNT(*) AS n FROM automations WHERE reference = ? AND status = ? AND schedule_time = ?', readOnly, 'draft', '07:30') === 1, 'the database has no such draft')
  })

  await step('the form refuses an out-of-range setting with the field\'s own message (server-side check)', async () => {
    const refused = await call('POST', '/api/admin/automation-center/automations', { type: 'upcoming_deadlines', params: { days: 99 }, schedule: { kind: 'none' } })
    expect(refused.status === 422 && refused.json.error.details.fields['params.days'] === 'invalid', `the server accepted days=99 (${refused.status})`)
    await page.goto(`${BASE}/admin/automation-center/new?type=upcoming_deadlines`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    await page.getByLabel('Days ahead').fill('99')
    await page.getByRole('button', { name: 'Create as a draft' }).click()
    await until(async () => (await mainText(page)).includes('This value is not accepted.'), 'no message next to the field')
    expect(page.url().includes('/new'), 'it left the form')
  })

  await step('switching it on makes it active and records who it runs as', async () => {
    await page.goto(`${BASE}/admin/automation-center/${readOnly}`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    await page.getByRole('button', { name: 'Switch on', exact: true }).click()
    await until(async () => (await pill(page).innerText()).trim() === 'Active', 'it did not become active')
    const text = await mainText(page)
    expect(text.includes('Switched on.'), 'no confirmation')
    expect(text.includes(EMAIL), 'the owner is not shown')
  })

  await step('a preview runs the check without counting it: marked as a preview, no audit line, no e-mail', async () => {
    const auditBefore = count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'automation.run'")
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    await until(async () => /Run RUN-[A-Z0-9]{8}: Completed\. \(Preview\)/.test(await mainText(page)), 'no preview result line')
    if (DB) {
      expect(count('SELECT COUNT(*) AS n FROM automation_runs r JOIN automations a ON a.id = r.automation_id WHERE a.reference = ? AND r.simulated = 1', readOnly) === 1, 'no simulated run stored')
      expect(count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'automation.run'") === auditBefore, 'a preview wrote an audit line of a run')
    }
  })

  await step('"Run now" asks first, then records a real run that the run page explains', async () => {
    await page.getByRole('button', { name: 'Run now', exact: true }).click()
    await answer(page, 'Run it now?', 'Run now')
    await until(async () => /Run RUN-[A-Z0-9]{8}: Completed\./.test(await mainText(page)), 'no run result line')
    await page.getByRole('link', { name: 'Open the run' }).click()
    await page.waitForURL(/\/automation-center\/runs\/RUN-[A-Z0-9]{8}$/)
    await settle(page)
    const text = await mainText(page)
    for (const words of ['What it found', 'A person', 'Completed']) expect(text.includes(words), `the run page lacks "${words}"`)
    // The technical details are folded away until asked for, and say which version ran.
    const details = page.locator('details', { hasText: 'Technical details' })
    expect(!(await details.getAttribute('open')), 'the technical details are open by default')
    await details.locator('summary').click()
    expect((await details.innerText()).includes('Version it ran'), 'the technical details do not open')
    if (DB) {
      expect(count("SELECT COUNT(*) AS n FROM automation_runs r JOIN automations a ON a.id = r.automation_id WHERE a.reference = ? AND r.simulated = 0 AND r.status = 'completed' AND r.trigger = 'manual'", readOnly) === 1, 'no real run stored')
      expect(count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'automation.run' AND entity_id = ?", readOnly) === 1, 'the real run has no audit line')
    }
    await shot(page, '03-run')
  })

  await step('pausing asks first, stops real runs (the button goes, the server refuses), keeps the preview', async () => {
    await page.goto(`${BASE}/admin/automation-center/${readOnly}`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    await answer(page, 'Pause this automation?', 'Pause')
    await until(async () => (await pill(page).innerText()).trim() === 'Paused', 'it did not pause')
    expect((await page.getByRole('button', { name: 'Run now', exact: true }).count()) === 0, 'a paused automation still offers "Run now"')
    expect(await page.getByRole('button', { name: 'Preview', exact: true }).isVisible(), 'the preview is gone')
    const refused = await call('POST', `/api/admin/automation-center/automations/${readOnly}/run`, { idempotencyKey: 'a'.repeat(24) })
    expect(refused.status === 409 && refused.json.error.details.reason === 'not_active', `a paused automation ran (${refused.status})`)
  })

  await step('Escape in a confirmation is a "no", and focus goes back to the button', async () => {
    const disable = page.getByRole('button', { name: 'Switch off', exact: true })
    await disable.focus()
    await page.keyboard.press('Enter')
    await page.locator('dialog[open]').waitFor()
    await page.keyboard.press('Escape')
    await until(async () => (await page.locator('dialog[open]').count()) === 0, 'Escape did not close the dialog')
    expect((await pill(page).innerText()).trim() === 'Paused', 'Escape changed something')
    expect(await disable.evaluate((element) => element === document.activeElement), 'focus did not come back to the button')
  })

  await step('resuming makes it active again', async () => {
    await page.getByRole('button', { name: 'Resume', exact: true }).click()
    await until(async () => (await pill(page).innerText()).trim() === 'Active', 'it did not resume')
  })

  await step('the proposal type waits for an approval of its exact version; the button needs the explicit confirmation', async () => {
    await page.goto(`${BASE}/admin/automation-center/new?type=stale_request_triage`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    expect((await mainText(page)).includes('Prepare proposals'), 'the risk of the type is not shown on the form')
    await page.getByRole('button', { name: 'Create as a draft' }).click()
    await page.waitForURL(/\/automation-center\/AUT-[A-Z0-9]{8}$/)
    await settle(page)
    proposal = referenceOf(page)
    await page.getByRole('button', { name: 'Ask for approval', exact: true }).click()
    await until(async () => (await pill(page).innerText()).trim() === 'Waiting for approval', 'it is not waiting for approval')
    const approve = page.getByRole('button', { name: 'Approve and switch on' })
    expect(await approve.isDisabled(), 'the approval works without the confirmation')
    await page.getByLabel(/I reviewed this configuration \(version 1\)/).check()
    expect(await approve.isEnabled(), 'the confirmation does not enable the approval')
    await approve.click()
    await until(async () => (await pill(page).innerText()).trim() === 'Active', 'the approval did not switch it on')
    expect((await mainText(page)).includes('for version 1.'), 'the approval does not name its version')
    if (DB) expect(count('SELECT COUNT(*) AS n FROM automations WHERE reference = ? AND approved_version = 1 AND approved_hash = config_hash', proposal) === 1, 'the approval is not bound to version 1 and its configuration')
    await shot(page, '04-approved')
  })

  await step('an approval of another configuration is refused by the server (the fingerprint must match)', async () => {
    const detail = await call('GET', `/api/admin/automation-center/automations/${proposal}`)
    const refused = await call('POST', `/api/admin/automation-center/automations/${proposal}/approve`, { version: detail.json.data.version, configHash: '0'.repeat(64), confirm: true })
    expect(refused.status === 409 || refused.status === 422, `a wrong fingerprint was accepted (${refused.status})`)
  })

  await step('changing the settings makes version 2, withdraws the approval and says so in the history', async () => {
    await page.getByRole('link', { name: 'Change the configuration' }).click()
    await page.waitForURL(/\/edit$/)
    await settle(page)
    await page.getByLabel('At most this many proposals a run').fill('2')
    await page.getByRole('button', { name: 'Save as a new version' }).click()
    await page.waitForURL(/\/automation-center\/AUT-[A-Z0-9]{8}$/)
    await settle(page)
    const text = await mainText(page)
    expect(text.includes('Saved as version 2.'), 'no "version 2" confirmation')
    expect((await pill(page).innerText()).trim() === 'Waiting for approval', 'a changed proposal automation kept running')
    expect(text.includes('The approval of version 1 no longer matches this configuration.'), 'the withdrawn approval is not explained')
    expect(text.includes('Approval no longer valid'), 'the history does not show the withdrawal')
    if (DB) expect(count("SELECT COUNT(*) AS n FROM automation_events e JOIN automations a ON a.id = e.automation_id WHERE a.reference = ? AND e.kind = 'approval_invalidated'", proposal) === 1, 'no approval_invalidated event stored')
  })

  await step('the approvals tab lists it, and points to the proposals for one-by-one decisions', async () => {
    await page.goto(`${BASE}/admin/automation-center?tab=approvals`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    expect(await page.getByRole('link', { name: 'Proposals for quote requests left new' }).first().isVisible(), 'the waiting automation is not listed')
    expect(await page.getByRole('link', { name: 'Open the proposals' }).isVisible(), 'no way to the proposals')
  })

  await step('switching off asks first, keeps the history, and needs a new decision to come back', async () => {
    await page.goto(`${BASE}/admin/automation-center/${readOnly}`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    await page.getByRole('button', { name: 'Switch off', exact: true }).click()
    await answer(page, 'Switch this automation off?', 'Switch off')
    await until(async () => (await pill(page).innerText()).trim() === 'Switched off', 'it did not switch off')
    expect(await page.getByRole('button', { name: 'Switch on again', exact: true }).isVisible(), 'no way back on')
    const text = await mainText(page)
    expect((await page.getByRole('button', { name: 'Run now', exact: true }).count()) === 0, 'a switched-off automation still offers a real run')
    if (DB) expect(count('SELECT COUNT(*) AS n FROM automation_runs r JOIN automations a ON a.id = r.automation_id WHERE a.reference = ?', readOnly) >= 2, 'its runs were removed')
  })

  await step('"Check what is due now" is honest: a time that had passed before the automation was switched on is not run', async () => {
    const created = await call('POST', '/api/admin/automation-center/automations', { type: 'pending_approvals', label: 'Approvals reminder', params: {}, schedule: { kind: 'daily', time: '00:00' } })
    expect(created.status === 201, `not created (${created.status})`)
    const on = await call('POST', `/api/admin/automation-center/automations/${created.json.data.reference}/activate`, { version: created.json.data.version })
    expect(on.status === 200, `not switched on (${on.status})`)
    await page.goto(`${BASE}/admin/automation-center`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    await page.getByRole('button', { name: 'Check what is due now' }).click()
    await until(async () => (await mainText(page)).includes('Scheduled automations checked: 1. Ran: 0, skipped: 0, failed: 0, not due: 1.'), 'no (or another) result of the check')
    if (DB) expect(count("SELECT COUNT(*) AS n FROM automation_runs WHERE trigger = 'schedule'") === 0, 'a slot from before switching on was run')
    expect(!(await mainText(page)).includes('Nobody has checked yet.'), 'the last check is not shown')
    await shot(page, '05-evaluated')
  })

  await step('the runs view filters by result and by who started it, in the address', async () => {
    await page.goto(`${BASE}/admin/automation-center?tab=runs`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    const all = await page.locator('tbody tr').count()
    // A preview and a real run of the first automation (the scheduled one had nothing due).
    expect(all === 2, `${all} runs listed`)
    await page.getByLabel('Status', { exact: true }).selectOption('completed')
    await until(async () => page.url().includes('status=completed'), 'the filter is not in the address')
    await settle(page)
    const statuses = await page.locator('tbody tr [data-state]').allInnerTexts()
    expect(statuses.length > 0 && statuses.every((text) => text.trim() === 'Completed'), `other results are listed: ${statuses.join(', ')}`)
    await page.getByLabel('Started by').selectOption('manual')
    await until(async () => page.url().includes('trigger=manual'), 'the trigger filter is not in the address')
    await settle(page)
    await page.getByRole('button', { name: 'Reset filters' }).click()
    await until(async () => !page.url().includes('status='), 'the filters were not reset')
  })

  await step('the automations view searches by name and filters by state', async () => {
    await page.goto(`${BASE}/admin/automation-center?tab=automations&status=disabled`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    const rows = await page.locator('tbody tr').allInnerTexts()
    expect(rows.length === 1 && rows[0].includes('Morning overdue check'), `the state filter shows ${rows.length} rows`)
    await page.goto(`${BASE}/admin/automation-center?tab=automations&q=Approvals`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    const found = await page.locator('tbody tr').allInnerTexts()
    expect(found.length === 1 && found[0].includes('Approvals reminder'), `the search shows ${found.length} rows`)
  })

  await step('the business analytics has an Automations section with real counts and an honest note', async () => {
    await page.goto(`${BASE}/admin/analytics?section=automation`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    await until(async () => (await mainText(page)).includes('Runs completed'), 'the section has no "Runs completed"')
    const text = await mainText(page)
    for (const words of ['Automations set up', 'Waiting for your approval', 'Average run time', 'Runs by automation type', 'Previews change nothing', 'Nothing here estimates time or money saved']) {
      expect(text.toLowerCase().includes(words.toLowerCase()), `the section lacks "${words}"`)
    }
    const api = await call('GET', '/api/admin/analytics?section=automation')
    const metric = (id) => api.json.data.section.metrics.find((m) => m.id === id)
    expect(metric('automationsConfigured').value === 3, `configured = ${metric('automationsConfigured').value}`)
    // One real run completed; the preview is not counted.
    expect(metric('automationRunsCompleted').value === 1, `completed runs = ${metric('automationRunsCompleted').value}`)
    await shot(page, '06-analytics')
  })

  await step('the screen speaks Hungarian when picked, and keeps the pick', async () => {
    await page.goto(`${BASE}/admin/automation-center/${proposal}`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    await page.getByLabel('Language of this screen').selectOption('hu')
    await until(async () => (await pill(page).innerText()).trim() === 'Jóváhagyásra vár', 'the state is not in Hungarian')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await settle(page)
    expect((await pill(page).innerText()).trim() === 'Jóváhagyásra vár', 'the pick was not kept')
    await page.getByLabel(/képernyő nyelve/i).selectOption('en')
    await until(async () => (await pill(page).innerText()).trim() === 'Waiting for approval', 'back to English failed')
  })

  await step('on a phone the overview and an automation fit the width, and the dialog can be answered', async () => {
    const phone = await signIn(browser, { email: EMAIL, password: PASSWORD, width: 390, height: 844, mobile: true, scheme: 'light' })
    for (const target of ['/admin/automation-center', '/admin/automation-center?tab=runs', `/admin/automation-center/${proposal}`, '/admin/automation-center/new?type=failed_jobs']) {
      await phone.page.goto(`${BASE}${target}`, { waitUntil: 'domcontentloaded' })
      await settle(phone.page)
      await noSideways(phone.page, target)
    }
    await phone.page.goto(`${BASE}/admin/automation-center/${proposal}`, { waitUntil: 'domcontentloaded' })
    await settle(phone.page)
    await phone.page.getByRole('button', { name: 'Back to draft', exact: true }).click()
    await answer(phone.page, 'Back to draft?', 'Go back')
    expect((await phone.page.locator('header [data-state]').first().innerText()).trim() === 'Waiting for approval', '"Go back" changed something')
    await shot(phone.page, '07-phone')
    expect(phone.problems.length === 0, `console errors: ${phone.problems.join(' | ')}`)
    await phone.context.close()
    current = page
  })

  if (EDITOR && EDITOR_PASSWORD) {
    await step('an editor may not open the Automation Center: the screen says so and the server refuses', async () => {
      const editor = await signIn(browser, { email: EDITOR, password: EDITOR_PASSWORD })
      await editor.page.goto(`${BASE}/admin/automation-center`, { waitUntil: 'domcontentloaded' })
      await settle(editor.page)
      expect((await editor.page.locator('main').innerText()).includes('Your role may not do this.'), 'the editor is not told')
      const config = await editor.call('GET', '/api/admin/automation-center/config')
      const create = await editor.call('POST', '/api/admin/automation-center/automations', { type: 'overdue_tasks', params: {}, schedule: { kind: 'none' } })
      expect(config.status === 403 && create.status === 403, `the server let an editor in (${config.status}, ${create.status})`)
      await editor.context.close()
      current = page
    })
  }

  await step('leaves one automation in every state, and a run that says why its data is unavailable (for the audit)', async () => {
    const make = async (type, label) => {
      const created = await call('POST', '/api/admin/automation-center/automations', { type, label, params: {}, schedule: { kind: 'none' } })
      expect(created.status === 201, `${type} not created (${created.status})`)
      return created.json.data
    }
    const move = async (item, name) => {
      const moved = await call('POST', `/api/admin/automation-center/automations/${item.reference}/${name}`, { version: item.version })
      expect(moved.status === 200, `${name} refused (${moved.status})`)
      return moved.json.data
    }
    await make('failed_jobs', null)
    await move(await move(await make('overdue_tasks', 'Paused example'), 'activate'), 'pause')
    await move(await make('maintenance_reminders', 'Cancelled example'), 'cancel')
    const gaps = await move(await make('measurement_gaps', null), 'activate')
    const run = await call('POST', `/api/admin/automation-center/automations/${gaps.reference}/run`, { idempotencyKey: 'b'.repeat(24) })
    expect(run.status === 200 || run.status === 201, `the run was refused (${run.status})`)
    expect(run.json.data.outcome.outcome === 'unavailable' && run.json.data.reason === 'collection_off', `the run says ${run.json.data.outcome.outcome} / ${run.json.data.reason}`)
    await page.goto(`${BASE}/admin/automation-center/runs/${run.json.data.reference}`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    expect((await mainText(page)).includes('Visit measurement is switched off'), 'the reason is not worded on the run page')
    const statuses = await call('GET', '/api/admin/automation-center/automations?pageSize=50')
    const seen = new Set(statuses.json.data.items.map((item) => item.status))
    for (const status of ['draft', 'awaiting_approval', 'active', 'paused', 'disabled', 'cancelled']) expect(seen.has(status), `no ${status} automation left`)
  })

  await step('nothing was e-mailed, nothing went to the console', async () => {
    if (MAIL) expect(mails() === mailsAtStart, `e-mails were written (${mailsAtStart} → ${mails()})`)
    expect(admin.problems.length === 0, `console errors: ${admin.problems.join(' | ')}`)
  })

  await browser.close()
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})().catch((error) => {
  console.error(error)
  process.exit(3)
})
