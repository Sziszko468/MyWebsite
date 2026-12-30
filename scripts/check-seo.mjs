// Checks the BUILT site (dist/) the way a crawler would read it: no framework, no browser, only the files.
// Run after `npm run build`:  npm run check:seo
// It reads what the build actually wrote, so it catches what the unit tests of src/seo/ cannot: a marker left
// in a file, a page that was not written, a sitemap that names a file that is not there, a header hash that no
// longer matches the inline script.
import { createHash } from 'node:crypto'
import { readFile, readdir, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'dist')
const failures = []
const fail = (where, what) => failures.push(`${where}: ${what}`)
const check = (condition, where, what) => {
  if (!condition) fail(where, what)
}

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(path)
    else yield path
  }
}

const decode = (value) => value.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const locsOf = (sitemap) => [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => decode(m[1]))
const attrsOf = (tag) => Object.fromEntries([...tag.matchAll(/([a-zA-Z:-]+)="([^"]*)"/g)].map((m) => [m[1], decode(m[2])]))
const tagsOf = (html, name) => [...html.matchAll(new RegExp(`<${name}\\s[^>]*>`, 'g'))].map((m) => attrsOf(m[0]))

const OG_LOCALE = { hu: 'hu_HU', en: 'en_GB', nl: 'nl_NL' }
// Pages whose TITLE is the same in two languages on purpose, with the reason (a description must always differ). Add one here, with its reason,
// rather than loosening the check.
const SAME_TITLE_ON_PURPOSE = new Map([
  ['/contact/', '"Contact" is the Dutch word as well as the English one'],
  ...['particle-universe', 'liquid-matter', 'type-in-motion', 'infinite-space', 'chromatic-distortion', 'generative-objects'].map((id) => [`/lab/${id}/`, 'the name of a Lab experience is a proper name, written in English in every language']),
])

const pages = new Map() // url path -> parsed head
for await (const file of walk(dist)) {
  const rel = relative(dist, file).split(sep).join('/')
  if (!rel.endsWith('index.html') && rel !== '404.html') continue
  const html = await readFile(file, 'utf8')
  const metas = tagsOf(html, 'meta')
  const links = tagsOf(html, 'link')
  const meta = (key) => metas.filter((m) => m.name === key || m.property === key).map((m) => m.content)
  const path = rel === '404.html' ? '/404.html' : `/${rel.replace(/index\.html$/, '')}`
  pages.set(path, {
    rel,
    html,
    lang: html.match(/<html lang="([^"]*)"/)?.[1],
    titles: [...html.matchAll(/<title[^>]*>([^<]*)<\/title>/g)].map((m) => decode(m[1])),
    description: meta('description'),
    robots: meta('robots'),
    canonical: links.filter((l) => l.rel === 'canonical').map((l) => l.href),
    alternates: links.filter((l) => l.rel === 'alternate' && l.hreflang),
    og: (key) => meta(key),
    jsonLd: [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]),
  })
}

check(pages.size > 0, 'dist', 'no page files found (run npm run build first)')

const sitemapFile = join(dist, 'sitemap.xml')
const hasSitemap = await stat(sitemapFile).then(() => true, () => false)
const indexablePages = [...pages].filter(([, p]) => p.robots[0]?.startsWith('index'))
const configured = hasSitemap

for (const [path, page] of pages) {
  const where = page.rel
  check(page.titles.length === 1 && page.titles[0].length > 3, where, `expected exactly one non-empty <title>, found ${page.titles.length}`)
  check(page.description.length === 1 && page.description[0].length >= 40, where, 'expected exactly one description of at least 40 characters')
  check(page.robots.length === 1, where, 'expected exactly one robots meta tag')
  check(!page.html.includes('<!--seo:'), where, 'an unreplaced seo marker is left in the file')
  check(page.og('og:title').length === 1 && page.og('og:description').length === 1, where, 'expected one og:title and one og:description')
  check(page.og('twitter:card').length === 1, where, 'expected one twitter:card')
  if (path !== '/404.html') {
    const first = path.split('/')[1]
    const expectedLang = ['hu', 'en', 'nl'].includes(first) ? first : 'en'
    check(page.lang === expectedLang, where, `<html lang="${page.lang}"> should be "${expectedLang}"`)
  }
  if (!configured) {
    check(page.robots[0] === 'noindex, nofollow', where, `site address not configured: robots should be "noindex, nofollow", is "${page.robots[0]}"`)
    check(page.canonical.length === 0 && page.alternates.length === 0 && page.jsonLd.length === 0, where, 'site address not configured: no canonical, hreflang or structured data should be written')
  }
}

