import { isPrivateNetwork, parseRange, rangeList } from './public-address'

/*
 * Which connections a trusted proxy's word is taken from. `CMS_TRUST_PROXY=1` says a proxy
 * of the operator's stands in front; that proxy connects from this machine or a private
 * network (nginx beside the site, a load balancer on the LAN, a host's own bridge, Vercel's
 * own front, which reaches a function from loopback): `isPrivateNetwork()`. A connection from
 * anywhere else is its caller's own, whatever headers it carries: someone who reaches the
 * site's port without going through the proxy writes them. A proxy that connects from
 * addresses of the internet (a CDN) is named by its ranges (`CMS_TRUST_PROXY=<ranges>`), and
 * then only those, and this machine, are its.
 *
 * A connection nobody noted (a runtime that doesn't say when a request starts, a reset
 * connection Node still hands over, the first request of a serverless instance) can't be
 * shown to be the proxy's, and is nobody's: its visitor is unknown.
 */

/** Whether a request's connection is the trusted proxy's: see the top of this file. */
export type ProxyTrust = (connection: string | null) => boolean

const isLoopback = (address: string) =>
  address === '::1' || /^(::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/i.test(address)

/** The test for `ranges` (`CMS_TRUST_PROXY`'s list), or for this machine and private networks. */
export function proxyTrust(ranges?: readonly string[]): ProxyTrust {
  const listed = ranges && ranges.length > 0 ? rangeList(ranges) : null
  const test = listed
    ? (own: string) => isLoopback(own) || listed(own)
    : (own: string) => isPrivateNetwork(own)
  // Asked of every request behind a proxy, whose connection is the same each time: the
  // answers for the last few hundred addresses are kept. Bounded, so many callers can't make
  // it grow.
  const answers = new Map<string, boolean>()
  return (own) => {
    if (own === null) return false
    const known = answers.get(own)
    if (known !== undefined) return known
    const trusted = test(own)
    if (answers.size >= 512) answers.clear()
    answers.set(own, trusted)
    return trusted
  }
}

/** `CMS_TRUST_PROXY` as it was written: whether a proxy is trusted, and what was not read. */
export interface TrustSetting {
  trusted: boolean
  /** The addresses and ranges written instead of `1`, where there are any. */
  ranges?: string[]
  /** Entries that are no address or range, or the whole value where none is read. */
  unread: string[]
  /** Ranges so wide they would take in much of the internet: not read. */
  tooWide: string[]
}

const YES = ['1', 'true']
const NO = ['', '0', 'false']

/**
 * A range no CDN's list holds: an IPv4 one wider than /8, an IPv6 one wider than /16
 * (`0.0.0.0/0` would make every connection the proxy's, and every visitor whoever they say).
 */
function tooWide(entry: string): boolean {
  const range = parseRange(entry)!
  if (range.family === 'ipv4') return range.prefix < 8
  const mapped = /^::ffff:/i.test(range.address) && range.prefix >= 96
  return mapped ? range.prefix - 96 < 8 : range.prefix < 16
}

/**
 * `CMS_TRUST_PROXY` read, by the site and by `cms serve` alike: `1` or `true` trusts a proxy
 * on this machine or a private network; a list of addresses and ranges
 * (`173.245.48.0/20, 2400:cb00::/32`) trusts those, and this machine; `0`, `false` and nothing
 * trust none. What isn't read is handed back to be said.
 */
export function readTrustSetting(value: string | undefined): TrustSetting {
  const typed = value?.trim() ?? ''
  if (NO.includes(typed)) return { trusted: false, unread: [], tooWide: [] }
  if (YES.includes(typed)) return { trusted: true, unread: [], tooWide: [] }
  const entries = typed.split(/[\s,]+/).filter(Boolean)
  const parsed = entries.filter((entry) => parseRange(entry) !== null)
  const wide = parsed.filter(tooWide)
  const ranges = parsed.filter((entry) => !tooWide(entry))
  const unread = entries.filter((entry) => parseRange(entry) === null)
  if (ranges.length === 0)
    return { trusted: false, unread: wide.length > 0 ? unread : [typed], tooWide: wide }
  return { trusted: true, ranges, unread, tooWide: wide }
}

/** What a trust setting lets in, said back at every start: whose word `header` is taken from. */
export function trustSaidBack(who: string, header: string, ranges?: readonly string[]): string {
  return `${who} takes ${header} from connections from this machine and ${ranges && ranges.length > 0 ? `from ${ranges.join(', ').slice(0, 160)}` : 'private networks (10.…, 172.16–31.…, 192.168.…, 100.64–127.…, fc00::/7, link-local)'}; a connection from anywhere else is its own caller, whatever it carries, and one whose address isn’t known is nobody.`
}
