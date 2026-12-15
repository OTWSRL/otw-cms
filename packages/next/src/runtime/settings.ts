import { resolve } from 'node:path'
import { addressNotices, parseRange, type Env } from '@otwdesign/core'

/**
 * `CMS_ACTIVE_PLUGINS` pins the active plugins and turns off activation in the admin. Unset,
 * activation lives in the database and every installed plugin starts active on first boot.
 */
export function activePluginsFromEnv(env: Env): string[] | undefined {
  const raw = env.CMS_ACTIVE_PLUGINS?.trim()
  if (!raw) return undefined
  return raw
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
}

const MIGRATION_MODES = ['startup', 'deploy'] as const
/** When migrations run: `startup` or `deploy`, from `CMS_MIGRATIONS`. */
export type MigrationMode = (typeof MIGRATION_MODES)[number]

/**
 * `CMS_MIGRATIONS`: `startup` (the default) migrates when the site boots, for one server;
 * `deploy` leaves it to `cms migrate` in the deploy step, for several instances or serverless.
 */
export function migrationModeFromEnv(env: Env): MigrationMode {
  const raw = env.CMS_MIGRATIONS?.trim() || 'startup'
  const mode = MIGRATION_MODES.find((value) => value === raw)
  if (!mode) throw new Error(`CMS_MIGRATIONS must be "startup" or "deploy", not "${raw}"`)
  return mode
}

/** Where uploads go when `CMS_UPLOADS_DIR` isn't set, relative to the site. */
export const DEFAULT_UPLOADS_DIR = '.data/uploads'

/**
 * `CMS_UPLOADS_DIR`: where uploads are kept on disk (`.data/uploads`), unless a plugin provides
 * storage. `CMS_MAX_UPLOAD_MB`: the largest file one upload may be (64), as PHP's
 * `upload_max_filesize` limits WordPress.
 */
export function uploadsFromEnv(env: Env): { dir: string; maxBytes: number } {
  const raw = env.CMS_MAX_UPLOAD_MB?.trim() || '64'
  const megabytes = Number(raw)
  if (!/^\d+(\.\d+)?$/.test(raw) || megabytes <= 0 || megabytes > 10_240) {
    throw new Error(
      `CMS_MAX_UPLOAD_MB must be a number of megabytes above 0, up to 10240, not "${raw}"`,
    )
  }
  return {
    // Runtime data, not a build input: keep the bundler from tracing the whole project.
    dir: resolve(/* turbopackIgnore: true */ env.CMS_UPLOADS_DIR || DEFAULT_UPLOADS_DIR),
    maxBytes: Math.round(megabytes * 1024 * 1024),
  }
}

/** How the site reads who is asking, from its environment. */
export interface ProxySettings {
  /**
   * `CMS_TRUST_PROXY`: a proxy of the operator's own is in front. Its word is taken for the
   * site's own address, and for the visitor's in the one header that is named.
   */
  trustProxy: boolean
  /**
   * Where that proxy connects from, where `CMS_TRUST_PROXY` lists addresses and ranges instead
   * of saying yes; unset, this machine and private networks (`ProxyTrust` in the core).
   */
  trustedProxies?: string[]
  /** The header that proxy writes the visitor's address in, as typed (`CMS_ADDRESS_HEADER`). */
  addressHeader: string | undefined
  /** The proxy in front is `cms serve`, which starts each release with those two settings. */
  underServe: boolean
  /** What whoever starts the site must be told; empty when there is nothing to say. */
  notices: string[]
}

const YES = ['1', 'true']
const NO = ['0', 'false']

/**
 * Two settings, and no platform known by its name: a host that stands in front of a site is
 * a proxy like any other, with a header to name. (Vercel was read by its `VERCEL` variable
 * until 1.26.0. That variable travels in environment files to servers that are not Vercel,
 * where the header it switched on is a visitor's to write.)
 */
export function proxySettings(env: Env): ProxySettings {
  const typed = env.CMS_TRUST_PROXY?.trim() ?? ''
  const { trusted, ranges, unread } = trustFromSetting(typed)
  const trustProxy = trusted
  const addressHeader = env.CMS_ADDRESS_HEADER || undefined
  const notices = addressNotices(trustProxy, addressHeader)
  // A value that means yes to its writer and nothing to the site is the site running without
  // what it was told: said, not guessed at.
  if (unread.length > 0) {
    notices.unshift(
      trusted
        ? `CMS_TRUST_PROXY lists what isn’t an address or a range, and is not read for it: ${unread.join(', ').slice(0, 120)}.`
        : `CMS_TRUST_PROXY holds “${typed.slice(0, 20)}”, which is not read as yes or as addresses: the site trusts no proxy. Behind a proxy you run, write CMS_TRUST_PROXY=1, or the addresses and ranges it connects from.`,
    )
  }
  // Read for this one sentence, and for nothing the site does: a site that updated on
  // Vercel is told what changed where its start is logged, before a visitor finds out.
  if (env.VERCEL === '1' && !trustProxy) {
    notices.push(
      'VERCEL=1, and the site was told of no proxy. Since 1.26.0 Vercel is set up like any proxy and is no longer read by that variable: set CMS_TRUST_PROXY=1 and CMS_ADDRESS_HEADER=x-real-ip in the project’s environment variables: Vercel writes X-Real-IP itself, with the visitor’s address, on every request. Until then every visitor is counted as one and they share each rate limit, and an API key that is only good from some addresses is refused for its own holder. On a server of your own, take VERCEL out of the environment.',
    )
  }
  const underServe = Boolean(env.CMS_SUPERVISOR_URL && env.CMS_SUPERVISOR_TOKEN)
  return {
    trustProxy,
    ...(ranges ? { trustedProxies: ranges } : {}),
    addressHeader,
    underServe,
    notices,
  }
}

/**
 * `CMS_TRUST_PROXY` read: `1` or `true` trusts a proxy on this machine or a private network;
 * a list of addresses and ranges (`173.245.48.0/20, 2400:cb00::/32`) trusts those, and this
 * machine; `0`, `false` and nothing trust none. What isn't read is handed back to be said.
 */
function trustFromSetting(typed: string): {
  trusted: boolean
  ranges?: string[]
  unread: string[]
} {
  if (typed === '' || NO.includes(typed)) return { trusted: false, unread: [] }
  if (YES.includes(typed)) return { trusted: true, unread: [] }
  const entries = typed.split(/[\s,]+/).filter(Boolean)
  const ranges = entries.filter((entry) => parseRange(entry) !== null)
  const unread = entries.filter((entry) => parseRange(entry) === null)
  if (ranges.length === 0) return { trusted: false, unread: [typed] }
  return { trusted: true, ranges, unread }
}

const shared = globalThis as typeof globalThis & { __otwProxySettingsSaid?: boolean }

/**
 * Says what `proxySettings()` has to say, once for the process: Next.js compiles a site's
 * routes separately, and each copy of this file boots a kernel of its own.
 */
export function sayProxySettings(env: Env = process.env, say = console.error): void {
  if (shared.__otwProxySettingsSaid) return
  shared.__otwProxySettingsSaid = true
  for (const notice of proxySettings(env).notices) say(`[cms] ${notice}`)
}

/** For tests: lets the next `sayProxySettings()` speak again. */
export function forgetProxySettingsSaid(): void {
  shared.__otwProxySettingsSaid = false
}
