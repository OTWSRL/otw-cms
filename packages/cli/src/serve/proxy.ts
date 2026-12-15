import { Agent, createServer, request, type IncomingHttpHeaders, type Server } from 'node:http'
import {
  addressHeaderName,
  addressSaid,
  isNear,
  PROXY_HEADERS,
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

/** Why a request's visitor isn't known to this proxy, or `null` when it is. */
export type AddressProblem = 'unnamed' | 'missing' | 'untrusted' | 'undeclared' | 'contradicted'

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
 * Who is asking, as far as this proxy can know, and what stands in the way of knowing.
 *
 * The question is the one a site asks of its own connections, asked here of `cms serve`'s:
 * a connection from this machine or a private network may be a proxy's, with every visitor
 * behind it, and nothing but the operator's word says which. So:
 * - told a proxy of theirs is in front (`outerProxy`: `CMS_TRUST_PROXY`), every connection is
 *   that proxy's, believed in the one header the operator named and in no other, since
 *   nothing can tell which of its headers a proxy wrote (`addressSaid()` in the core says why);
 * - told nothing is in front (`direct`: `CMS_DIRECT`), a connection is its caller's own, from
 *   this machine and a private network too, unless it carries a proxy's headers from there:
 *   that contradicts the word, and such a request is nobody's (`contradicted`);
 * - told neither, a connection from the internet is the visitor's own. One from this machine
 *   is a proxy's beside the site where a header is named (believed in it), and nobody's
 *   otherwise. One from a private network is nobody's (`undeclared`): a load balancer or a
 *   proxy in another container connects from there, and so does an office.
 *
 * `visitor` is `undefined` where nobody is known. `problem` is what the operator can put
 * right, or `null`: where a request from this machine carries nothing of a proxy's, it is a
 * script's own or a health check, and there is nothing to say.
 */
function reading(
  incoming: IncomingHttpHeaders,
  peer: string,
  outerProxy: boolean,
  named: string | null,
  direct: boolean,
): { visitor: string | undefined; problem: AddressProblem | null } {
  const local = isLoopback(peer)
  if (outerProxy || (local && !direct)) {
    const words = outerProxy || proxyWords(incoming, null).length > 0
    if (named === null) return { visitor: undefined, problem: words ? 'unnamed' : null }
    const visitor = saidBy(incoming, named)
    return { visitor, problem: visitor === undefined && words ? 'missing' : null }
  }
  const carries = proxyWords(incoming, named).length > 0
  if (direct) {
    return (local || isNear(peer)) && carries
      ? { visitor: undefined, problem: 'contradicted' }
      : { visitor: peer, problem: null }
  }
  if (isNear(peer)) return { visitor: undefined, problem: 'undeclared' }
  return { visitor: peer, problem: carries ? 'untrusted' : null }
}

/**
 * The headers a release is sent for a request: the visitor's own, with who is asking said by
 * this proxy (`reading()`). A release believes `X-Real-IP` (`releaseAddressEnv()`), so a
 * visitor's own is never passed on: anyone can write a header, and a fresh address in each
 * request would be a fresh visitor each time.
 *
 * Where it doesn't know the visitor it writes the address that stands for nobody
 * (`UNKNOWN_VISITOR`). A release counts such a request with every other one, and lets it into
 * nothing that is allowed by address: sending the proxy's own address on as the visitor's
 * would open an API key that is good "only from the server" to every visitor. It writes that
 * address, and doesn't leave the header out, because the release behind it may be older than
 * this rule (the one on record at a restart, one an administrator rolled back to): that one
 * falls back to its connection where the header is missing, which is this proxy, on this machine.
 */
export function forwardedHeaders(
  incoming: IncomingHttpHeaders,
  peer: string,
  outerProxy: boolean,
  named: string | null = null,
  direct = false,
): Record<string, string | string[]> {
  // Whose word for the site's own address (X-Forwarded-Host and -Proto) is passed on: a proxy's.
  const proxied = outerProxy || (isLoopback(peer) && !direct)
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
  const visitor = reading(incoming, peer, outerProxy, named, direct).visitor ?? UNKNOWN_VISITOR
  headers['x-real-ip'] = visitor
  headers['x-forwarded-for'] = visitor
  headers['x-forwarded-proto'] ??= 'http'
  // An outer proxy's (nginx terminating TLS, say) says more than ours can.
  headers['x-forwarded-host'] ??= incoming.host ?? ''
  return headers
}

/**
 * What `cms serve` tells each release about who is asking: this proxy, in `X-Real-IP`. And
 * that nothing stands in front of this proxy (`CMS_DIRECT`) only where `cms serve` itself was
 * told so: then the address of this machine or a private network it writes for a caller is
 * that caller's own, which a release takes from no other proxy's header. Whatever the site's
 * own environment says for the days it runs without `cms serve` is not handed on.
 */
export function releaseAddressEnv(direct: boolean): Record<string, string> {
  return {
    CMS_TRUST_PROXY: '1',
    CMS_ADDRESS_HEADER: 'x-real-ip',
    CMS_DIRECT: direct ? '1' : '',
  }
}

/**
 * What stands between a request and its visitor's address, for the operator to put right:
 * - `unnamed`: it came from a proxy, and no header is named, so none is believed;
 * - `missing`: it came from a proxy without the header that is named;
 * - `untrusted`: it came from another machine on the internet carrying a proxy's headers, and
 *   nobody said a proxy is there. (Or a visitor wrote them: then nothing needs doing.)
 * - `undeclared`: it came from a private network, and nobody said what stands in front;
 * - `contradicted`: it came from this machine or a private network carrying a proxy's
 *   headers, and the operator said nothing stands in front.
 */
export function addressProblem(
  incoming: IncomingHttpHeaders,
  peer: string,
  outerProxy: boolean,
  named: string | null,
  direct = false,
): AddressProblem | null {
  return reading(incoming, peer, outerProxy, named, direct).problem
}

/** How long before the same kind of problem is said again. */
const SAY_AGAIN_MS = 10 * 60_000

const NAME_IT =
  'Set CMS_ADDRESS_HEADER in the environment of cms serve to the one header that proxy sets on every request: x-forwarded-for where it writes X-Forwarded-For (most proxies and load balancers), x-real-ip where it writes X-Real-IP, or your platform’s own.'

const UNTIL_THEN =
  'Until then such requests are counted as one, and no API key that is only good from some addresses lets them in.'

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
      return `cms: a request from ${peer} carried a proxy’s headers, which are not believed from there. If that address is a proxy of yours, set CMS_TRUST_PROXY=1 in the environment of cms serve and name the header it writes with CMS_ADDRESS_HEADER; otherwise nothing needs doing.`
    case 'undeclared':
      return `cms: a connection came from ${peer}, a private network, and cms serve was not told what stands in front of it. If that is a proxy or load balancer of yours (in another container, on another machine), set CMS_TRUST_PROXY=1 in the environment of cms serve and name the header it writes with CMS_ADDRESS_HEADER. If callers on that network reach cms serve directly, say so with CMS_DIRECT=1. ${UNTIL_THEN}`
    case 'contradicted':
      return `cms: CMS_DIRECT=1 says nothing stands in front of cms serve, and a request from ${peer}, this machine or a private network, carried a proxy’s headers (${carried.join(', ')}). If a proxy, a load balancer or a tunnel of yours is in front, take CMS_DIRECT out, set CMS_TRUST_PROXY=1 and name the header it writes with CMS_ADDRESS_HEADER. ${UNTIL_THEN}`
  }
}

