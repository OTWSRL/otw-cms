/**
 * Thrown from an admin action to send the user back to the form with this message. Use it for
 * problems the user can fix (a duplicate slug, a missing field); anything else is logged and
 * shown as a generic error.
 */
export class ActionError extends Error {
  /** Where the user is sent with the message, when not back to the form they came from. */
  readonly redirect: string | undefined

  /**
   * @param options `redirect` sends the user to a path in the admin or on the site with the
   *   message, instead of back to where the form was: to a screen that can show what to fix.
   */
  constructor(message: string, options: { redirect?: string } = {}) {
    super(message)
    this.name = 'ActionError'
    this.redirect = options.redirect
  }
}
