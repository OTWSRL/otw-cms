import { Agent, createServer, request, type IncomingHttpHeaders, type Server } from 'node:http'
import { addressHeaderName, addressSaid, UNKNOWN_VISITOR } from '@otwdesign/core'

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

/** A connection from this very machine: a proxy the operator runs beside the site. */
const isLoopback = (address: string) =>
  address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'

/**
 * The headers a release is sent for a request: the visitor's own, with who is asking said by
 * this proxy. A release believes `X-Real-IP` (`RELEASE_ADDRESS_ENV`), so a visitor's own is
 * never passed on: anyone can write a header, and a fresh address in each request would be a
 * fresh visitor each time.
 *
 * `X-Real-IP` is written only where this proxy knows the visitor's address:
 * - a connection that isn't a proxy's is the visitor's own;
 * - a proxy's connection (from this machine: nginx or Caddy beside the site, a tunnel; or
 *   from anywhere once the operator has said a proxy of theirs is in front, `outerProxy`:
 *   `CMS_TRUST_PROXY` in the environment of `cms serve`) is believed in the one header the
 *   operator named (`named`: `CMS_ADDRESS_HEADER`), and in no other, since nothing can tell
 *   which of its headers a proxy wrote (`addressSaid()` in the core says why).
 *
 * Where it doesn't know (a proxy's connection with no header named, or without the named
 * header) it writes the address that stands for nobody (`UNKNOWN_VISITOR`). A release counts
 * such a request with every other one, and lets it into nothing that is allowed by address:
 * sending the proxy's own address on as the visitor's would open an API key that is good "only
 * from the server" to every visitor. It writes that address, and doesn't leave the header out,
 * because the release behind it may be older than this rule (the one on record at a restart,
 * one an administrator rolled back to): that one falls back to its connection where the
 * header is missing, which is this proxy, on this machine.
 */
export function forwardedHeaders(
  incoming: IncomingHttpHeaders,
  peer: string,
  outerProxy: boolean,
  named: string | null = null,
): Record<string, string | string[]> {
  const proxied = outerProxy || isLoopback(peer)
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
  const visitor = (proxied ? saidBy(incoming, named) : peer) ?? UNKNOWN_VISITOR
  headers['x-real-ip'] = visitor
  headers['x-forwarded-for'] = visitor
  headers['x-forwarded-proto'] ??= 'http'
  // An outer proxy's (nginx terminating TLS, say) says more than ours can.
  headers['x-forwarded-host'] ??= incoming.host ?? ''
  return headers
}

/** What an outer proxy says of the visitor in the header the operator named, if anything. */
function saidBy(incoming: IncomingHttpHeaders, named: string | null): string | undefined {
  const one = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value.join(', ') : value)?.trim() || undefined
  return addressSaid((name) => one(incoming[name]), named)
}

/**
 * What `cms serve` tells each release about who is asking: this proxy, in `X-Real-IP`. And not
 * "nothing is in front" (`CMS_DIRECT`), whatever the site's own environment says for the days
 * it runs without `cms serve`: this proxy is.
 */
export const RELEASE_ADDRESS_ENV = {
  CMS_TRUST_PROXY: '1',
  CMS_ADDRESS_HEADER: 'x-real-ip',
  CMS_DIRECT: '',
}

/** Why a request's visitor isn't known to this proxy, or `null` when it is. */
export type AddressProblem = 'unnamed' | 'missing' | 'untrusted'

/**
 * What stands between a request and its visitor's address, for the operator to put right:
 * - `unnamed`: it came from a proxy, and no header is named, so none is believed;
 * - `missing`: it came from a proxy without the header that is named;
 * - `untrusted`: it came from another machine carrying a proxy's headers, and nobody said a
 *   proxy is there. (Or a visitor wrote them: then nothing needs doing.)
 */
export function addressProblem(
  incoming: IncomingHttpHeaders,
  peer: string,
  outerProxy: boolean,
  named: string | null,
): AddressProblem | null {
  if (outerProxy || isLoopback(peer)) {
    if (named === null) {
      // Once the operator has said a proxy is in front, every request is a proxy's. A
      // connection from this machine may be a script's own: a proxy's shows by its headers.
      return outerProxy || carriesProxyWord(incoming, null) ? 'unnamed' : null
    }
    if (saidBy(incoming, named) !== undefined) return null
    // A request from this machine that carries nothing of a proxy's is a script's own, or a
    // health check: not a proxy that forgot its header.
    return outerProxy || carriesProxyWord(incoming, null) ? 'missing' : null
  }
  return carriesProxyWord(incoming, named) ? 'untrusted' : null
}

