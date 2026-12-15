import type {
  ActionDownload,
  AdminActionResult,
  AdminPage,
  AdminPageProps,
  AdminTitleAction,
  ApiHandler,
  CapabilityName,
  ContentType,
  CountVisitor,
  Entry,
  MediaItem,
  Taxonomy,
  Term,
  Logger,
  RateLimit,
  User,
} from '@otwdesign/sdk'
import { ActionError, ForbiddenError } from '@otwdesign/sdk'
import { boundedBytes } from './body'
import { apiPath, type LimitCheck } from './api'
import { isSiteOrigin, publicOrigin, type OriginPolicy } from './origins'
import { countedUnder, visitorCounter } from './rate-limit'
import { withFlash, type Flash, type FlashCodec } from './flash'
import { cookieValue, parseCookies, SESSION_COOKIE_NAMES } from './session-cookie'
import type { SettingsPageView } from './settings-pages'

export const ADMIN_PREFIX = '/admin'
export const LOGIN_PATH = '/admin/login'

/** Which of a content type's screens: its list (`edit.php`), Add New, or an entry's edit screen. */
export type ContentScreen = 'list' | 'new' | 'edit' | 'revisions'

/**
 * A plugin's own screen, a settings page that core renders from its sections, or one of a
 * content type's screens.
 */
export type AdminPageEntry =
  | { pluginId: string; page: AdminPage<unknown> }
  | { pluginId: string; settingsPage: string }
  | { pluginId: string; content: { type: string; screen: ContentScreen } }
  | { pluginId: string; taxonomy: { name: string; screen: 'terms' | 'term' } }
  | { pluginId: string; media: MediaScreen }
  | { pluginId: string; user: 'edit' }

/** Media › Library (upload.php), Add New (media-new.php), and a file's Edit Media screen. */
export type MediaScreen = 'library' | 'new' | 'edit'

export type SettingsResolution =
  | { kind: 'not-found' }
  | { kind: 'forbidden' }
  | { kind: 'settings'; key: string; title: string; view: SettingsPageView }

export type AdminResolution =
  | SettingsResolution
  | { kind: 'content-list'; type: ContentType }
  /** `entry` is `null` on Add New. An entry in the trash is shown, to be restored. */
  | { kind: 'content-edit'; type: ContentType; entry: Entry | null }
  /** An entry's revisions, to compare and restore (revision.php). */
  | { kind: 'content-revisions'; type: ContentType; entry: Entry }
  /** A taxonomy's screen (edit-tags.php), and a term's (term.php). */
  | { kind: 'taxonomy-terms'; taxonomy: Taxonomy }
  | { kind: 'taxonomy-term'; taxonomy: Taxonomy; term: Term }
  | { kind: 'media-library' }
  | { kind: 'media-new' }
  | { kind: 'media-edit'; item: MediaItem }
  /** user-edit.php: another user's details, role and fields. */
  | { kind: 'user-edit'; target: User }
  | {
      kind: 'page'
      key: string
      pluginId: string
      title: string
      titleAction: AdminTitleAction | null
      props: AdminPageProps<unknown>
      Component: AdminPage<unknown>['component']
    }

export interface ActionInput {
  /** `null` only for actions that work signed out. */
  user: User | null
  sessionToken: string | null
  /** The first of these cookies the request carries, or `null`. */
  cookie(names: readonly string[]): string | null
  form: FormData
  /** Whether cookies set by this response should be Secure. */
  secure: boolean
  /** The site's public origin, `https://example.com`, for links in emails. */
  origin: string
  /** Counts something of the plugin's own against whoever sent the form. */
  counted: CountVisitor
}

/** Core's own id among plugins: what only its actions may do is asked by it. */
const CORE_ID = 'core'

export interface ActionOutput extends AdminActionResult {
  cookies?: string[]
  /**
   * Another site's address to send the browser to, in place of a path on this one. Core's own
   * alone, for the one action that sends a customer back to the site that asked for them, to
   * an address the connections service checked: a plugin's is never followed.
   */
  external?: string
}

/** Core's own actions may run signed out (sign in, first-run setup); plugin actions never do. */
export interface InternalAction {
  name: string
  capability: CapabilityName | null
  /**
   * The largest form it reads, by Content-Length, for actions that take files: a bigger one is
   * refused with `message` before its body is read.
   */
  maxBody?: { bytes: number; message: string }
  /**
   * The largest form it reads, counted as the form arrives: reading stops at the first byte
   * past it. Every action that works signed out has one, `SIGNED_OUT_FORM_BYTES` unless it says.
   */
  maxForm?: { bytes: number; message: string }
  /** How often one visitor may post it: counted before the form is read. */
  rateLimit?: RateLimit
  /** A form on the site's pages, not the admin's: where it falls back to and how it words a failure. */
  site?: boolean
  /**
   * A plugin's form that is meant to be posted inside a frame. Never core's own, and never an
   * admin's: the account, the consent screen, sign-in and the admin act in no frame.
   */
  embeddable?: boolean
  handler: (input: ActionInput) => ActionOutput | void | Promise<ActionOutput | void>
}

