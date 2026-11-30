/**
 * Thrown from a page route's `load` to send the visitor elsewhere on the site, like WordPress's
 * `wp_safe_redirect()` in `template_redirect`: an old address to its new one, or a signed-out
 * visitor to sign in (`context.requireUser()` throws one). Only paths on this site, so a page's
 * input can't send people to another site.
 */
export class PageRedirect extends Error {
  readonly location: string
  /** Whether the page has moved for good (a 308), which browsers and search engines remember. */
  readonly permanent: boolean

  /**
   * @param options `permanent` for an address that has moved for good, such as an old slug's:
   *   a 308, where the default 307 says "elsewhere for now".
   */
  constructor(location: string, options: { permanent?: boolean } = {}) {
    if (
      typeof location !== 'string' ||
      !location.startsWith('/') ||
      location.startsWith('//') ||
      /[\\\s]/.test(location)
    ) {
      throw new TypeError(
        `A page can redirect only to a path on this site, not "${String(location)}"`,
      )
    }
    super(`Redirect to ${location}`)
    this.name = 'PageRedirect'
    this.location = location
    this.permanent = options.permanent === true
  }
}