/** The headers proxies say who is asking in, beside whichever the operator named. */
const PROXY_WORDS = [
  'x-real-ip',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-port',
  'x-original-forwarded-for',
  'forwarded',
  'via',
  'cf-connecting-ip',
  'true-client-ip',
  'x-client-ip',
  'fastly-client-ip',
  'fly-client-ip',
]
const carriesProxyWord = (incoming: IncomingHttpHeaders, named: string | null) =>
  [...PROXY_WORDS, ...(named ? [named] : [])].some((name) => incoming[name] !== undefined)

/** How long before the same kind of problem is said again. */
const SAY_AGAIN_MS = 10 * 60_000

const NAME_IT =
  'Set CMS_ADDRESS_HEADER in the environment of cms serve to the one header that proxy sets on every request: x-forwarded-for where it writes X-Forwarded-For (most proxies and load balancers), x-real-ip where it writes X-Real-IP, or your platform’s own.'

/** What the operator is told, once for each kind of problem. */
export function addressProblemNotice(
  problem: AddressProblem,
  peer: string,
  named: string | null,
): string {
  switch (problem) {
    case 'unnamed':
      return `cms: requests come through a proxy in front of cms serve, and CMS_ADDRESS_HEADER names no header, so none of its headers is believed: its visitors are counted as one and share each rate limit, and an API key that is only good from some addresses is refused. ${NAME_IT}`
    case 'missing':
      return `cms: a request from a proxy in front of cms serve (${peer}) came without the header CMS_ADDRESS_HEADER names (${named}). Such requests are counted as one, and an API key that is only good from some addresses is refused for them. If your proxy doesn’t set that header on every request, name the one it does. ${NAME_IT}`
    case 'untrusted':
      return `cms: a request from ${peer} carried a proxy’s headers, which are not believed from there. If that address is a proxy of yours, set CMS_TRUST_PROXY=1 in the environment of cms serve and name the header it writes with CMS_ADDRESS_HEADER; otherwise nothing needs doing.`
  }
}

/** How `cms serve` itself reads who is in front of it, from its environment. */
export function proxyOptionsFromEnv(env: Record<string, string | undefined>): {
  outerProxy: boolean
  addressHeader: string | null
  notices: string[]
} {
  const trust = env.CMS_TRUST_PROXY?.trim() ?? ''
  const outerProxy = ['1', 'true'].includes(trust)
  const addressHeader = addressHeaderName(env.CMS_ADDRESS_HEADER)
  const notices: string[] = []
  if (trust !== '' && !outerProxy && !['0', 'false'].includes(trust)) {
    notices.push(
      `cms: CMS_TRUST_PROXY holds “${trust.slice(0, 20)}”, which is not read as yes: a proxy on another machine is not believed. Write CMS_TRUST_PROXY=1.`,
    )
  }
  if (env.CMS_ADDRESS_HEADER && !addressHeader) {
    notices.push(
      `cms: CMS_ADDRESS_HEADER isn’t a header’s name, and is ignored: it holds “${env.CMS_ADDRESS_HEADER.slice(0, 80)}”. A name is letters, digits and hyphens, such as x-forwarded-for.`,
    )
  }
  if (outerProxy && !addressHeader) notices.push(addressProblemNotice('unnamed', '', null))
  return { outerProxy, addressHeader, notices }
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
   * (`CMS_ADDRESS_HEADER`). Without it none is believed: see `forwardedHeaders()`.
   */
  addressHeader?: string | null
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
    const problem = addressProblem(incoming.headers, peer, outerProxy, named)
    if (problem && now() - (said.get(problem) ?? -Infinity) >= SAY_AGAIN_MS) {
      said.set(problem, now())
      options.warn?.(addressProblemNotice(problem, peer, named))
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
        headers: forwardedHeaders(incoming.headers, peer, outerProxy, named),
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
