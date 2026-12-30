// Times the visitor sections of the analytics (PROMPT 39) on SYNTHETIC visits, at several sizes. Nothing is served and nothing real is read: each size gets an
// in-memory database, or, with --dir, a throw-away file in that folder (made once and reused; closer to a server, which reads from disk).
//
//   node --disable-warning=ExperimentalWarning tools/audit/measure-growth.mjs [visits=5000,50000] [--runs=5] [--dir=<scratch folder>]
//
// The server answers one request at a time while SQLite works, so these times are also how long other requests wait behind an administrator's report.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from '../../server/src/config.ts'
import { Database } from '../../server/src/db/database.ts'
import { migrate } from '../../server/src/db/migrate.ts'
import { systemClock } from '../../server/src/lib/time.ts'
import { buildSectionFor } from '../../server/src/modules/analytics/service.ts'
import { seedVisits } from './seed-growth.mjs'

const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const sizes = (process.argv.slice(2).find((a) => !a.startsWith('--')) ?? '5000,50000').split(',').map(Number)
const runs = Number(option('runs') ?? 5)
const dir = option('dir')
const config = loadConfig({ APP_ENV: 'test', DATABASE_PATH: ':memory:', ANALYTICS_COLLECTION: 'true' })
const access = { requests: true, clients: true, system: true }
const median = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)]
const day = (msAgo) => new Date(Date.now() - msAgo).toISOString().slice(0, 10)

for (const visits of sizes) {
  const file = dir ? join(dir, `synthetic-growth-${visits}.sqlite`) : ':memory:'
  const fresh = !dir || !existsSync(file)
  const db = new Database(file)
  if (fresh) {
    migrate(db, systemClock)
    seedVisits(db, visits, 180)
  }
  const events = db.get('SELECT COUNT(*) AS n FROM analytics_events', []).n
  const app = { db, config, clock: systemClock }
  console.log(`\n${visits} synthetic visits, ${events} events over 180 days, ${dir ? 'file' : 'memory'} database (median of ${runs}, ms)`)
  for (const section of ['acquisition', 'engagement', 'conversion', 'insights']) {
    const row = []
    for (const [label, query] of [
      ['30 days', { period: 'last_30_days' }],
      ['90 days', { period: 'last_90_days' }],
      ['180 days', { period: 'custom', from: day(179 * 86_400_000), to: day(0) }],
      ['180 days, one language', { period: 'custom', from: day(179 * 86_400_000), to: day(0), language: 'en' }],
    ]) {
      const times = []
      for (let i = 0; i < runs; i += 1) {
        const started = performance.now()
        buildSectionFor(app, access, section, new URLSearchParams(query))
        times.push(performance.now() - started)
      }
      row.push(`${label}: ${median(times).toFixed(0)}`)
    }
    console.log(`  ${section.padEnd(12)} ${row.join('   ')}`)
  }
  db.close()
}
