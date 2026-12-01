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

/** The account page at a path, with what its template needs, for whoever's asking. */
export interface AccountResolution {
  props: AccountTemplateProps
  metadata: { title: string; noindex: true; referrer: 'same-origin' | null }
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
    const page = Object.hasOwn(PAGES, pathname) ? PAGES[pathname]! : null
    if (!page) return null
    const view: AccountView = page === 'account' && !user ? 'sign-in' : page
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
        next: safeRedirectPath(first(searchParams.next)),
        providers:
          view === 'sign-in' ? options.providers(safeRedirectPath(first(searchParams.next))) : [],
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
        title: TITLES[view],
        noindex: true,
        referrer: token ? 'same-origin' : null,
      },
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
