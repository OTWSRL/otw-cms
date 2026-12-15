import { Agent, createServer, request, type IncomingHttpHeaders, type Server } from 'node:http'
import {
  addressHeaderName,
  addressSaid,
  cleanAddress,
  addressTally,
  isNear,
  noticesByAddress,
  PROXY_HEADERS,
  proxyTrust,
  readTrustSetting,
  trustSaidBack,
  type ProxyTrust,
  UNKNOWN_VISITOR,
} from '@otwdesign/core'

const MAINTENANCE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="5"><title>Updating</title></head>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#1d2327">
<h1 style="font-weight:400">This site is being updated.</h1><p>It will be back in a moment.</p>
</body></html>`

/** Hop-by-hop headers belong to one connection and must not be forwarded (RFC 9110 §7.6.1). */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

/** What a request says about where it comes from: believed from a proxy, never from a visitor. */
const ADDRESS_HEADERS = new Set([
  'x-real-ip',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
])

/** A connection from this very machine: a proxy the operator runs beside the site, or a script. */
const isLoopback = (address: string) =>
  address === '::1' || /^(::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/i.test(address)

/** What an operator may want to put right about a request's address, or `null`. */
export type AddressProblem = 'unnamed' | 'missing' | 'untrusted' | 'undeclared'

/** The headers proxies say who is asking in, beside whichever the operator named. */
const PROXY_WORDS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-port',
  ...PROXY_HEADERS,
]
/** Those a request carries, by name. Here they are as they arrived: nothing has filled any in. */
const proxyWords = (incoming: IncomingHttpHeaders, named: string | null) =>
  [...new Set([...PROXY_WORDS, ...(named ? [named] : [])])].filter(
    (name) => incoming[name] !== undefined,
  )

/** What an outer proxy says of the visitor in the header the operator named, if anything. */
function saidBy(incoming: IncomingHttpHeaders, named: string | null): string | undefined {
  const one = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value.join(', ') : value)?.trim() || undefined
  // As the request arrived: an X-Forwarded-For that is there was sent, by a proxy or a visitor.
  return addressSaid(
    (name) => one(incoming[name]),
    named,
    incoming['x-forwarded-for'] !== undefined,
  )
}

/**
 * Who is asking, as far as this proxy can know, and what an operator may want to put right.
 *
 * - Told a proxy of theirs is in front (`outerProxy`: `CMS_TRUST_PROXY`), every connection
 *   that proxy uses (`trusts`: this machine and private networks, or the ranges listed)
 *   is that proxy's, believed in the one header the operator named and in no other, since
 *   nothing can tell which of its headers a proxy wrote (`addressSaid()` in the core says why).
 * - A connection from this machine is believed the same way where a header is named: a proxy
 *   beside the site. Carrying nothing of a proxy's, it is a script's own or a health check.
 * - Any other connection is its caller's own, from the internet or from a private network.
 *   One from a private network may be a proxy's that nobody named; then every visitor behind
 *   it is counted as that proxy, which is the safe side for a limit.
 *
 * Nothing here decides what an address is let into. A release lets no address of this
 * machine or a private network into anything, whoever wrote it and whatever the settings.
 *
 * `visitor` is `undefined` where nobody is known.
 */
function reading(
  incoming: IncomingHttpHeaders,
  peer: string,
  outerProxy: boolean,
  named: string | null,
  trusts: ProxyTrust = proxyTrust(),
): { visitor: string | undefined; problem: AddressProblem | null } {
  if (fromProxy(peer, outerProxy, trusts)) {
    const visitor = named === null ? undefined : saidBy(incoming, named)
    if (visitor !== undefined) return { visitor, problem: null }
    // From this machine with nothing of a proxy's: the caller is this machine.
    if (!outerProxy && proxyWords(incoming, null).length === 0) {
      return { visitor: peer, problem: null }
    }
    return { visitor: undefined, problem: named === null ? 'unnamed' : 'missing' }
  }
  const carries = proxyWords(incoming, named).length > 0
  return { visitor: peer, problem: carries ? (isNear(peer) ? 'undeclared' : 'untrusted') : null }
}

/**
 * Whether a connection is a proxy's that cms serve takes the word of: one beside it on this
 * machine, or, told a proxy of the operator's is in front, one that proxy uses (`trusts`). A
 * connection from anywhere else is its caller's own, whatever it carries.
 */
function fromProxy(peer: string, outerProxy: boolean, trusts: ProxyTrust): boolean {
  return isLoopback(peer) || (outerProxy && trusts(peer))
}

/**
 * The headers a release is sent for a request: the visitor's own, with who is asking said by
 * this proxy (`reading()`). A release believes `X-Real-IP` (`releaseAddressEnv()`), so a
 * visitor's own is never passed on: anyone can write a header, and a fresh address in each
 * request would be a fresh visitor each time.
 *
 * Where it doesn't know the visitor it writes the address that stands for nobody
 * (`UNKNOWN_VISITOR`), and never leaves the header out or empty: a release from before
 * 1.26.0 falls back to its connection where the header says nothing, which is this proxy,
 * on this machine.
 *
 * `older` is such a release (the one on record at a restart, one an administrator rolled
 * back to). It has none of today's rules: it takes an address of this machine or a private
 * network from this header for a caller that is really there, and lets it into a key's list.
 * So it is named a visitor only where the connection itself is a visitor's, from the
 * internet: behind a proxy of the operator's, and from every other address, nobody is named.
 */
export function forwardedHeaders(
  incoming: IncomingHttpHeaders,
  peer: string,
  outerProxy: boolean,
  named: string | null = null,
  older = false,
  trusts: ProxyTrust = proxyTrust(),
): Record<string, string | string[]> {
  // Whose word for the site's own address (X-Forwarded-Host and -Proto) is passed on: a proxy's.
  const proxied = fromProxy(peer, outerProxy, trusts)
  const headers: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined || HOP_BY_HOP.has(name)) continue
    if (
      ADDRESS_HEADERS.has(name) &&
      (!proxied || name === 'x-real-ip' || name === 'x-forwarded-for' || name === 'forwarded')
    ) {
      continue
    }
    headers[name] = value
  }
  const read = older
    ? proxied || isNear(peer)
      ? undefined
      : peer
    : reading(incoming, peer, outerProxy, named, trusts).visitor
  const visitor = read ?? UNKNOWN_VISITOR
  headers['x-real-ip'] = visitor
  headers['x-forwarded-for'] = visitor
  headers['x-forwarded-proto'] ??= 'http'
  // An outer proxy's (nginx terminating TLS, say) says more than ours can.
  headers['x-forwarded-host'] ??= incoming.host ?? ''
  return headers
}

/**
 * What `cms serve` tells each release about who is asking: this proxy, in `X-Real-IP`.
 * Nothing more: whatever the site's own environment says for the days it runs without
 * `cms serve` is not handed on, and no setting of either makes an address good for more.
 */
export function releaseAddressEnv(): Record<string, string> {
  return { CMS_TRUST_PROXY: '1', CMS_ADDRESS_HEADER: 'x-real-ip' }
}

/**
 * What an operator may want to put right about a request's address:
 * - `unnamed`: it came from a proxy, and no header is named, so none is believed;
 * - `missing`: it came from a proxy without the header that is named;
 * - `untrusted`: it came from another machine on the internet carrying a proxy's headers, and
 *   nobody said a proxy is there. (Or a visitor wrote them: then nothing needs doing.)
 * - `undeclared`: it came from a private network carrying a proxy's headers, and nobody said
 *   a proxy is there: its visitors are counted as one.
 */
export function addressProblem(
  incoming: IncomingHttpHeaders,
  peer: string,
  outerProxy: boolean,
  named: string | null,
  trusts: ProxyTrust = proxyTrust(),
): AddressProblem | null {
  return reading(incoming, peer, outerProxy, named, trusts).problem
}

/** How long before the same kind of problem is said again, for the same address. */
const SAY_AGAIN_MS = 10 * 60_000

const NAME_IT =
  'Set CMS_ADDRESS_HEADER in the environment of cms serve to the one header that proxy sets on every request: x-forwarded-for where it writes X-Forwarded-For (most proxies and load balancers), x-real-ip where it writes X-Real-IP, or your platform’s own.'

/** What the operator is told, once for each kind of problem. `carried` names a proxy's headers. */
export function addressProblemNotice(
  problem: AddressProblem,
  peer: string,
  named: string | null,
  carried: readonly string[] = [],
): string {
  switch (problem) {
    case 'unnamed':
      return `cms: requests come through a proxy in front of cms serve, and CMS_ADDRESS_HEADER names no header, so none of its headers is believed: its visitors are counted as one and share each rate limit, and an API key that is only good from some addresses is refused. ${NAME_IT}`
    case 'missing':
      return `cms: a request from a proxy in front of cms serve (${peer}) came without the header CMS_ADDRESS_HEADER names (${named}). Such requests are counted as one, and an API key that is only good from some addresses is refused for them. If your proxy doesn’t set that header on every request, name the one it does. ${NAME_IT}`
    case 'untrusted':
      return `cms: a request from ${peer} carried a proxy’s headers, which are not believed from there: cms serve takes a proxy’s word from this machine, and, with CMS_TRUST_PROXY=1, from private networks, or from the ranges CMS_TRUST_PROXY lists. If that address is a proxy of yours that connects from the internet, such as a CDN, list its ranges in CMS_TRUST_PROXY in the environment of cms serve and name the header it writes with CMS_ADDRESS_HEADER; otherwise nothing needs doing.`
    case 'undeclared':
      return `cms: a request from ${peer}, a private network, carried a proxy’s headers (${carried.join(', ')}), and cms serve was not told of a proxy. If that is a proxy or load balancer of yours (in another container, on another machine), every visitor behind it is counted as that one address and they share each rate limit: set CMS_TRUST_PROXY=1 in the environment of cms serve and name the header it writes with CMS_ADDRESS_HEADER. If callers on that network reach cms serve directly, nothing needs doing.`
  }
}

/** A window's line for one kind of problem: how many requests, and who sent the most. */
export function addressProblemSummary(
  problem: Exclude<AddressProblem, 'unnamed'>,
  { since, requests, most }: { since: number; requests: number; most: [string, number][] },
  named: string | null,
): string {
  const when = `In the ten minutes from ${new Date(since).toISOString().slice(11, 16)} UTC`
  const busiest = most.map(([address, sent]) => `${address} (${sent})`).join(', ')
  switch (problem) {
    case 'missing':
      return `cms: ${when}, ${requests} requests from a proxy in front of cms serve came without the header CMS_ADDRESS_HEADER names (${named}), the most from ${busiest}. Such requests are counted as one. ${NAME_IT}`
    case 'untrusted':
      return `cms: ${when}, ${requests} requests carried a proxy’s headers from addresses cms serve takes no proxy’s word from, the most from ${busiest}. If one of them is a proxy of yours that connects from the internet, such as a CDN, list its ranges in CMS_TRUST_PROXY in the environment of cms serve; otherwise nothing needs doing.`
    case 'undeclared':
      return `cms: ${when}, ${requests} requests from private networks carried a proxy’s headers, and cms serve was not told of a proxy, the most from ${busiest}. If one of them is a proxy or load balancer of yours, set CMS_TRUST_PROXY=1 in the environment of cms serve and name the header it writes with CMS_ADDRESS_HEADER; if callers on that network reach cms serve directly, nothing needs doing.`
  }
}

/** How `cms serve` itself reads who is in front of it, from its environment. */
export function proxyOptionsFromEnv(env: Record<string, string | undefined>): {
  outerProxy: boolean
  trusts: ProxyTrust
  addressHeader: string | null
  notices: string[]
} {
  const trust = env.CMS_TRUST_PROXY?.trim() ?? ''
  const { trusted: outerProxy, ranges, unread, tooWide } = readTrustSetting(trust)
  const addressHeader = addressHeaderName(env.CMS_ADDRESS_HEADER)
  const notices: string[] = []
  if (tooWide.length > 0) {
    notices.push(
      `cms: CMS_TRUST_PROXY lists ranges so wide they take in much of the internet, and they are not read: ${tooWide.join(', ').slice(0, 120)}. List the addresses and ranges your proxy connects from, as its provider publishes them.`,
    )
  }
  if (unread.length > 0) {
    notices.push(
      outerProxy
        ? `cms: CMS_TRUST_PROXY lists what isn’t an address or a range, and is not read for it: ${unread.join(', ').slice(0, 120)}.`
        : `cms: CMS_TRUST_PROXY holds “${trust.slice(0, 20)}”, which is not read as yes or as addresses: a proxy on another machine is not believed. Write CMS_TRUST_PROXY=1, or the addresses and ranges it connects from.`,
    )
  }
  if (outerProxy && addressHeader) {
    // The operator's word, and what it lets in, said back at every start.
    notices.push(`cms: CMS_TRUST_PROXY: ${trustSaidBack('cms serve', addressHeader, ranges)}`)
  } else if (addressHeader) {
    // A header named alone is believed from a proxy beside cms serve: said back too.
    notices.push(
      `cms: CMS_ADDRESS_HEADER: cms serve takes ${addressHeader} from connections from this machine only, a proxy beside it; with no CMS_TRUST_PROXY, no other connection’s is taken.`,
    )
  }
  if (env.CMS_ADDRESS_HEADER && !addressHeader) {
    notices.push(
      `cms: CMS_ADDRESS_HEADER isn’t a header’s name, and is ignored: it holds “${env.CMS_ADDRESS_HEADER.slice(0, 80)}”. A name is letters, digits and hyphens, such as x-forwarded-for.`,
    )
  }
  if (outerProxy && !addressHeader) notices.push(addressProblemNotice('unnamed', '', null))
  return {
    outerProxy,
    trusts: proxyTrust(ranges),
    addressHeader,
    notices,
  }
}

/** What `createProxy()` is told about where it stands. */
export interface ProxyOptions {
  /**
   * A proxy of the operator's own is in front, on another machine: its word for who is asking
   * is passed on. Without it, only a connection from this machine is taken for a proxy's.
   */
  outerProxy?: boolean
  /**
   * The one header the operator's proxy writes the visitor's address in, lower case
   * (`CMS_ADDRESS_HEADER`). Without it none is believed: see `reading()`.
   */
  addressHeader?: string | null
  /**
   * Whether the release that answers now is from before 1.26.0, asked for each request: see
   * `forwardedHeaders()`.
   */
  older?: () => boolean
  /** Which connections that proxy uses (`CMS_TRUST_PROXY`): see `fromProxy()`. */
  trusts?: ProxyTrust
  /** Told of each kind of `AddressProblem` a request shows, ten minutes apart at most. */
  warn?: (message: string) => void
  /** The time, for tests. */
  now?: () => number
}

/**
 * The public port. Requests go to the live release's port; between releases (an update on the
 * embedded database, which one process holds at a time) visitors get a short 503 to retry.
 */
export function createProxy(target: () => number | null, options: ProxyOptions = {}): Server {
  const agent = new Agent({ keepAlive: true })
  const outerProxy = options.outerProxy === true
  const trusts = options.trusts ?? proxyTrust()
  const named = options.addressHeader ?? null
  const now = options.now ?? Date.now
  // Each kind of problem once in ten minutes for each address it comes from, a few
  // addresses at a time (`noticesByAddress()`). `unnamed` is no address's: it was said at
  // start where the operator named a proxy and no header.
  const notices = noticesByAddress(SAY_AGAIN_MS, { now })
  if (outerProxy && named === null) notices.mark('unnamed')
  // A problem of a request's address is named by how many requests each address sent: a
  // proxy of the operator's, which sends most of them, is named however many strangers came
  // first (round seven's l3, finding 4).
  const tally = addressTally(SAY_AGAIN_MS, { now })
  return createServer((incoming, outgoing) => {
    // Without the interface a link-local caller came by (`fe80::1%en0`), and nothing else.
    const peer = cleanAddress(incoming.socket.remoteAddress?.replace(/%.*$/, ''))
    if (peer === null) {
      // A connection that was reset before its request was read has no address left, and
      // nobody to answer: passed on, it would be a request from no one.
      incoming.socket.destroy()
      return
    }
    // Only the operator can put these right, so each kind is said for each address it comes
    // from (a second proxy is not hidden behind the first), and said again while it lasts: a
    // proxy that stops writing its header a month on is reported like the first.
    const problem = addressProblem(incoming.headers, peer, outerProxy, named, trusts)
    if (problem === 'unnamed') {
      if (notices.say(problem)) options.warn?.(addressProblemNotice(problem, peer, named))
    } else if (problem) {
      const said = tally.see(problem, peer)
      if (said) {
        options.warn?.(
          'first' in said
            ? addressProblemNotice(problem, said.first, named, proxyWords(incoming.headers, named))
            : addressProblemSummary(problem, said.summary, named),
        )
      }
    }
    const port = target()
    if (port === null) {
      outgoing
        .writeHead(503, {
          'content-type': 'text/html; charset=utf-8',
          'retry-after': '10',
          'cache-control': 'no-store',
          // The proxy's own page, like the site's: nobody else's frame shows it.
          'x-frame-options': 'DENY',
        })
        .end(MAINTENANCE)
      return
    }
    const upstream = request(
      {
        host: '127.0.0.1',
        port,
        method: incoming.method,
        path: incoming.url,
        headers: forwardedHeaders(
          incoming.headers,
          peer,
          outerProxy,
          named,
          options.older?.(),
          trusts,
        ),
        agent,
      },
      (response) => {
        const headers = Object.fromEntries(
          Object.entries(response.headers).filter(([name]) => !HOP_BY_HOP.has(name)),
        )
        outgoing.writeHead(response.statusCode ?? 502, headers)
        response.pipe(outgoing)
      },
    )
    upstream.on('error', () => {
      if (!outgoing.headersSent) {
        outgoing
          .writeHead(502, { 'content-type': 'text/plain', 'x-frame-options': 'DENY' })
          .end('Bad gateway')
      } else {
        outgoing.destroy()
      }
    })
    incoming.pipe(upstream)
  })
}
