import type {
  AccountMenuItem,
  AccountTemplateProps,
  AccountView,
  SearchParams,
  SignInProviderLink,
  User,
} from '@otwdesign/sdk'
import { safeRedirectPath } from './admin'
import { ACCOUNT_PATH, type AccountService } from './accounts'
import { ConnectError, type ConnectionService } from './connections'
import type { Flash } from './flash'
import type { SignInService } from './sign-in'
import type { UsersService } from './users'

/** The account pages' paths, by view; `/account` is sign-in or the account, by who's asking. */
const PAGES: Readonly<Record<string, AccountView>> = {
  [ACCOUNT_PATH]: 'account',
  [`${ACCOUNT_PATH}/verify`]: 'verify',
  [`${ACCOUNT_PATH}/lost-password`]: 'lost-password',
  [`${ACCOUNT_PATH}/reset`]: 'reset',
  [`${ACCOUNT_PATH}/email`]: 'confirm-email',
}

const TITLES: Readonly<Record<AccountView, string>> = {
  'sign-in': 'Sign in',
  verify: 'Verify it’s you',
  account: 'Your account',
  'lost-password': 'Lost password',
  reset: 'Set your password',
  'confirm-email': 'Confirm your email address',
}

/** Where another site sends a customer to let it into their account. */
export const CONNECT_PATH = `${ACCOUNT_PATH}/connect`

/**
 * The screen that asks a signed-in customer whether a site may see their account. Core's own,
 * whatever the site's templates are: what a person agrees to is said the same way everywhere.
 */
export interface ConnectScreen {
  /** The site that asks, as a browser names it; `null` when the request can't be answered. */
  client: string | null
  /** Why nothing can be done, when nothing can: nobody is sent anywhere. */
  problem: string | null
  /** Who is signed in, to say whose account it is. */
  user: { email: string; name: string } | null
  /** Where the answer is posted, and what goes back with it besides `decision`. */
  action: string
  fields: Record<string, string>
}

/** The account page at a path, with what its template needs, for whoever's asking. */
export interface AccountResolution {
  props: AccountTemplateProps
  metadata: { title: string; noindex: true; referrer: 'same-origin' | null }
  /** Set on `/account/connect` for someone signed in: shown in the template's place. */
  connect?: ConnectScreen
}

/** The cookies an account page reads besides the session's. */
export interface AccountCookies {
  /** A held sign-in's token, for the `verify` view. */
  signIn: string | null
  /** The id a sign-in step remembers this browser by. */
  device: string | null
}