/**
 * Whether an action takes a form posted from inside a frame: only a plugin's own form for the
 * site's pages that says so. Never an admin action and never one of core's, whatever it says:
 * the admin, the account, sign-in and the consent screen act in no frame.
 */
export function actionEmbeddable(pluginId: string, action: InternalAction): boolean {
  return pluginId !== 'core' && action.site === true && action.embeddable === true
}

/**
 * The largest form an action reads when anyone may post it and it doesn't say: sign-in,
 * registration and a site's own forms are a few fields. A form nobody is signed in for is
 * never read whole just because it was sent.
 */
export const SIGNED_OUT_FORM_BYTES = 64 * 1024

/**
 * A request's form, read no further than `max` bytes: `null` when it's longer. The length a
 * request declares turns a long one away before any of it is read; the count as it arrives
 * holds whatever was declared, or nothing.
 */
async function boundedForm(request: Request, max: number): Promise<FormData | null> {
  const bytes = await boundedBytes(request, max)
  if (bytes === null) return null
  return new Response(new Uint8Array(bytes), {
    headers: { 'content-type': request.headers.get('content-type') ?? '' },
  }).formData()
}

/** "Try again in 5 minutes", for a visitor over a form's limit. */
function waitText(seconds: number): string {
  if (seconds < 90) return 'Too many attempts. Try again in a minute.'
  const minutes = Math.ceil(seconds / 60)
  return minutes < 90
    ? `Too many attempts. Try again in ${minutes} minutes.`
    : `Too many attempts. Try again in ${Math.ceil(minutes / 60)} hours.`
}

export interface ActionDependencies {
  pluginId: string
  userForSession(token: string | null): Promise<User | null>
  can(user: User, capability: CapabilityName): boolean
  flash: FlashCodec
  logger: Logger
  origins: OriginPolicy
  limited: LimitCheck
  /**
   * Called after an admin action by someone signed in, with the address it was posted at: a
   * site with no Site address takes it from where an administrator works.
   */
  adoptAddress?(user: User, origin: string): Promise<void>
  /** Told when a post is refused as from another site's page (see the API's own). */
  crossOrigin?(request: Request): void
}

export function adminPath(pluginId: string, path: string): string {
  return `${ADMIN_PREFIX}/${pluginId}${path === '/' ? '' : path}`
}

export function actionPath(pluginId: string, name: string): string {
  return apiPath(pluginId, `/actions/${name}`)
}

/**
 * A same-site path (`/admin/x?y`) or `null`. Rejects absolute and protocol-relative URLs and
 * backslash tricks, so redirects can't be pointed at another site.
 */
export function safeRedirectPath(value: unknown): string | null {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return null
  if (value.includes('\\')) return null
  try {
    const base = 'http://local'
    const url = new URL(value, base)
    return url.origin === base ? url.pathname + url.search + url.hash : null
  } catch {
    return null
  }
}

function refererPath(request: Request, origins: OriginPolicy): string | null {
  const referer = request.headers.get('referer')
  if (!referer) return null
  try {
    const url = new URL(referer)
    return isSiteOrigin(url.origin, request, origins) ? url.pathname + url.search : null
  } catch {
    return null
  }
}

function isForm(request: Request): boolean {
  const type = request.headers.get('content-type') ?? ''
  return (
    type.startsWith('application/x-www-form-urlencoded') || type.startsWith('multipart/form-data')
  )
}

function redirect(location: string, cookies: readonly string[] = []): Response {
  const headers = new Headers({ location })
  for (const cookie of cookies) headers.append('set-cookie', cookie)
  return new Response(null, { status: 303, headers })
}

const DOWNLOAD_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const MEDIA_TYPE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:; ?charset=[a-z0-9-]+)?$/i

/** A file for the browser to save. Never shown in the page's place, whatever its type says. */
function download(file: ActionDownload): Response {
  if (typeof file.filename !== 'string' || !DOWNLOAD_NAME.test(file.filename)) {
    throw new TypeError('A download needs a file name of letters, digits, ".", "_" and "-"')
  }
  if (typeof file.contentType !== 'string' || !MEDIA_TYPE.test(file.contentType)) {
    throw new TypeError('A download needs a media type, such as "text/csv; charset=utf-8"')
  }
  if (typeof file.body !== 'string' && !(file.body instanceof Uint8Array)) {
    throw new TypeError('A download’s body is text or bytes')
  }
  // A copy of the bytes in a buffer of their own, which is what a response body takes.
  const body = typeof file.body === 'string' ? file.body : new Uint8Array(file.body)
  return new Response(body, {
    headers: {
      'content-type': file.contentType,
      'content-disposition': `attachment; filename="${file.filename}"`,
      'x-content-type-options': 'nosniff',
      // It may be about a person: nothing between the site and the browser keeps a copy.
      'cache-control': 'no-store',
    },
  })
}

