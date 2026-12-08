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
    // No other origin shows the site's pages inside a frame of its own, where a click can be
    // led: a sibling address would carry a signed-in visitor's cookies into it. The account's
    // pages, with their sign-in forms, are framed by nobody; the admin and every other page
    // by the site itself. A site meant to be embedded elsewhere says `CMS_FRAMES=any`, which
    // frees its pages and never the account or the admin.
    async headers() {
      const own = (await nextConfig.headers?.()) ?? []
      const rules =
        env.CMS_FRAMES === 'any' ? FRAME_RULES.filter((rule) => rule !== EVERY_PAGE) : FRAME_RULES
      return [...own, ...rules]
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

/** Every page: first in the list, so the rules after it win for their own pages. */
const EVERY_PAGE = { source: '/:path*', headers: itself }

/** Which pages no other site may put in a frame. */
export const FRAME_RULES = [
  EVERY_PAGE,
  { source: '/account', headers: never },
  { source: '/account/:path*', headers: never },
  { source: '/admin', headers: itself },
  { source: '/admin/:path*', headers: itself },
]
