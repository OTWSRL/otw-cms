/**
 * Which origins are this site. Behind a reverse proxy (cms serve, nginx, Caddy) Next.js reports
 * every request as http://localhost:<its own port>, whatever the visitor used, so the visitor's
 * origin comes from the proxy's X-Forwarded-Host and X-Forwarded-Proto, but only from a proxy
 * the site was told to trust: anyone can send those headers to a server that faces the internet.
 */
export interface OriginPolicy {
  /** Read X-Forwarded-Host and -Proto: set when a trusted proxy sits in front. */
  trustProxy: boolean
  /** `site.url`, the public address an administrator configured. */
  siteUrl(): string | undefined
  /** Other sites allowed to post, such as a separate storefront. */
  allowedOrigins: readonly string[]
}

function first(header: string | null): string | undefined {
  return header?.split(',')[0]?.trim() || undefined
}

/** The origin the visitor used, as far as this request can tell. */
export function publicOrigin(request: Request, trustProxy: boolean): string {
  const url = new URL(request.url)
  const host = trustProxy ? first(request.headers.get('x-forwarded-host')) : undefined
  if (!host) return url.origin
  const proto = first(request.headers.get('x-forwarded-proto')) === 'https' ? 'https' : 'http'
  try {
    return new URL(`${proto}://${host}`).origin
  } catch {
    return url.origin
  }
}

function originOf(value: string | undefined): string | undefined {
  if (!value) return undefined
  try {
    return new URL(value).origin
  } catch {
    return undefined
  }
}

/** Whether an Origin (or a Referer's origin) is this site. */
export function isSiteOrigin(origin: string, request: Request, policy: OriginPolicy): boolean {
  return (
    origin === publicOrigin(request, policy.trustProxy) ||
    origin === new URL(request.url).origin ||
    origin === originOf(policy.siteUrl()) ||
    policy.allowedOrigins.includes(origin)
  )
}

/** A host that is the machine itself: a developer's own, never a site's public address. */
export function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  )
}

/**
 * A host nobody else can be sent to: the machine itself, or a name under `.test`, which is
 * kept for testing and is never anyone's on the web.
 */
export function isOwnMachine(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return isLoopback(host) || host === 'test' || host.endsWith('.test')
}

/**
 * The address a visitor's request may put in an email, or `null` for none. The Site address,
 * when the site has one. With none, the request's own host only where that is this machine
 * or a test's name. Otherwise nothing: the host a stranger's request names would carry a
 * sign-in token to wherever the stranger chose.
 */
export function mailOrigin(
  policy: Pick<OriginPolicy, 'siteUrl'>,
  requestOrigin: string,
): string | null {
  const site = policy.siteUrl()
  if (site && URL.canParse(site)) return new URL(site).origin
  return URL.canParse(requestOrigin) && isOwnMachine(new URL(requestOrigin).hostname)
    ? new URL(requestOrigin).origin
    : null
}

/** A site's address and nothing after it, exactly as a browser names it in `Origin`. */
export function isBareOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value
  } catch {
    return false
  }
}