/**
 * Wraps an admin action as an API handler. The checks run before the plugin's code: the post
 * must come from this site (an Origin header is required, unlike public API routes), the user
 * must be signed in and hold the capability, and the body must be a form. The result becomes a
 * 303 redirect with a signed flash message, so the browser never re-posts on refresh.
 */
export function createActionHandler(action: InternalAction, deps: ActionDependencies): ApiHandler {
  return async (request) => {
    const origin = request.headers.get('origin')
    if (!origin || !isSiteOrigin(origin, request, deps.origins)) {
      deps.crossOrigin?.(request)
      return Response.json({ error: 'Cross-origin request blocked' }, { status: 403 })
    }
    if (!isForm(request)) {
      return Response.json({ error: 'Expected a form submission' }, { status: 415 })
    }

    const back = refererPath(request, deps.origins) ?? (action.site ? '/' : ADMIN_PREFIX)
    const flashTo = (path: string, flash: Flash | null) =>
      withFlash(path, flash ? deps.flash.encode(flash) : null)

    // Counted at the door: before the session, the capability or the form are looked at.
    if (action.rateLimit) {
      const wait = await deps.limited(
        request,
        countedUnder(deps.pluginId, action.rateLimit, `${deps.pluginId} action ${action.name}`),
        action.rateLimit,
      )
      if (wait !== null) return redirect(flashTo(back, { kind: 'error', message: waitText(wait) }))
    }

    const cookies = parseCookies(request.headers.get('cookie'))
    const sessionToken = cookieValue(cookies, SESSION_COOKIE_NAMES)
    const user = await deps.userForSession(sessionToken)
    if (action.capability !== null) {
      if (!user) return redirect(`${LOGIN_PATH}?next=${encodeURIComponent(back)}`)
      if (!deps.can(user, action.capability)) {
        return Response.json({ error: 'You are not allowed to do that' }, { status: 403 })
      }
    }

    if (action.maxBody) {
      const length = Number(request.headers.get('content-length') ?? NaN)
      if (!Number.isSafeInteger(length)) {
        return Response.json({ error: 'Send the form with its length' }, { status: 411 })
      }
      if (length > action.maxBody.bytes) {
        return redirect(flashTo(back, { kind: 'error', message: action.maxBody.message }))
      }
    }
    // A form anyone may post is never read whole just because it was sent.
    const maxForm =
      action.maxForm ??
      (action.capability === null && !action.maxBody
        ? { bytes: SIGNED_OUT_FORM_BYTES, message: 'That is more than this form takes.' }
        : undefined)

    let form: FormData
    try {
      if (maxForm) {
        const read = await boundedForm(request, maxForm.bytes)
        if (!read) return redirect(flashTo(back, { kind: 'error', message: maxForm.message }))
        form = read
      } else {
        form = await request.formData()
      }
    } catch {
      return Response.json({ error: 'Malformed form body' }, { status: 400 })
    }

    try {
      const site = deps.origins.siteUrl() ?? publicOrigin(request, deps.origins.trustProxy)
      const secure = new URL(site).protocol === 'https:'
      const result =
        (await action.handler({
          user,
          sessionToken,
          cookie: (names) => cookieValue(cookies, names),
          form,
          secure,
          origin: new URL(site).origin,
          counted: visitorCounter(deps.pluginId, (what, limit, how) =>
            deps.limited(request, what, limit, how),
          ),
        })) ?? {}
      // Their browser sent its session cookie here, so this is an address of the site's.
      if (user && !action.site) {
        await deps.adoptAddress?.(user, new URL(site).origin).catch((error: unknown) => {
          deps.logger.error('The Site address could not be saved', { error })
        })
      }
      if (result.external !== undefined && deps.pluginId === CORE_ID) {
        return redirect(result.external, result.cookies)
      }
      if (result.download) return download(result.download)
      const target = safeRedirectPath(result.redirect) ?? back
      const notice: Flash | null = result.notice ? { kind: 'notice', message: result.notice } : null
      return redirect(flashTo(target, notice), result.cookies)
    } catch (error) {
      if (error instanceof ActionError) {
        // Back to the form, or where the error says: only ever a path on this site.
        const to = safeRedirectPath(error.redirect) ?? back
        return redirect(flashTo(to, { kind: 'error', message: error.message }))
      }
      if (error instanceof ForbiddenError) {
        return Response.json({ error: error.message }, { status: 403 })
      }
      deps.logger.error(action.site ? 'Site action failed' : 'Admin action failed', {
        plugin: deps.pluginId,
        action: action.name,
        user: user?.id,
        error,
      })
      return redirect(
        flashTo(back, {
          kind: 'error',
          message: action.site
            ? 'Something went wrong. Please try again.'
            : 'Something went wrong. Check the server log.',
        }),
      )
    }
  }
}
