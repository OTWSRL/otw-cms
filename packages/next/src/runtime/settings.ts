import { resolve } from 'node:path'
import { addressNotices, type Env } from '@otwdesign/core'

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
  /** `CMS_TRUST_PROXY`: a proxy of the operator's own is in front. */
  trustProxy: boolean
  /** Whether a visitor's address is what a proxy says: behind that proxy, or on Vercel. */
  addressFromProxy: boolean
  /**
   * That proxy is Vercel itself, and the header its own: believed where nobody noted how a
   * request arrived, and not at all from a request that arrived straight from the internet,
   * which on Vercel none does.
   */
  addressFromPlatform: boolean
  /** The header that proxy writes the address in, as typed; Vercel's own on Vercel. */
  addressHeader: string | undefined
  /**
   * `CMS_DIRECT`: the operator's word that nothing stands in front of the site, so a
   * connection from this machine or a private network is the caller's own. Never with a proxy.
   */
  direct: boolean
  /**
   * The proxy in front is `cms serve`, which was told that nothing stands in front of it
   * (`CMS_DIRECT` in its environment, handed on to each release): its word for a caller on
   * this machine or a private network is good.
   */
  nearFromProxy: boolean
  /** What whoever starts the site must be told; empty when there is nothing to say. */
  notices: string[]
}

const YES = ['1', 'true']
const NO = ['0', 'false']

export function proxySettings(env: Env): ProxySettings {
  const typed = env.CMS_TRUST_PROXY?.trim() ?? ''
  const trustProxy = YES.includes(typed)
  // Vercel is a proxy in front of every request, and writes the visitor's address itself, in
  // X-Forwarded-For, whatever the visitor sent. An environment file pulled from Vercel says
  // VERCEL=1 too, with VERCEL_ENV=development: on a machine that isn't Vercel that header is
  // the visitor's to write, so it isn't read there.
  const pulled = env.VERCEL === '1' && env.VERCEL_ENV === 'development'
  const onVercel = env.VERCEL === '1' && !pulled
  const addressFromProxy = trustProxy || onVercel
  const addressHeader = env.CMS_ADDRESS_HEADER || (onVercel ? 'x-forwarded-for' : undefined)
  // The header is Vercel's word only while nobody said otherwise.
  const addressFromPlatform = onVercel && !trustProxy && !env.CMS_ADDRESS_HEADER
  const notices = addressNotices(addressFromProxy, addressHeader)
  // A value that means yes to its writer and nothing to the site is the site running without
  // what it was told: said, not guessed at.
  if (typed !== '' && !trustProxy && !NO.includes(typed)) {
    notices.unshift(
      `CMS_TRUST_PROXY holds “${typed.slice(0, 20)}”, which is not read as yes: the site trusts no proxy. Behind a proxy you run, write CMS_TRUST_PROXY=1.`,
    )
  }
  const typedDirect = env.CMS_DIRECT?.trim() ?? ''
  const saidDirect = YES.includes(typedDirect)
  if (typedDirect !== '' && !saidDirect && !NO.includes(typedDirect)) {
    notices.unshift(
      `CMS_DIRECT holds “${typedDirect.slice(0, 20)}”, which is not read as yes: the site was not told that nothing stands in front of it. Where that is so, write CMS_DIRECT=1.`,
    )
  }
  // `cms serve` starts each release with CMS_TRUST_PROXY=1 for its own proxy, and with
  // CMS_DIRECT=1 where it was itself told that nothing stands in front of it.
  const underServe = Boolean(env.CMS_SUPERVISOR_URL && env.CMS_SUPERVISOR_TOKEN)
  const nearFromProxy = saidDirect && trustProxy && underServe
  if (saidDirect && addressFromProxy && !nearFromProxy) {
    // Two answers to one question. The proxy is the one a wrong guess costs less with.
    notices.push(
      `CMS_DIRECT says nothing stands in front of the site, and ${trustProxy ? 'CMS_TRUST_PROXY says a proxy of yours does' : 'Vercel does'}: the proxy is believed. Take CMS_DIRECT out.`,
    )
  }
  const direct = saidDirect && !addressFromProxy
  if (direct) {
    // The operator's word against what requests may show: said back at every start.
    notices.push(
      'CMS_DIRECT=1: the site takes it that nothing stands in front of it, so a request from this machine or a private network is its caller’s own, for an API key’s list of addresses too. That holds only with no proxy, load balancer, tunnel or container’s published port passing requests on. Behind any of those, take CMS_DIRECT out; behind a proxy of yours, set CMS_TRUST_PROXY=1 and CMS_ADDRESS_HEADER.',
    )
  }
  if (pulled) {
    notices.unshift(
      'VERCEL=1 with VERCEL_ENV=development is an environment brought from Vercel, not Vercel: the site doesn’t read Vercel’s X-Forwarded-For here. (On a server of your own, take VERCEL out of the environment: with VERCEL_ENV=production it would be read from every request that doesn’t arrive straight from the internet, such as one a proxy of yours passes on.)',
    )
  }
  return {
    trustProxy,
    addressFromProxy,
    addressFromPlatform,
    addressHeader,
    direct,
    nearFromProxy,
    notices,
  }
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
