import { bearerKey, type KeyRefusal } from './api-keys'
import { bearerToken } from './connections'
import { isSiteOrigin, publicOrigin, type OriginPolicy } from './origins'
import { countedUnder, visitorCounter } from './rate-limit'
import type {
  ApiContext,
  ApiHandler,
  ApiKey,
  HttpMethod,
  Logger,
  RateLimit,
  User,
} from '@otwdesign/sdk'
import { ForbiddenError, HttpError } from '@otwdesign/sdk'
import type { Router } from './router'
import { sessionTokenFromHeader } from './session-cookie'
import { traced } from './tracing'

export const API_PREFIX = '/api/p'

export const HTTP_METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

export interface ApiEntry {
  pluginId: string
  method: HttpMethod
  handler: ApiHandler
  /** How often one visitor may call it; checked here, before the handler. */
  rateLimit?: RateLimit
  /** The scope an API key needs to call it; without one, the route takes no keys. */
  scope?: string
  /** Which other sites' pages may call it from a browser, and with which headers. */
  cors?: CorsRule
  /** Whether a connected site's token speaks for its customer here. */
  customer?: boolean
  /** Whether it takes a form posted from inside a frame; refused here otherwise. */
  embeddable?: boolean
}

/** What a browser sends in `Sec-Fetch-Dest` for a request made by a frame's own navigation. */
const FRAME_DESTINATIONS = new Set(['iframe', 'frame', 'embed', 'object', 'fencedframe'])
/**
 * And for a request that acts from a page of its own: a form posted (`document`), a script's
 * request (`empty`). Nothing else a browser says there comes with a form or a script's post.
 */
const OWN_DESTINATIONS = new Set(['document', 'empty'])

/**
 * What the browser says a request was sent from, in `Sec-Fetch-Dest`:
 * - `'frame'`: a frame's own, a form posted or a link followed inside an `<iframe>`;
 * - `'own'`: a page of its own, or a script's request;
 * - `'unsaid'`: nothing that can be gone by. No header, an empty one (what a proxy leaves
 *   that "clears" it), or a word that is neither: a frame's word of a browser to come is not
 *   taken for a page's.
 *
 * Browsers write the header themselves and no page's script can set it, so it is the one
 * thing a request says about being framed that the framing page can't hide. A header sent
 * twice arrives joined by a comma, and a proxy may put it in quotes: each word is read, and
 * one frame's word among them is a frame.
 *
 * What it can't say:
 * - A form whose own `target` leaves the frame (`target="_top"`, `_parent`, `_blank`) is a
 *   page of its own to the browser: `document`. Nothing a server is sent tells it apart.
 * - A script's request (`fetch()`, `XMLHttpRequest`, `sendBeacon`) is `empty`, framed or not.
 */
export function fetchDestination(request: Request): 'frame' | 'own' | 'unsaid' {
  const header = request.headers.get('sec-fetch-dest')
  if (header === null) return 'unsaid'
  // As every browser sends it: nothing more is looked at.
  if (header === 'document' || header === 'empty') return 'own'
  const words = header.split(',').map((word) =>
    word
      .trim()
      .replace(/^"(.*)"$/, '$1')
      .trim()
      .toLowerCase(),
  )
  if (words.some((word) => FRAME_DESTINATIONS.has(word))) return 'frame'
  return words.every((word) => OWN_DESTINATIONS.has(word)) ? 'own' : 'unsaid'
}

/** Whether the browser says a request is a frame's own: see `fetchDestination()`. */
export function sentFromFrame(request: Request): boolean {
  return fetchDestination(request) === 'frame'
}

export const FRAMED_MESSAGE =
  'This can’t be done from inside a frame. Open the page in its own tab and try again.'

/**
 * Whether browsers reach the site over https, by any source that says so: the request as it
 * reached the site (`reached`: its own address, or a trusted proxy's word for it), the Site
 * address in Settings (`site`), and the browser's own word for the page that sent the
 * request, where that page is the site's by its host.
 *
 * Any one of them is enough. A Site address left on `http://` after the site moved behind
 * TLS must not switch off what follows from https, and a browser that says its page is
 * `https://` the site's own host is reaching that host over https.
 */