const YES = ['1', 'true']
const NO = ['0', 'false']

/** How `cms serve` itself reads who is in front of it, from its environment. */
export function proxyOptionsFromEnv(env: Record<string, string | undefined>): {
  outerProxy: boolean
  direct: boolean
  addressHeader: string | null
  notices: string[]
} {
  const trust = env.CMS_TRUST_PROXY?.trim() ?? ''
  const outerProxy = YES.includes(trust)
  const typedDirect = env.CMS_DIRECT?.trim() ?? ''
  const saidDirect = YES.includes(typedDirect)
  const addressHeader = addressHeaderName(env.CMS_ADDRESS_HEADER)
  const notices: string[] = []
  if (trust !== '' && !outerProxy && !NO.includes(trust)) {
    notices.push(
      `cms: CMS_TRUST_PROXY holds “${trust.slice(0, 20)}”, which is not read as yes: a proxy on another machine is not believed. Write CMS_TRUST_PROXY=1.`,
    )
  }
  if (typedDirect !== '' && !saidDirect && !NO.includes(typedDirect)) {
    notices.push(
      `cms: CMS_DIRECT holds “${typedDirect.slice(0, 20)}”, which is not read as yes: cms serve was not told that nothing stands in front of it. Where that is so, write CMS_DIRECT=1.`,
    )
  }
  if (env.CMS_ADDRESS_HEADER && !addressHeader) {
    notices.push(
      `cms: CMS_ADDRESS_HEADER isn’t a header’s name, and is ignored: it holds “${env.CMS_ADDRESS_HEADER.slice(0, 80)}”. A name is letters, digits and hyphens, such as x-forwarded-for.`,
    )
  }
  if (outerProxy && !addressHeader) notices.push(addressProblemNotice('unnamed', '', null))
  if (saidDirect && outerProxy) {
    // Two answers to one question. The proxy is the one a wrong guess costs less with.
    notices.push(
      'cms: CMS_DIRECT says nothing stands in front of cms serve, and CMS_TRUST_PROXY says a proxy of yours does: the proxy is believed. Take CMS_DIRECT out.',
    )
  }
  const direct = saidDirect && !outerProxy
  if (direct) {
    // The operator's word against what requests may show: said back at every start.
    notices.push(
      'cms: CMS_DIRECT=1: cms serve takes it that nothing stands in front of it, so a connection from this machine or a private network is its caller’s own, for an API key’s list of addresses too. That holds only with no proxy, load balancer, tunnel or container’s published port passing requests on. Behind any of those, take CMS_DIRECT out; behind a proxy of yours, set CMS_TRUST_PROXY=1 and CMS_ADDRESS_HEADER.',
    )
  }
  return { outerProxy, direct, addressHeader, notices }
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
   * The operator's word that nothing stands in front (`CMS_DIRECT`): a connection from this
   * machine or a private network is then its caller's own. Never with `outerProxy`.
   */
  direct?: boolean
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
  // Beside `outerProxy` it is not read: `reading()` believes the proxy first.
  const direct = options.direct === true
  const named = options.addressHeader ?? null
  const now = options.now ?? Date.now
  // When each kind of problem was last said. `unnamed` was said at start where the operator
  // named a proxy and no header.
  const said = new Map<AddressProblem, number>(
    outerProxy && named === null ? [['unnamed', now()]] : [],
  )
  return createServer((incoming, outgoing) => {
    const peer = incoming.socket.remoteAddress ?? ''
    // Only the operator can put these right, so each kind is said, and said again while it
    // lasts: a proxy that stops writing its header a month on is reported like the first.
    const problem = addressProblem(incoming.headers, peer, outerProxy, named, direct)
    if (problem && now() - (said.get(problem) ?? -Infinity) >= SAY_AGAIN_MS) {
      said.set(problem, now())
      options.warn?.(
        addressProblemNotice(problem, peer, named, proxyWords(incoming.headers, named)),
      )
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
        headers: forwardedHeaders(incoming.headers, peer, outerProxy, named, direct),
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
