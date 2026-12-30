// Fills a THROW-AWAY scratch database with clearly labelled SYNTHETIC visits (campaigns "synthetic-…", referring site synthetic.example) so the visitor sections of the
// analytics (PROMPT 39) have figures, tables, funnels and observations to be checked or timed. It never touches the application's own database.
//
//   node --disable-warning=ExperimentalWarning tools/audit/seed-growth.mjs <path-to-scratch.sqlite> [visits=600] [days=60]
//
// Deterministic for a given size; the times end at the moment it is run.
import { pathToFileURL } from 'node:url'
import { Database } from '../../server/src/db/database.ts'
import { STAGE_FLAGS, stageFlags } from '../../server/src/modules/analytics/visitorModel.ts'

const PAGES = ['/', '/work', '/work/spendly', '/work/bookinghub', '/services', '/services/website', '/services/packages/launch', '/lab', '/lab/liquid-matter', '/about', '/contact']

/** A small repeatable random generator (mulberry32). */
function random(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function seedVisits(db, visits = 600, days = 60, now = new Date()) {
  const next = random(visits * 7 + days)
  const pick = (list) => list[Math.floor(next() * list.length)]
  const hour = (ms) => new Date(Math.floor(ms / 3_600_000) * 3_600_000).toISOString()
  const hex = (index, length) => index.toString(16).padStart(length, '0')
  let events = 0
  const flags = new Map()
  // Rows are written oldest first, as a server writes them.
  const times = Array.from({ length: visits }, () => hour(now.getTime() - Math.floor(next() * days) * 86_400_000 - Math.floor(next() * 20) * 3_600_000)).sort()
  db.transaction(() => {
    for (let i = 0; i < visits; i += 1) {
      const id = hex(i + 1, 32)
      const at = times[i]
      const kind = next()
      const campaign = kind < 0.12 ? 'synthetic-quiet' : kind < 0.3 ? 'synthetic-spring' : null
      const source = campaign ? 'synthetic-newsletter' : kind < 0.55 ? 'synthetic.example' : 'direct'
      const medium = campaign ? 'email' : source === 'direct' ? 'none' : 'referral'
      const landing = campaign === 'synthetic-quiet' ? '/' : pick(PAGES)
      db.run(
        `INSERT INTO analytics_visits (id, started_hour, language, landing_page, returning_visit, source, medium, campaign, content, referrer_domain, first_source, first_medium, first_campaign, first_content, first_referrer_domain)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, at, pick(['hu', 'en', 'en', 'nl']), landing, next() < 0.25 ? 1 : 0, source, medium, campaign, campaign && next() < 0.5 ? 'synthetic-top' : null, source === 'synthetic.example' ? source : null, source, medium, campaign, null, null],
      )
      const set = new Set()
      flags.set(id, set)
      const add = (name, props, page, origin = 'browser') => {
        events += 1
        for (const flag of stageFlags(name, page, props)) set.add(flag)
        db.run('INSERT INTO analytics_events (visit_id, event_id, name, page, props, source, hour, language) SELECT id, ?, ?, ?, ?, ?, ?, language FROM analytics_visits WHERE id = ?', [hex(events, 24), name, page, JSON.stringify(props), origin, at, id])
      }
      add('page_viewed', {}, landing)
      if (campaign === 'synthetic-quiet') continue
      if (next() < 0.4) add('project_opened', { project: pick(['spendly', 'bookinghub', 'logistics-platform']) }, '/work/spendly')
      if (next() < 0.1) add('cta_clicked', { cta: 'project-contact' }, '/work/spendly')
      if (next() < 0.08) add('page_viewed', {}, '/work/spendly/demo')
      if (next() < 0.2) {
        const experiment = pick(['liquid-matter', 'particle-universe'])
        add('lab_experience_opened', { experiment }, `/lab/${experiment}`)
        if (next() < 0.5) add('lab_interaction', { experiment }, `/lab/${experiment}`)
      }
      if (next() < 0.45) {
        add('service_viewed', { service: pick(['website', 'webapp', 'ui']) }, '/services/website')
        if (next() < 0.5) add('comparison_viewed', {}, '/services')
        if (next() < 0.3) add('comparison_used', { plan: pick(['launch', 'grow', 'build']) }, '/services')
        if (next() < 0.1) add('addon_selected', { need: 'website', extra: 'pages' }, '/services/configure')
        if (next() < 0.05) {
          add('configurator_started', { flow: 'builder' }, '/configure')
          add('form_started', { form: 'quote' }, '/configure')
          if (next() < 0.4) add('quote_received', {}, '/configure', 'server')
        }
      }
      if (next() < 0.15) {
        add('booking_started', {}, '/consultation')
        if (next() < 0.4) add('booking_slot_selected', { type: 'discovery' }, '/consultation')
        if (next() < 0.1) add('booking_received', {}, '/consultation', 'server')
      }
      if (next() < 0.05) add('contact_link_clicked', { channel: pick(['email', 'github', 'linkedin']) }, '/contact')
      if (next() < 0.05) add('language_selected', { language: pick(['hu', 'en', 'nl']) }, landing)
    }
    db.run('UPDATE analytics_visits SET event_count = (SELECT COUNT(*) FROM analytics_events e WHERE e.visit_id = analytics_visits.id)')
    // What each visit did, by the server's own rule.
    for (const [id, set] of flags) {
      db.run(
        'UPDATE analytics_visits SET saw_content = ?, saw_offer = ?, quote_start = ?, quote_done = ?, booking_interest = ?, booking_start = ?, booking_done = ?, contact_done = ? WHERE id = ?',
        [...STAGE_FLAGS.map((flag) => (set.has(flag) ? 1 : 0)), id],
      )
    }
  })
  return { visits, events }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [path, visits = '600', days = '60'] = process.argv.slice(2)
  if (!path) {
    console.error('usage: seed-growth.mjs <path-to-scratch.sqlite> [visits] [days]')
    process.exit(2)
  }
  if (/production|prod|live/i.test(path)) {
    console.error('Refusing: that path looks like a real database. This tool is for throw-away scratch databases only.')
    process.exit(2)
  }
  const db = new Database(path)
  const made = seedVisits(db, Number(visits), Number(days))
  db.close()
  console.log(`seeded ${path} with ${made.visits} SYNTHETIC visits and ${made.events} events`)
}
