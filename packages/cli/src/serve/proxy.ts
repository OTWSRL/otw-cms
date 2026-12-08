import { Agent, createServer, request, type IncomingHttpHeaders, type Server } from 'node:http'
import { addressSaid } from '@otwdesign/core'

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
 * this proxy. A release believes those (limits on sign-in and on guesses count visitors by
 * `X-Real-IP`), so a visitor's own are never passed on: anyone can write a header, and a
 * fresh address in each request would be a fresh visitor each time.
 *
 * An outer proxy's word is taken: a connection from this machine (nginx or Caddy beside the
 * site, a tunnel), or from anywhere once the operator has said a proxy of theirs is in front
 * (`outerProxy`: `CMS_TRUST_PROXY` in the environment of `cms serve`). Which of its headers
 * is its own word is `named` (`CMS_ADDRESS_HEADER`) when the operator said; otherwise
 * `X-Forwarded-For` and `X-Real-IP` are believed where they agree or only one is sent, and
 * neither where they name different visitors (`addressSaid()` in the core says why). One
 * address goes on to the release, in both headers: what the outer proxy saw, or this
 * connection's own.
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
  const one = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value.join(', ') : value)?.trim() || undefined
  // What the outer proxy says of the visitor, or the connection itself. Where its headers
  // disagree it is the connection too: those requests are then counted together.
  const address = (proxied ? addressSaid((name) => one(incoming[name]), named) : undefined) ?? peer
  headers['x-forwarded-for'] = address
  headers['x-real-ip'] = address
  headers['x-forwarded-proto'] ??= 'http'
  // An outer proxy's (nginx terminating TLS, say) says more than ours can.
  headers['x-forwarded-host'] ??= incoming.host ?? ''
  return headers
}

/**
 * Whether an outer proxy's two address headers named different visitors, so that neither
 * was believed: worth saying once, since only the operator can say which is the proxy's.
 */
export function addressDisagreed(incoming: IncomingHttpHeaders, named: string | null): boolean {
  const one = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value.join(', ') : value)?.trim() || undefined
  return addressSaid((name) => one(incoming[name]), named) === null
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
   * (`CMS_ADDRESS_HEADER`). Without it, see `forwardedHeaders()`.
   */
  addressHeader?: string | null
  /** Told once, when a connection that isn't believed carried a proxy's headers. */
  warn?: (message: string) => void
}

/**
 * The public port. Requests go to the live release's port; between releases (an update on the
 * embedded database, which one process holds at a time) visitors get a short 503 to retry.
 */
export function createProxy(target: () => number | null, options: ProxyOptions = {}): Server {
  const agent = new Agent({ keepAlive: true })
  const outerProxy = options.outerProxy === true
  const named = options.addressHeader ?? null
  let warned = false
  let disagreed = false
  return createServer((incoming, outgoing) => {
    const peer = incoming.socket.remoteAddress ?? ''
    // A proxy on another machine that nobody told us of looks like one visitor sending
    // proxy headers. Said once, so its operator learns why every visitor counts as one.
    if (
      !warned &&
      !outerProxy &&
      !isLoopback(peer) &&
      incoming.headers['x-real-ip'] !== undefined
    ) {
      warned = true
      options.warn?.(
        `cms: a request from ${peer} carried X-Real-IP, which is not believed from there. If that address is a proxy of yours, set CMS_TRUST_PROXY=1 for cms serve; otherwise nothing needs doing.`,
      )
    }
    if (
      !disagreed &&
      (outerProxy || isLoopback(peer)) &&
      addressDisagreed(incoming.headers, named)
    ) {
      disagreed = true
      options.warn?.(
        'cms: the proxy in front sent an X-Forwarded-For and an X-Real-IP that name different visitors, so neither was believed and such requests are counted together. One of the two is the visitor’s own: name the header your proxy writes with CMS_ADDRESS_HEADER (x-real-ip or x-forwarded-for).',
      )
    }
    const port = target()
    if (port === null) {
      outgoing
        .writeHead(503, {
          'content-type': 'text/html; charset=utf-8',
          'retry-after': '10',
          'cache-control': 'no-store',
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
        outgoing.writeHead(502, { 'content-type': 'text/plain' }).end('Bad gateway')
      } else {
        outgoing.destroy()
      }
    })
    incoming.pipe(upstream)
  })
}
