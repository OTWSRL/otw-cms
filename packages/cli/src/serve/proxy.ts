import { Agent, createServer, request, type IncomingHttpHeaders, type Server } from 'node:http'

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
 * `X-Forwarded-For` and `X-Real-IP`), so a visitor's own are never passed on: anyone can
 * write a header, and a fresh address in each request would be a fresh visitor each time.
 *
 * An outer proxy's are passed on: a connection from this machine (nginx or Caddy beside the
 * site, a tunnel), or from anywhere once the operator has said a proxy of theirs is in front
 * (`outerProxy`: `CMS_TRUST_PROXY` in the environment of `cms serve`). Of what it sends, the
 * address it saw is the last one in its `X-Forwarded-For`, and `X-Real-IP` is made the same:
 * most proxies pass an `X-Real-IP` on as the visitor wrote it.
 */
export function forwardedHeaders(
  incoming: IncomingHttpHeaders,
  peer: string,
  outerProxy: boolean,
): Record<string, string | string[]> {
  const proxied = outerProxy || isLoopback(peer)
  const headers: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined || HOP_BY_HOP.has(name)) continue
    if (ADDRESS_HEADERS.has(name) && (!proxied || name === 'x-real-ip' || name === 'forwarded')) {
      continue
    }
    headers[name] = value
  }
  const one = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value.join(', ') : value)?.trim() || undefined
  // What the outer proxy says of the visitor, or the connection itself.
  const chain = proxied
    ? (one(incoming['x-forwarded-for']) ?? one(incoming['x-real-ip']))
    : undefined
  headers['x-forwarded-for'] = chain ?? peer
  headers['x-real-ip'] = chain?.split(',').at(-1)?.trim() || peer
  headers['x-forwarded-proto'] ??= 'http'
  // An outer proxy's (nginx terminating TLS, say) says more than ours can.
  headers['x-forwarded-host'] ??= incoming.host ?? ''
  return headers
}

/** What `createProxy()` is told about where it stands. */
export interface ProxyOptions {
  /**
   * A proxy of the operator's own is in front, on another machine: its word for who is asking
   * is passed on. Without it, only a connection from this machine is taken for a proxy's.
   */
  outerProxy?: boolean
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
  let warned = false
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
        headers: forwardedHeaders(incoming.headers, peer, outerProxy),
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
