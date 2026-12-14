// Plain JavaScript: Node loads next.config before anything is compiled, and once installed from
// npm this file sits in node_modules, where Node won't strip TypeScript.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/** The CMS's own packages ship TypeScript source, so Next compiles them like app code. */
export const CORE_PACKAGES = [
  '@otwdesign/sdk',
  '@otwdesign/core',
  '@otwdesign/admin-ui',
  '@otwdesign/next',
]

/**
 * @param {string} file
 * @returns {string[]}
 */
function installedPlugins(file) {
  const config = JSON.parse(readFileSync(file, 'utf8'))
  const plugins = config?.plugins
  if (!Array.isArray(plugins) || !plugins.every((name) => typeof name === 'string')) {
    throw new Error(`${file}: "plugins" must be a list of package names`)
  }
  return plugins
}

/**
 * @param {readonly string[] | undefined} current
 * @param {readonly string[]} added
 */
const merge = (current, added) => [...new Set([...(current ?? []), ...added])]

/**
 * The Next.js settings a CMS site needs, merged into the site's own. With `CMS_STANDALONE=1`, as
 * the site's Dockerfile builds, Next.js writes a standalone server: only the files the site runs
 * on, for a small image.
 *
 * @param {import('next').NextConfig} [nextConfig]
 * @param {{ config?: string, env?: Record<string, string | undefined> }} [options] where
 *   cms.config.json is, from the working directory, and the environment to read
 * @returns {import('next').NextConfig}
 */
export function withCms(nextConfig = {}, { config = 'cms.config.json', env = process.env } = {}) {
  const plugins = installedPlugins(resolve(process.cwd(), config))
  const standalone = ['1', 'true'].includes(env.CMS_STANDALONE ?? '')
  return {
    ...(standalone ? { output: 'standalone' } : {}),
    ...nextConfig,
    // Installed plugins ship TypeScript source too.
    transpilePackages: merge(nextConfig.transpilePackages, [...CORE_PACKAGES, ...plugins]),
    // PGlite loads its WebAssembly from its own package directory at runtime.
    serverExternalPackages: merge(nextConfig.serverExternalPackages, ['@electric-sql/pglite']),
    experimental: {
      ...nextConfig.experimental,
      // forbidden() answers admin pages a user may not open with a real 403.
      authInterrupts: true,
    },
    // Says how this build was made, so a start can tell an operator who changed the setting
    // since that it's read here, when the site is built (`framesBuiltAs()` in the runtime).
    env: { ...nextConfig.env, CMS_FRAMES_AT_BUILD: env.CMS_FRAMES === 'any' ? 'any' : 'own' },
    // No other origin shows the site's pages inside a frame of its own, where a click can be
    // led: a sibling address would carry a signed-in visitor's cookies into it. The account's
    // pages, with their sign-in forms, are framed by nobody; the admin and every other page
    // by the site itself. A site meant to be embedded elsewhere says `CMS_FRAMES=any`, which
    // frees its pages and never the account or the admin.
    //
    // The order is the meaning: for one header, the last rule that names a page wins. The rule
    // for every page is first, so a site's own header for its pages replaces it; the account's
    // and the admin's are last, so nothing a site sets for every page loosens them.
    async headers() {
      const own = (await nextConfig.headers?.()) ?? []
      return [...(env.CMS_FRAMES === 'any' ? [] : [EVERY_PAGE]), ...own, ...NEVER_LOOSENED]
    },
  }
}

const never = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
]
const itself = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
]

/**
 * Every page, by the site itself only. It is X-Frame-Options alone: a rule here replaces a
 * header of the same name that a route or the site's own configuration set, and a
 * Content-Security-Policy is where an upload says nothing in it may run and where a site keeps
 * its own policy. The API and the uploads are routes that answer for themselves, with headers
 * of their own, and are left to.
 */
const EVERY_PAGE = {
  source: '/((?!api/|uploads/).*)',
  headers: [{ key: 'X-Frame-Options', value: 'SAMEORIGIN' }],
}

/**
 * A word as an address may spell it: each letter as itself or as its code (`%61` for `a`, the
 * code's own letters in either case). Next.js matches a rule against the address as it was
 * written and hands the site's route the same address decoded, so `/%61ccount` is the account's
 * page: the rule has to name every spelling the route reads as the word.
 *
 * @param {string} word lower-case letters
 */
const spelled = (word) =>
  [...word]
    .map((letter) => {
      const code = letter.charCodeAt(0).toString(16)
      return `(?:${letter}|%${code.replace(/[a-f]/g, (digit) => `[${digit}${digit.toUpperCase()}]`)})`
    })
    .join('')

/** The account's pages, which the site's catch-all route serves. */
const ACCOUNT = `/:cmsAccount(${spelled('account')})`

/** The account and the admin: after everything else, so their rules are the ones that hold. */
const NEVER_LOOSENED = [
  { source: ACCOUNT, headers: never },
  { source: `${ACCOUNT}/:path*`, headers: never },
  // The admin is a folder of its own, which Next.js matches as written: no other spelling
  // reaches it.
  { source: '/admin', headers: itself },
  { source: '/admin/:path*', headers: itself },
]

/** Which pages no other site may put in a frame. */
export const FRAME_RULES = [EVERY_PAGE, ...NEVER_LOOSENED]