if (configured) {
  const sitemap = await readFile(sitemapFile, 'utf8')
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => decode(m[1]))
  const origin = new URL(locs[0]).origin
  // PROMPT 25: the host the site declares must be the canonical one. `EXPECTED_SITE_ORIGIN` (for example https://szilardkiss.com, the host
  // the backend's CANONICAL_REDIRECT sends to) makes this a check against a decision, not only against the build's own first address.
  const expected = (process.env.EXPECTED_SITE_ORIGIN ?? '').trim().replace(/\/+$/, '')
  if (expected) check(origin === expected, 'sitemap.xml', `the site declares ${origin}, but the canonical host is ${expected} (set VITE_SITE_URL to it for the build)`)
  const robots = await readFile(join(dist, 'robots.txt'), 'utf8')
  check(robots.includes(`Sitemap: ${origin}/sitemap.xml`), 'robots.txt', `should name ${origin}/sitemap.xml`)
  check(/^User-agent: \*$/m.test(robots) && !/^Disallow: \/\s*$/m.test(robots), 'robots.txt', 'should allow crawling')

  const sitemapPaths = new Set(locs.map((loc) => new URL(loc).pathname))
  check(locs.length === new Set(locs).size, 'sitemap.xml', 'lists an address twice')
  check(locs.every((loc) => loc.startsWith(origin) && !/[?#]/.test(loc)), 'sitemap.xml', 'has an address that is on another origin, or has a query or fragment')
  for (const loc of sitemapPaths) {
    const page = pages.get(loc)
    check(Boolean(page), 'sitemap.xml', `${loc} has no file in dist`)
    if (page) check(page.robots[0]?.startsWith('index'), 'sitemap.xml', `${loc} is listed but says "${page.robots[0]}"`)
  }
  for (const [path, page] of indexablePages) {
    if (path === '/') continue
    check(sitemapPaths.has(path), page.rel, 'is indexable but not in the sitemap')
  }
  check(indexablePages.every(([path]) => path === '/' || sitemapPaths.has(path)), 'sitemap.xml', 'misses an indexable page')

  // The same page in every language: the languages it has, what each says about the others, and where x-default points. A page that says it
  // exists in a language that has no indexable page (or the other way round) sends a crawler to a page that is not there or hides one that is.
  const groups = new Map()
  for (const [path, page] of indexablePages) {
    if (path === '/') continue
    const key = path.replace(/^\/(hu|en|nl)\//, '/')
    groups.set(key, [...(groups.get(key) ?? []), { path, page }])
  }
  for (const [key, members] of groups) {
    const have = members.map((m) => m.page.lang).sort()
    for (const { page } of members) {
      const said = page.alternates.filter((a) => a.hreflang !== 'x-default').map((a) => a.hreflang).sort()
      check(JSON.stringify(said) === JSON.stringify(have), page.rel, `says it exists in [${said.join(', ')}] but the indexable pages of ${key} are in [${have.join(', ')}]`)
      const expected = members.find((m) => m.page.lang === 'en') ?? members.slice().sort((a, b) => ['hu', 'en', 'nl'].indexOf(a.page.lang) - ['hu', 'en', 'nl'].indexOf(b.page.lang))[0]
      const xDefault = page.alternates.find((a) => a.hreflang === 'x-default')
      check(xDefault && new URL(xDefault.href).pathname === expected.path, page.rel, `x-default should point to ${expected.path} (English when the page has it), points to ${xDefault ? new URL(xDefault.href).pathname : 'nothing'}`)
    }
    // A translation that kept another language's title or description is a page that was never translated (a brand-only title is the one exception).
    for (const field of ['titles', 'description']) {
      const seen = new Map()
      for (const { page } of members) {
        const value = page[field][0]
        if (seen.has(value) && !(field === 'titles' && SAME_TITLE_ON_PURPOSE.has(key))) fail(page.rel, `has the same ${field === 'titles' ? 'title' : 'description'} as the ${seen.get(value)} page of ${key}: it looks untranslated`)
        seen.set(value, page.lang)
      }
    }
  }

  // The sitemap says the same as the pages: every entry carries the alternates its page's head carries.
  for (const block of sitemap.match(/<url>[\s\S]*?<\/url>/g) ?? []) {
    const loc = decode(block.match(/<loc>([^<]+)<\/loc>/)?.[1] ?? '')
    const page = pages.get(new URL(loc).pathname)
    if (!page || !page.alternates.length) continue
    const fromSitemap = [...block.matchAll(/<xhtml:link\s[^>]*>/g)].map((m) => attrsOf(m[0])).map((a) => `${a.hreflang} ${a.href}`).sort()
    const fromHead = page.alternates.map((a) => `${a.hreflang} ${a.href}`).sort()
    check(JSON.stringify(fromSitemap) === JSON.stringify(fromHead), 'sitemap.xml', `the alternates of ${loc} differ from the ones in the page's head`)
  }

  const titlesByLang = new Map()
  const descriptionsByLang = new Map()
  for (const [path, page] of indexablePages) {
    const where = page.rel
    const self = `${origin}${path}`
    if (path === '/') {
      check(page.canonical[0] === `${origin}/en/`, where, 'the root page should canonicalise to /en/ (English is the fallback language, i18n/config.ts)')
      continue
    }
    check(page.canonical.length === 1 && page.canonical[0] === self, where, `canonical should be ${self}, is ${page.canonical.join(', ') || 'missing'}`)
    check(page.og('og:url')[0] === self, where, 'og:url should equal the canonical address')
    // The Open Graph locale follows the page's language (English is British, like its spelling), and every OTHER language of the page is an alternate.
    check(page.og('og:locale').length === 1 && page.og('og:locale')[0] === OG_LOCALE[page.lang], where, `og:locale should be ${OG_LOCALE[page.lang]}, is ${page.og('og:locale').join(', ') || 'missing'}`)
    const ogAlternates = page.og('og:locale:alternate').slice().sort()
    const otherLocales = page.alternates.filter((a) => a.hreflang !== 'x-default' && a.hreflang !== page.lang).map((a) => OG_LOCALE[a.hreflang]).sort()
    check(JSON.stringify(ogAlternates) === JSON.stringify(otherLocales), where, `og:locale:alternate [${ogAlternates.join(', ')}] should match the page's other languages [${otherLocales.join(', ')}]`)
    const codes = page.alternates.map((a) => a.hreflang)
    check(new Set(codes).size === codes.length, where, 'repeats a hreflang')
    check(codes.includes('x-default'), where, 'has no x-default alternate')
    check(page.alternates.some((a) => a.hreflang === page.lang && a.href === self), where, 'does not list itself among its alternates')
    for (const alternate of page.alternates) {
      const target = pages.get(new URL(alternate.href).pathname)
      check(Boolean(target), where, `alternate ${alternate.href} has no file`)
      if (target && alternate.hreflang !== 'x-default') {
        check(target.alternates.some((a) => a.href === self), where, `alternate ${alternate.href} does not link back`)
        check(target.lang === alternate.hreflang, where, `alternate ${alternate.href} is declared ${alternate.hreflang} but its page is ${target.lang}`)
      }
    }
    const t = titlesByLang.get(page.lang) ?? new Map()
    const d = descriptionsByLang.get(page.lang) ?? new Map()
    check(!t.has(page.titles[0]), where, `shares its title with ${t.get(page.titles[0])}`)
    check(!d.has(page.description[0]), where, `shares its description with ${d.get(page.description[0])}`)
    t.set(page.titles[0], page.rel)
    d.set(page.description[0], page.rel)
    titlesByLang.set(page.lang, t)
    descriptionsByLang.set(page.lang, d)

    check(page.jsonLd.length === 1, where, `expected one JSON-LD block, found ${page.jsonLd.length}`)
    for (const block of page.jsonLd) {
      let data
      try {
        data = JSON.parse(block)
      } catch (error) {
        fail(where, `JSON-LD is not valid JSON (${error.message})`)
        continue
      }
      const graph = data['@graph'] ?? []
      const ids = new Set(graph.map((n) => n['@id']))
      for (const ref of block.matchAll(/\{"@id":"([^"]+)"\}/g)) check(ids.has(ref[1]), where, `JSON-LD refers to missing node ${ref[1]}`)
      check(graph.some((n) => n.url === self), where, 'JSON-LD has no node for this page address')
    }
  }

  // The shared picture exists and is the size the tags promise.
  const image = join(dist, 'og', 'default.png')
  const png = await readFile(image).catch(() => null)
  check(png !== null, 'og/default.png', 'is missing')
  if (png) check(png.readUInt32BE(16) === 1200 && png.readUInt32BE(20) === 630, 'og/default.png', `should be 1200x630, is ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`)
}

// The headers file allows exactly the inline script and style blocks the shell has.
const shell = pages.get('/')?.html ?? ''
const headers = await readFile(join(dist, '_headers'), 'utf8').catch(() => '')
const redirects = await readFile(join(dist, '_redirects'), 'utf8').catch(() => '')

// The consultation booking (PROMPT 24, 24.1). The public page is written as indexable (the build cannot know whether the owner has opened booking: the
// backend answers it with `X-Robots-Tag: noindex` and leaves it out of its live sitemap while booking is closed, server/test/bookingSeo.test.ts). The
// customer's own page is never indexable, whatever the owner configures: a quiet noindex shell with no canonical address, no alternates, no structured
// data, not in the sitemap, and the headers that keep its secret out of caches and referrers.
const builtSitemap = configured ? await readFile(sitemapFile, 'utf8') : ''
const siteOrigin = configured ? new URL(locsOf(builtSitemap)[0]).origin : null
for (const lang of ['hu', 'en', 'nl']) {
  const publicPath = `/${lang}/consultation/`
  const privatePath = `/${lang}/consultation/booking/`
  const open = pages.get(publicPath)
  const secret = pages.get(privatePath)
  check(Boolean(open), 'consultation', `${publicPath} has no file in dist`)
  check(Boolean(secret), 'consultation', `${privatePath} has no file in dist`)
  if (open && configured) {
    check(open.robots[0]?.startsWith('index'), open.rel, `should be indexable by design (the backend withdraws it while booking is closed), says "${open.robots[0]}"`)
    check(open.canonical[0] === `${siteOrigin}${publicPath}`, open.rel, 'should name itself as the canonical address')
    check(open.alternates.length === 4, open.rel, `should carry the three language alternates and x-default, has ${open.alternates.length}`)
  }
  if (secret) {
    check(secret.robots[0] === 'noindex, nofollow', secret.rel, `a customer's private page must say "noindex, nofollow", says "${secret.robots[0]}"`)
    check(secret.canonical.length === 0 && secret.alternates.length === 0 && secret.jsonLd.length === 0, secret.rel, 'a customer\'s private page must carry no canonical address, language alternate or structured data')  }
  const block = headers.split('\n\n').find((part) => part.startsWith(`${privatePath}*`)) ?? ''
  check(block.includes('Cache-Control: no-store'), '_headers', `${privatePath}* must be sent with Cache-Control: no-store`)
  check(block.includes('Referrer-Policy: no-referrer'), '_headers', `${privatePath}* must be sent with Referrer-Policy: no-referrer`)
  check(block.includes('X-Robots-Tag: noindex, nofollow'), '_headers', `${privatePath}* must be sent with X-Robots-Tag: noindex, nofollow`)
  check(redirects.includes(`${privatePath}*  ${privatePath}  200`), '_redirects', `${privatePath}* must answer with the page's quiet shell`)
}
if (configured) {
  check(!/<loc>[^<]*\/consultation\/booking\/[^<]*<\/loc>/.test(builtSitemap), 'sitemap.xml', "must never list a customer's private booking page")
  for (const lang of ['hu', 'en', 'nl']) check(builtSitemap.includes(`<loc>${siteOrigin}/${lang}/consultation/</loc>`), 'sitemap.xml', `should list /${lang}/consultation/ as built (the backend's live sitemap leaves it out while booking is closed)`)
}
// The client portal (PROMPT 25): one quiet shell per language for `/<lang>/client-portal/` and everything below it. Never indexable, never in a sitemap, no
// canonical address, no alternates, no structured data, and the headers that keep it out of caches and referrers; every address below it is the same shell.
for (const lang of ['hu', 'en', 'nl']) {
  const path = `/${lang}/client-portal/`
  const portal = pages.get(path)
  check(Boolean(portal), 'client-portal', `${path} has no file in dist`)
  if (portal) {
    check(portal.robots[0] === 'noindex, nofollow', portal.rel, `the client portal must say "noindex, nofollow", says "${portal.robots[0]}"`)
    check(portal.canonical.length === 0 && portal.alternates.length === 0 && portal.jsonLd.length === 0, portal.rel, 'the client portal must carry no canonical address, language alternate or structured data')
  }
  const block = headers.split('\n\n').find((part) => part.startsWith(`${path}*`)) ?? ''
  check(block.includes('Cache-Control: no-store'), '_headers', `${path}* must be sent with Cache-Control: no-store`)
  check(block.includes('Referrer-Policy: no-referrer'), '_headers', `${path}* must be sent with Referrer-Policy: no-referrer`)
  check(block.includes('X-Robots-Tag: noindex, nofollow'), '_headers', `${path}* must be sent with X-Robots-Tag: noindex, nofollow`)
  check(redirects.includes(`${path}*  ${path}  200`), '_redirects', `${path}* must answer with the portal's quiet shell`)
}
if (configured) check(!/<loc>[^<]*client-portal[^<]*<\/loc>/.test(builtSitemap), 'sitemap.xml', 'must never list the client portal')
check(headers.includes('Content-Security-Policy'), '_headers', 'has no Content-Security-Policy')
for (const tag of ['script', 'style']) {
  const bodies = [...shell.matchAll(new RegExp(`<${tag}(?![^>]*\\bsrc=)(?![^>]*ld\\+json)[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]).filter((b) => b.trim())
  for (const body of bodies) {
    // The browser hashes the parsed text, in which every CRLF is already an LF (see scripts/prerender.mjs).
    const hash = createHash('sha256').update(body.replace(/\r\n?/g, '\n')).digest('base64')
    check(headers.includes(`'sha256-${hash}'`), '_headers', `does not allow the page's inline <${tag}> (sha256-${hash})`)
  }
}
check(!/unsafe-eval|script-src[^;]*unsafe-inline/.test(headers), '_headers', 'allows unsafe-eval or unsafe-inline scripts')

const total = pages.size
if (failures.length > 0) {
  console.error(`check:seo FAILED: ${failures.length} problem(s) in ${total} files`)
  for (const failure of failures.slice(0, 60)) console.error(`  - ${failure}`)
  if (failures.length > 60) console.error(`  ... and ${failures.length - 60} more`)
  process.exit(1)
}
console.log(
  `check:seo ok: ${total} files, ${indexablePages.length} indexable, ${total - indexablePages.length} noindex; ${configured ? 'sitemap, hreflang reciprocity, canonicals, structured data and headers verified' : 'site address NOT configured: everything is noindex (as intended)'}`,
)
