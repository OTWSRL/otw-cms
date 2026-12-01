import type { SiteCookie } from '@otwdesign/sdk'

/*
 * Plugins' own cookies, written one way: for the whole site, never sent with another site's
 * requests, and on https under `__Host-`, which a browser only accepts from the site itself
 * (Secure, Path=/, no Domain), so a sibling site of the same domain can't plant one.
 */

const NAME = /^[A-Za-z0-9_.-]{1,64}$/
const VALUE = /^[A-Za-z0-9._~%-]{0,2048}$/
/** What browsers keep a cookie for at most. */
const MAX_AGE = 400 * 86_400

/** The name a plugin's cookie is kept under where the site is served this way. */
export const siteCookieName = (name: string, secure: boolean): string =>
  secure ? `__Host-${name}` : name

/** A plugin's cookie as a `Set-Cookie` value, or an error saying what's wrong with it. */
export function siteCookie(pluginId: string, cookie: SiteCookie, secure: boolean): string {
  const { name, value, maxAgeSeconds, httpOnly = true } = cookie ?? ({} as SiteCookie)
  if (typeof name !== 'string' || !NAME.test(name) || !name.startsWith(`${pluginId}_`)) {
    throw new TypeError(
      `Plugin "${pluginId}" names its cookies with "${pluginId}_" in front (letters, digits, "_", "." and "-"), not "${String(name)}"`,
    )
  }
  if (typeof value !== 'string' || !VALUE.test(value)) {
    throw new TypeError(
      `The cookie "${name}" holds letters, digits and "-._~%", up to 2048 of them: encode anything else`,
    )
  }
  if (!Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 0 || maxAgeSeconds > MAX_AGE) {
    throw new TypeError(
      `The cookie "${name}" needs maxAgeSeconds: a whole number from 0 (to take it away) to 400 days`,
    )
  }
  if (typeof httpOnly !== 'boolean') {
    throw new TypeError(`The cookie "${name}" has httpOnly as true or false`)
  }
  return [
    `${siteCookieName(name, secure)}=${value}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'SameSite=Lax',
    ...(httpOnly ? ['HttpOnly'] : []),
    ...(secure ? ['Secure'] : []),
  ].join('; ')
}

/**
 * A plugin's cookie as a request carries it. Over https only the `__Host-` one counts: the
 * plain name is where another site of the same domain could have planted one.
 */
export function readSiteCookie(
  get: (name: string) => string | undefined,
  name: string,
  secure: boolean,
): string | undefined {
  if (typeof name !== 'string' || !NAME.test(name)) return undefined
  return get(siteCookieName(name, secure)) || undefined
}