export function reachedOverHttps(
  request: Request,
  origin: string,
  reached: string,
  site: string,
): boolean {
  if (request.url.startsWith('https://') || reached.startsWith('https://')) return true
  if (site.startsWith('https://')) return true
  return (
    origin.startsWith('https://') &&
    URL.canParse(origin) &&
    URL.canParse(site) &&
    new URL(origin).host === new URL(site).host
  )
}

export const UNMARKED_MESSAGE =
  'This site couldn’t tell whether that was sent from inside a frame, so it wasn’t done: the request came without the Sec-Fetch-Dest header that every current browser sends. Update your browser and try again. If this is your site, a proxy or CDN in front of it is removing or emptying Sec-Fetch headers: have it pass them on as they are.'

/** A route's CORS, checked and tidied when the route was registered. */
export interface CorsRule {
  origins: 'any' | 'listed'
  /** Lower case. */
  headers: readonly string[]
  expose: readonly string[]
}

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/
/** What no other site's page sets or reads, whatever a route asks. */
const NEVER = new Set(['cookie', 'set-cookie', 'host', 'origin'])

/** A route's `cors` as it may be declared, or an error naming what's wrong with it. */
export function checkedCors(cors: unknown, what: string): CorsRule {
  const fail = (problem: string): never => {
    throw new Error(`${what} has a "cors" that ${problem}`)
  }
  const { origins, headers = [], expose = [] } = (cors ?? {}) as Record<string, unknown>
  if (typeof cors !== 'object' || cors === null) fail('isn’t an object')
  if (origins !== 'any' && origins !== 'listed') fail('needs origins: "any" or "listed"')
  const names = (list: unknown, kind: string): string[] => {
    if (!Array.isArray(list) || list.length > 10) fail(`lists ${kind} as up to ten names`)
    return (list as unknown[]).map((name) => {
      if (typeof name !== 'string' || !HEADER_NAME.test(name) || NEVER.has(name.toLowerCase())) {
        fail(`names a header no page may ${kind === 'headers' ? 'send' : 'read'}: ${String(name)}`)
      }
      return (name as string).toLowerCase()
    })
  }
  return {
    origins: origins as CorsRule['origins'],
    headers: names(headers, 'headers'),
    expose: names(expose, 'expose'),
  }
}

/** Says whether a request is within a route's limit: `null`, or the seconds to wait. */
export type LimitCheck = (
  request: Request,
  what: string,
  limit: RateLimit,
  /** Takes one off the count instead of adding one, and answers `null`. */
  how?: 'give-back',
) => Promise<number | null>

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** What a key holder is told when their key is real but may not do this. */
const REFUSALS: Record<Exclude<KeyRefusal, 'invalid'>, string> = {
  address: 'That API key can’t be used from this address.',
  scope: 'That API key isn’t allowed to do this.',
  capability: 'That API key’s owner is no longer allowed to do this.',
}

export function apiPath(pluginId: string, path: string): string {
  return `${API_PREFIX}/${pluginId}${path === '/' ? '' : path}`
}

export interface ApiDependencies {
  logger: Logger
  origins: OriginPolicy
  userForSession(token: string | null): Promise<User | null>
  limited: LimitCheck
  /** Who a request's API key speaks for on a route with this scope, or why it's turned away. */
  keyFor(
    request: Request,
    key: string,
    scope: string,
  ): Promise<{ user: User; key: ApiKey } | { refused: KeyRefusal }>
  /** Whether this key, or this address after a wrong key, may go on: `null`, or seconds to wait. */
  keyLimited(request: Request, keyId: string | null): Promise<number | null>
  /** The other sites listed in Settings, for routes whose `cors` asks for listed ones. */
  listedOrigins(): readonly string[]
  /** The site's own public address, as this request reached it. */
  siteOrigin(request: Request): string
  /**
   * Told where a browser says its page is `https://` the site's own host while the Site
   * address in Settings says `http://`: the setting was left behind when the site moved.
   */
  staleScheme?(site: string, origin: string): void
  /** Whose token a connected site's is, presented from `origin`, or `null`. */
  customerFor(token: string, origin: string): Promise<User | null>
}

