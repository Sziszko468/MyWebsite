/**
 * How a visit arrived (PROMPT 39): the campaign words of the address (`utm_source`, `utm_medium`, `utm_campaign`, `utm_content`) and, for a visit that came from
 * another site, that site's host name. Nothing else of any address is read or kept: no other parameter, no path of the referring page, no full URL. A value that
 * looks like it could identify someone (an e-mail address, a long number or a long unbroken code) is dropped. Pure functions; the server checks the same rules
 * again (server/src/modules/analytics/visitorModel.ts, and a contract test holds the two together).
 */

export interface Touch {
  source: string
  medium: string
  campaign: string | null
  content: string | null
  referrer: string | null
}

const PARAM = /^[a-z0-9][a-z0-9._~-]{0,39}$/
/** Long unbroken runs look like identifiers, tokens or telephone numbers, not like campaign words. */
const LOOKS_LIKE_ID = /[0-9]{9,}|[a-z0-9]{24,}/
const DOMAIN = /^(?=.{4,100}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/

/** A campaign word, lower-cased and with spaces turned into hyphens, or `null` when it is not a safe short word. */
export function campaignWord(raw: string | null | undefined): string | null {
  if (!raw) return null
  const word = raw.trim().toLowerCase().replace(/\s+/g, '-')
  return PARAM.test(word) && !LOOKS_LIKE_ID.test(word) ? word : null
}

const bare = (host: string): string => host.toLowerCase().replace(/\.$/, '').replace(/^www\./, '')

/** The host name of the page the visitor came from, only when it is another website; never its path or query. */
export function externalReferrer(referrer: string, ownHost: string): string | null {
  if (!referrer) return null
  let url: URL
  try {
    url = new URL(referrer)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = bare(url.hostname)
  return host !== bare(ownHost) && DOMAIN.test(host) ? host : null
}

/** The arrival of a visit from its first address and the referring page. Without campaign words: a referral from the other site, else a direct visit. */
export function readTouch(search: string, referrer: string, ownHost: string): Touch {
  const params = new URLSearchParams(search)
  const word = (name: string) => campaignWord(params.get(name))
  const from = externalReferrer(referrer, ownHost)
  const source = word('utm_source')
  return {
    source: source ?? from ?? 'direct',
    medium: word('utm_medium') ?? (source === null && from !== null ? 'referral' : 'none'),
    campaign: word('utm_campaign'),
    content: word('utm_content'),
    referrer: from,
  }
}