export interface AccountPagesOptions {
  accounts: AccountService
  signIns: Pick<SignInService, 'held'>
  users: UsersService
  connections: Pick<ConnectionService, 'check' | 'list'>
  /** The other services people can sign in at, for a sign-in headed to `next`. */
  providers(next: string | null): SignInProviderLink[]
  canUseAdmin(user: User): boolean
  actionUrl(name: string): string
  readFlash(value: string | string[] | undefined): Flash | null
  /** The menu of the account's pages, with the one at `current` marked. */
  menu(current: string): AccountMenuItem[]
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

/** WooCommerce's My Account pages, for the site's catch-all route, after plugins' pages. */
export function createAccountPages(options: AccountPagesOptions) {
  const { accounts } = options
  return async function resolveAccount(
    pathname: string,
    searchParams: SearchParams,
    user: User | null,
    cookies: AccountCookies = { signIn: null, device: null },
  ): Promise<AccountResolution | null> {
    // Another site asking to be let in: checked before anything else is said or done.
    let connect: ConnectScreen | undefined
    let back: string | null = null
    if (pathname === CONNECT_PATH) {
      const action = options.actionUrl('account-connect')
      const who = user && { email: user.email, name: user.name }
      try {
        const asked = options.connections.check({
          client: first(searchParams.client),
          redirectUri: first(searchParams.redirect_uri),
          challenge: first(searchParams.code_challenge),
          method: first(searchParams.code_challenge_method),
          state: first(searchParams.state),
        })
        const fields = {
          client: asked.client,
          redirect_uri: asked.redirectUri,
          code_challenge: asked.challenge,
          code_challenge_method: 'S256',
          state: asked.state,
        }
        // Signed out, they sign in first and come back to this same request, as checked.
        back = `${CONNECT_PATH}?${new URLSearchParams(fields).toString()}`
        connect = { client: asked.client, problem: null, user: who, action, fields }
      } catch (error) {
        if (!(error instanceof ConnectError)) throw error
        connect = { client: null, problem: error.message, user: who, action, fields: {} }
      }
    }
    const page = connect ? 'account' : Object.hasOwn(PAGES, pathname) ? PAGES[pathname]! : null
    if (!page) return null
    const view: AccountView = page === 'account' && !user ? 'sign-in' : page
    const next = back ?? safeRedirectPath(first(searchParams.next))
    const shown = view === 'account' && user && !connect
    const token =
      view === 'reset' || view === 'confirm-email' ? (first(searchParams.token) ?? '') : ''
    const info =
      view === 'reset'
        ? await accounts.tokenInfo(token, 'password')
        : view === 'confirm-email'
          ? await accounts.tokenInfo(token, 'email')
          : null
    const held =
      view === 'verify' ? await options.signIns.held(cookies.signIn, cookies.device) : null
    const asked = first(searchParams.method)
    const flash = options.readFlash(searchParams.flash)
    const action = (name: string) => options.actionUrl(`account-${name}`)
    return {
      props: {
        view,
        user,
        verified: view === 'account' && user ? await accounts.isVerified(user.id) : false,
        canUseAdmin: user ? options.canUseAdmin(user) : false,
        fields:
          view === 'account' && user
            ? options.users.fields(user.role).filter((meta) => meta.definition.onAccount)
            : [],
        meta: view === 'account' && user ? await options.users.getMeta(user.id) : {},
        canRegister: accounts.canRegister(),
        token: token || null,
        valid: info !== null,
        newEmail: info?.newEmail ?? null,
        notice: flash ? { kind: flash.kind, message: flash.message } : null,
        menu: view === 'account' && user ? options.menu(ACCOUNT_PATH) : [],
        next,
        providers: view === 'sign-in' ? options.providers(next) : [],
        connections: shown
          ? (await options.connections.list(user.id)).map((each) => ({
              id: each.id,
              client: each.client,
              since: each.createdAt,
            }))
          : [],
        signIn: held && {
          method: held.methods.find((method) => method.id === asked) ?? held.methods[0]!,
          methods: held.methods,
          rememberDays: held.rememberDays,
        },
        actions: {
          signIn: action('sign-in'),
          verify: options.actionUrl('sign-in-verify'),
          sendCode: options.actionUrl('sign-in-send'),
          register: action('register'),
          lostPassword: action('lost-password'),
          reset: action('reset'),
          name: action('name'),
          password: action('password'),
          email: action('email'),
          confirmEmail: action('confirm-email'),
          signOut: action('sign-out'),
          disconnect: action('disconnect'),
        },
        paths: {
          account: ACCOUNT_PATH,
          lostPassword: `${ACCOUNT_PATH}/lost-password`,
          verify: `${ACCOUNT_PATH}/verify`,
        },
      },
      // A token in the address mustn't reach another site in a Referer header. Not
      // `no-referrer`: with it, browsers post the page's forms with `Origin: null`, which the
      // actions refuse as cross-site.
      metadata: {
        title: connect && user ? 'Connect a site' : TITLES[view],
        noindex: true,
        referrer: token ? 'same-origin' : null,
      },
      // A request that can't be answered is said so to anyone; a good one, to who is signed in.
      ...(connect && (user || connect.problem) ? { connect } : {}),
    }
  }
}

/** A page a plugin listed in the account's menu. */
export interface AccountPage {
  /** The page route's key, `plugin.name`: its address is the site's to move. */
  key: string
  label: string
  /** `null` for a page that said none: after those that did. */
  order: number | null
}

/** What a page's `account` says, checked. */
export function accountPage(key: string, said: unknown, path: string): AccountPage {
  const { label, order } = (typeof said === 'object' && said !== null ? said : {}) as {
    label?: unknown
    order?: unknown
  }
  if (
    typeof label !== 'string' ||
    label.trim() === '' ||
    label.length > 60 ||
    /[\p{Cc}\p{Zl}\p{Zp}]/u.test(label)
  ) {
    throw new Error(`Page "${key}" needs a label of up to 60 characters for the account's menu`)
  }
  if (order !== undefined && (typeof order !== 'number' || !Number.isFinite(order))) {
    throw new Error(`Page "${key}" has an order in the account's menu that isn't a number`)
  }
  if (/\/[:*]/.test(path)) {
    throw new Error(
      `Page "${key}" can't be in the account's menu: its address "${path}" has parts to fill in`,
    )
  }
  return { key, label: label.trim(), order: order ?? null }
}

/**
 * The menu of the account's pages: the account itself, then the pages plugins listed, by
 * their order and then their labels. The one at `current` is marked.
 */
export function accountMenu(
  pages: readonly AccountPage[],
  url: (key: string) => string,
  current: string,
): AccountMenuItem[] {
  const listed = [...pages].sort(
    (a, b) =>
      (a.order ?? Number.POSITIVE_INFINITY) - (b.order ?? Number.POSITIVE_INFINITY) ||
      a.label.localeCompare(b.label, 'en') ||
      a.key.localeCompare(b.key, 'en'),
  )
  return [
    { label: 'Account', href: ACCOUNT_PATH },
    ...listed.map((page) => ({ label: page.label, href: url(page.key) })),
  ].map((item) => ({ ...item, current: item.href === current }))
}