/** What a visitor over a route's limit is answered: when to come back, and nothing else. */
export function tooManyRequests(retryAfterSeconds: number): Response {
  return Response.json(
    { error: 'Too many requests. Try again later.' },
    { status: 429, headers: { 'retry-after': String(retryAfterSeconds) } },
  )
}

/** A request without its cookies: what a handler is given when another site's page sent it. */
function withoutCookies(request: Request): Request {
  const headers = new Headers(request.headers)
  headers.delete('cookie')
  return new Request(request, { headers })
}

export async function dispatchApi(
  router: Router<ApiEntry>,
  incoming: Request,
  {
    logger,
    origins,
    userForSession,
    limited,
    keyFor,
    keyLimited,
    listedOrigins,
    siteOrigin,
    staleScheme,
    customerFor,
  }: ApiDependencies,
): Promise<Response> {
  const url = new URL(incoming.url)
  const method = incoming.method.toUpperCase()
  const matches = router.matchAll(url.pathname)
  if (matches.length === 0) return errorResponse(404, 'Not found')

  // Browsers send Origin on cross-site form posts and fetches; server-to-server calls
  // (payment webhooks) send none.
  const origin = incoming.headers.get('origin')
  const foreign = origin !== null && !isSiteOrigin(origin, incoming, origins)
  const lets = (cors: CorsRule | undefined): cors is CorsRule =>
    cors !== undefined && (cors.origins === 'any' || listedOrigins().includes(origin ?? ''))

  // A browser asking, before a request from another site's page, whether it may send it.
  if (method === 'OPTIONS') {
    const asked = incoming.headers.get('access-control-request-method')?.toUpperCase()
    if (!foreign || !asked) {
      const allow = [...new Set(matches.map((m) => m.route.value.method)), 'OPTIONS'].join(', ')
      return new Response(null, { status: 204, headers: { Allow: allow } })
    }
    const target = matches.find((m) => m.route.value.method === (asked === 'HEAD' ? 'GET' : asked))
    const cors = target?.route.value.cors
    if (!lets(cors)) return errorResponse(403, 'Cross-origin request blocked')
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders(cors, origin!),
        'access-control-allow-methods': asked,
        'access-control-allow-headers': ['content-type', 'authorization', ...cors.headers].join(
          ', ',
        ),
        'access-control-max-age': '600',
      },
    })
  }

  // HEAD is GET without the body, as HTTP has it.
  const head = method === 'HEAD'
  const match = matches.find((m) => m.route.value.method === (head ? 'GET' : method))
  if (!match) {
    const allow = [...new Set(matches.map((m) => m.route.value.method))].join(', ')
    return errorResponse(405, 'Method not allowed', { Allow: allow })
  }

  const safe = SAFE_METHODS.has(method)
  const { cors } = match.route.value
  // A click led onto a button inside another site's frame arrives here as a form posted from
  // inside a frame. Headers on the page keep most frames out, and not all: a site's own proxy
  // can replace them, and a page reached by a client-side link never asked for a document.
  // So the door that acts refuses, whatever led there; a route says when a frame is its place.
  if (!safe && !match.route.value.embeddable) {
    const said = fetchDestination(incoming)
    if (said === 'frame') return errorResponse(403, FRAMED_MESSAGE)
    // And where the browser's word for it was taken off on the way, it refuses too.
    //
    // Browsers send `Sec-Fetch-Dest` to a site they reach over https (every one since 2023),
    // and to localhost. So a browser's own post to an https site that carries a session's
    // cookie and no such word has had it taken off or emptied on the way, by a proxy or CDN
    // in front of the site, or comes from a browser older than that. Either way the door
    // can't know whether a frame sent it, and not knowing is not "not framed".
    //
    // Only a browser's own page is asked: a request with no Origin is a script's on a server
    // or a payment provider's call, which acts as nobody; another site's page has its own
    // rule below. Over plain http that isn't localhost no browser sends the word, and
    // refusing there would refuse every form of everyone signed in: such a site has its
    // frame headers and nothing more. And a cookie left by a session that has ended acts as
    // nobody: it must not keep its browser from signing in again.
    const session =
      said === 'unsaid' && origin !== null && !foreign
        ? sessionTokenFromHeader(incoming.headers.get('cookie'))
        : null
    if (
      session !== null &&
      reachedOverHttps(
        incoming,
        origin!,
        publicOrigin(incoming, origins.trustProxy),
        siteOrigin(incoming),
      ) &&
      (await userForSession(session)) !== null
    ) {
      return errorResponse(403, UNMARKED_MESSAGE)
    }
  }
  // Another site's page, on a route that lets it in: its answers say so, and it comes as a
  // stranger. No cookie it carries is read, by this or by the handler.
  const crossSite = foreign && lets(cors)
  if (!safe && foreign && !crossSite) {
    return errorResponse(403, 'Cross-origin request blocked')
  }
  const request = crossSite ? withoutCookies(incoming) : incoming
  const answer = async (made: Response | Promise<Response>): Promise<Response> => {
    let response = await made
    if (crossSite && cors) {
      const headers = new Headers(response.headers)
      for (const [name, value] of Object.entries(corsHeaders(cors, origin!))) {
        if (name === 'vary') headers.append(name, value)
        else headers.set(name, value)
      }
      response = new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    }
    return head
      ? new Response(null, { status: response.status, headers: response.headers })
      : response
  }
  // The site's address is worked out from the request as it came, before anything is taken
  // off it.
  const site = siteOrigin(incoming)
  if (!safe && origin !== null && !foreign && origin !== site && site.startsWith('http://')) {
    if (reachedOverHttps(incoming, origin, site, site)) staleScheme?.(site, origin)
  }
  return answer(
    handle(
      match,
      request,
      { url, method, safe, origin, crossSite, site },
      { logger, userForSession, limited, keyFor, keyLimited, customerFor },
    ),
  )
}

