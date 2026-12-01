import { bearerKey, type KeyRefusal } from './api-keys'
import { isSiteOrigin, type OriginPolicy } from './origins'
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
}

/** Says whether a request is within a route's limit: `null`, or the seconds to wait. */
export type LimitCheck = (
  request: Request,
  what: string,
  limit: RateLimit,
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
}

/** What a visitor over a route's limit is answered: when to come back, and nothing else. */
export function tooManyRequests(retryAfterSeconds: number): Response {
  return Response.json(
    { error: 'Too many requests. Try again later.' },
    { status: 429, headers: { 'retry-after': String(retryAfterSeconds) } },
  )
}

export async function dispatchApi(
  router: Router<ApiEntry>,
  request: Request,
  { logger, origins, userForSession, limited, keyFor, keyLimited }: ApiDependencies,
): Promise<Response> {
  const url = new URL(request.url)
  const method = request.method.toUpperCase()
  const matches = router.matchAll(url.pathname)
  if (matches.length === 0) return errorResponse(404, 'Not found')

  const match = matches.find((m) => m.route.value.method === method)
  if (!match) {
    const allow = [...new Set(matches.map((m) => m.route.value.method))].join(', ')
    return errorResponse(405, 'Method not allowed', { Allow: allow })
  }

  // Browsers send Origin on cross-site form posts and fetches; server-to-server calls
  // (payment webhooks) send none.
  const safe = SAFE_METHODS.has(method)
  const origin = request.headers.get('origin')
  if (!safe && origin && !isSiteOrigin(origin, request, origins)) {
    return errorResponse(403, 'Cross-origin request blocked')
  }

  // Counted at the door: before the handler, the session or the body are looked at, so a
  // request over the limit costs one statement and learns nothing.
  const { rateLimit } = match.route.value
  if (rateLimit) {
    const wait = await limited(request, match.route.key, rateLimit)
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

  // Unsafe requests act as the user only with this site's Origin, as admin actions do: a cookie
  // on a request no browser vouched for stays anonymous. Looked up only if the handler asks.
  let user: Promise<User | null> | undefined
  const context: ApiContext = {
    params: match.params,
    user: () =>
      (user ??= keyed
        ? Promise.resolve(keyed.user)
        : safe || origin
          ? userForSession(sessionTokenFromHeader(request.headers.get('cookie')))
          : Promise.resolve(null)),
    key: keyed ? { id: keyed.key.id, name: keyed.key.name, scopes: keyed.key.scopes } : null,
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
      return Response.json(body, { status: error.status })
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
  return Response.json({ error: message }, { status, headers })
}
