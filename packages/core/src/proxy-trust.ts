import { rangeEntry, rangeList, rangeTooWide } from './public-address'

/*
 * Which connections a trusted proxy's word is taken from. `CMS_TRUST_PROXY=1` says a proxy
 * of the operator's stands on this machine (nginx or Caddy beside the site, `cms serve`,
 * Vercel's own front, which reaches a function from loopback): only loopback is its. A proxy
 * anywhere else, in another container, on the LAN or on the internet (a CDN), is named by its
 * addresses and ranges (`CMS_TRUST_PROXY=<ranges>`), and then those and this machine are its.
 * A private network is not taken whole: a container engine hands its callers to the site
 * from its own gateway (Docker Engine's IPv6, Docker Desktop's every caller), and anyone who
 * reaches the published port would be the proxy.
 *
 * A connection nobody noted (a runtime that doesn't say when a request starts, a reset
 * connection Node still hands over, the first request of a serverless instance) can't be
 * shown to be the proxy's, and is nobody's: its visitor is unknown.
 */

/** Whether a request's connection is the trusted proxy's: see the top of this file. */
export type ProxyTrust = (connection: string | null) => boolean

/** Whether a connection's address is this machine's own: what `CMS_TRUST_PROXY=1` trusts. */
export const isLoopback = (address: string) =>
  address === '::1' || /^(::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/i.test(address)

/** The test for `ranges` (`CMS_TRUST_PROXY`'s list) and this machine, or for this machine alone. */
export function proxyTrust(ranges?: readonly string[]): ProxyTrust {
  const listed = ranges && ranges.length > 0 ? rangeList(ranges) : null
  const test = listed ? (own: string) => isLoopback(own) || listed(own) : isLoopback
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

export function readTrustSetting(value: string | undefined): TrustSetting {
  const typed = value?.trim() ?? ''
  if (NO.includes(typed)) return { trusted: false, unread: [], tooWide: [] }
  if (YES.includes(typed)) return { trusted: true, unread: [], tooWide: [] }
  const entries = typed.split(/[\s,]+/).filter(Boolean)
  const parsed = entries.filter((entry) => rangeEntry(entry) !== null)
  const wide = parsed.filter(rangeTooWide)
  const ranges = parsed.filter((entry) => !rangeTooWide(entry))
  const unread = entries.filter((entry) => rangeEntry(entry) === null)
  if (ranges.length === 0)
    return { trusted: false, unread: wide.length > 0 ? unread : [typed], tooWide: wide }
  return { trusted: true, ranges, unread, tooWide: wide }
}

/** What a trust setting lets in, said back at every start: whose word `header` is taken from. */
export function trustSaidBack(who: string, header: string, ranges?: readonly string[]): string {
  const listed =
    ranges && ranges.length > 0
      ? ` and from ${ranges.length === 1 ? 'one range' : `${ranges.length} ranges`} (${ranges.slice(0, 6).join(', ')}${ranges.length > 6 ? `, and ${ranges.length - 6} more` : ''})`
      : ' only'
  return `${who} takes ${header} from connections from this machine${listed}; a connection from anywhere else is its own caller for its address, whatever it writes, and one whose address isn’t known is nobody.`
}

/**
 * Entries of CMS_TRUST_PROXY for a start line: whole, the first six, and how many more. Cut at
 * a length, the line named part of an entry and left others unsaid (round ten's o2, 7).
 */
export function entriesSaid(entries: readonly string[]): string {
  const shown = entries
    .slice(0, 6)
    .map((entry) => (entry.length > 60 ? `${entry.slice(0, 60)}…` : entry))
  return `${shown.join(', ')}${entries.length > 6 ? `, and ${entries.length - 6} more` : ''}`
}

/** Said beside entries that weren't read, where one names an interface (`fe80::1%eth0`). */
export const INTERFACE_SAID =
  ' An address with an interface (%eth0) is never one a connection is noted from: write it without.'