/** What a page on `origin` is told it may do, on a route with this rule. */
function corsHeaders(cors: CorsRule, origin: string): Record<string, string> {
  return {
    // One named site's answer isn't another's: caches keep them apart.
    ...(cors.origins === 'any'
      ? { 'access-control-allow-origin': '*' }
      : { 'access-control-allow-origin': origin, vary: 'Origin' }),
    ...(cors.expose.length > 0 ? { 'access-control-expose-headers': cors.expose.join(', ') } : {}),
  }
}

async function handle(
  match: { route: { key: string; value: ApiEntry }; params: Record<string, string> },
  request: Request,
  asked: {
    url: URL
    method: string
    safe: boolean
    origin: string | null
    crossSite: boolean
    site: string
  },
  {
    logger,
    userForSession,
    limited,
    keyFor,
    keyLimited,
    customerFor,
  }: Pick<
    ApiDependencies,
    'logger' | 'userForSession' | 'limited' | 'keyFor' | 'keyLimited' | 'customerFor'
  >,
): Promise<Response> {
  const { url, method, safe, origin, crossSite, site } = asked

  // Counted at the door: before the handler, the session or the body are looked at, so a
  // request over the limit costs one statement and learns nothing.
  const { rateLimit } = match.route.value
  if (rateLimit) {
    const wait = await limited(
      request,
      countedUnder(match.route.value.pluginId, rateLimit, match.route.key),
      rateLimit,
    )
    if (wait !== null) return tooManyRequests(wait)
  }

  // A request with an API key is its owner's, on a route that takes keys and for a key that
  // has the route's scope. Settled here, before the handler: a key that is wrong, or that may
  // not do this, never reaches the plugin's code. The cookie is not looked at beside a key.
  const { scope } = match.route.value
  const presented = scope ? bearerKey(request) : null
  let keyed: { user: User; key: ApiKey } | null = null
  if (scope && presented !== null) {
    const found = await keyFor(request, presented, scope)
    if ('refused' in found) {
      if (found.refused === 'invalid') {
        // Wrong keys are counted by where they come from: guessing is slow, and nobody else
        // is locked out by it.
        const wait = await keyLimited(request, null)
        if (wait !== null) return tooManyRequests(wait)
        return errorResponse(401, 'That API key isn’t valid.', { 'WWW-Authenticate': 'Bearer' })
      }
      return errorResponse(403, REFUSALS[found.refused])
    }
    const wait = await keyLimited(request, found.key.id)
    if (wait !== null) return tooManyRequests(wait)
    keyed = found
  }

  // A connected site's token speaks for the customer who gave it: on a route that takes them,
  // from that site's own page, and nowhere else. A token that isn't good is told so, and
  // counted with wrong keys by where it came from.
  let connected: { user: User; client: string } | null = null
  const token = match.route.value.customer && crossSite && !keyed ? bearerToken(request) : null
  if (token !== null && origin !== null) {
    const customer = await customerFor(token, origin)
    if (!customer) {
      const wait = await keyLimited(request, null)
      if (wait !== null) return tooManyRequests(wait)
      return errorResponse(401, 'That connection is no longer good. Connect again.', {
        'WWW-Authenticate': 'Bearer',
      })
    }
    connected = { user: customer, client: origin }
  }

  // Unsafe requests act as the user only with this site's Origin, as admin actions do: a cookie
  // on a request no browser vouched for stays anonymous. Looked up only if the handler asks.
  let user: Promise<User | null> | undefined
  const context: ApiContext = {
    params: match.params,
    user: () =>
      (user ??= keyed
        ? Promise.resolve(keyed.user)
        : connected
          ? Promise.resolve(connected.user)
          : !crossSite && (safe || origin)
            ? userForSession(sessionTokenFromHeader(request.headers.get('cookie')))
            : Promise.resolve(null)),
    key: keyed ? { id: keyed.key.id, name: keyed.key.name, scopes: keyed.key.scopes } : null,
    connection: connected ? { client: connected.client } : null,
    origin: site,
    counted: visitorCounter(match.route.value.pluginId, (what, limit, how) =>
      limited(request, what, limit, how),
    ),
  }

  const { pluginId } = match.route.value
  try {
    const response = await traced(
      `${method} ${url.pathname}`,
      { 'otw.kind': 'api', 'otw.plugin': pluginId, 'otw.route': match.route.key },
      () => match.route.value.handler(request, context),
    )
    if (!(response instanceof Response)) throw new TypeError('API handlers must return a Response')
    return response
  } catch (error) {
    if (error instanceof HttpError && error.status >= 400 && error.status < 600) {
      const body =
        error.details === undefined
          ? { error: error.message }
          : { error: error.message, details: error.details }
      return Response.json(body, { status: error.status, headers: REFUSAL_HEADERS })
    }
    if (error instanceof ForbiddenError) return errorResponse(403, error.message)
    logger.error('API handler failed', { plugin: pluginId, route: match.route.key, error })
    return errorResponse(500, 'Internal server error')
  }
}

function errorResponse(
  status: number,
  message: string,
  headers?: Record<string, string>,
): Response {
  return Response.json({ error: message }, { status, headers: { ...REFUSAL_HEADERS, ...headers } })
}

/**
 * What every refusal and failure is sent with. Kept by nobody: a 401, a 403 or a 404 is an
 * answer to one caller, and a cache that kept it by address would give it to the next. Read
 * as what it says it is: JSON, never a page a browser guesses at.
 */
const REFUSAL_HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
