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
  sayFramesIsGone(env)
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
    // led: a sibling address would carry a signed-in visitor's cookies into it. These headers
    // are the outer layer. What acts refuses a framed click itself (`sentFromFrame()` in the
    // core), since a site's own proxy writes its headers after these, and a page reached by a
    // client-side link asked for no document.
    //
    // The order is the meaning: for one header, the last rule that names an address wins.
    // The site's own come first and the CMS's after them, so a site's X-Frame-Options never
    // loosens the CMS's; where a site asks for DENY, the stricter, its rule is put again at
    // the end and stands. A site that wants one of its pages shown elsewhere gives that page a
    // Content-Security-Policy with frame-ancestors, which browsers follow in place of
    // X-Frame-Options and which no rule here touches outside the account and the admin.
    async headers() {
      const own = (await nextConfig.headers?.()) ?? []
      return [...own.map(sameNames), ...FRAME_RULES, ...own.flatMap(deniedAgain)]
    },
  }
}

/** The two headers the CMS sets, as it writes their names. */
const FRAME_HEADERS = new Set(['x-frame-options', 'content-security-policy'])
const isFrameHeader = (header) =>
  typeof header?.key === 'string' && FRAME_HEADERS.has(header.key.toLowerCase())

/**
 * A site's rule with those two names written as the CMS writes them: Next.js takes two
 * spellings of one name for two headers, and which of them a browser then gets doesn't follow
 * the order of the rules. No other name is touched (a name may hold a part of the address,
 * `X-Post-:postId`, which is read by its letters), and a rule that isn't one is handed on as
 * it is, for Next.js to name what is wrong with it.
 *
 * @template T
 * @param {T} rule
 * @returns {T}
 */
function sameNames(rule) {
  if (!Array.isArray(rule?.headers) || !rule.headers.some(isFrameHeader)) return rule
  return {
    ...rule,
    headers: rule.headers.map((header) =>
      isFrameHeader(header) ? { ...header, key: header.key.toLowerCase() } : header,
    ),
  }
}

/**
 * A site's own `X-Frame-Options: DENY`, to stand after the CMS's rules: the one value that
 * is stricter than theirs. Any other value of a site's is replaced by them.
 */
function deniedAgain(rule) {
  if (!Array.isArray(rule?.headers)) return []
  const denied = rule.headers.filter(
    (header) =>
      isFrameHeader(header) &&
      header.key.toLowerCase() === 'x-frame-options' &&
      typeof header.value === 'string' &&
      header.value.trim().toUpperCase() === 'DENY',
  )
  if (denied.length === 0) return []
  return [{ ...rule, headers: [{ key: 'x-frame-options', value: 'DENY' }] }]
}

let saidFrames = false

/**
 * 1.25.0 read `CMS_FRAMES=any` to take the frame rule off a site's pages. With one page that
 * may be framed, its links lead to every other page inside the same frame, the account's
 * included, and no list of addresses holds that back; so the switch is gone, and a site names
 * the pages it frees and the sites it frees them for in its own headers. Said where it's set.
 *
 * @param {Record<string, string | undefined>} env
 */
function sayFramesIsGone(env) {
  if (saidFrames || !env.CMS_FRAMES) return
  saidFrames = true
  console.warn(
    '[cms] CMS_FRAMES is no longer read, and other sites can’t show this site’s pages in a frame. To let one show some of them, give those pages a Content-Security-Policy with frame-ancestors in next.config’s headers() (see Hosting › Reverse proxy › Frames).',
  )
}

const never = [
  { key: 'content-security-policy', value: "frame-ancestors 'none'" },
  { key: 'x-frame-options', value: 'DENY' },
]
const itself = [
  { key: 'content-security-policy', value: "frame-ancestors 'self'" },
  { key: 'x-frame-options', value: 'SAMEORIGIN' },
]

/**
 * Every answer, by the site itself only. No address is left out: whatever is left out is a
 * page somewhere (an address under /api/ that isn't the API is the site's own not-found page),
 * and one page that may be framed is a way to all the others. It is X-Frame-Options alone: a
 * rule here replaces a header of the same name set anywhere else, and a
 * Content-Security-Policy is where an upload says nothing in it may run and where a site keeps
 * its own policy.
 */
const EVERY_PAGE = {
  source: '/:path*',
  headers: [{ key: 'x-frame-options', value: 'SAMEORIGIN' }],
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

/**
 * The account and the admin, after the rule for every answer: the account's pages are framed by
 * nobody, the admin by itself. Their policy replaces a site's own on those addresses.
 */
const NEVER_LOOSENED = [
  { source: ACCOUNT, headers: never },
  { source: `${ACCOUNT}/:path*`, headers: never },
  // The admin is a folder of its own, which Next.js matches as written: no other spelling
  // reaches it.
  { source: '/admin', headers: itself },
  { source: '/admin/:path*', headers: itself },
]

/** Who may put which answer in a frame: `withCms()` adds these after the site's own headers. */
export const FRAME_RULES = [EVERY_PAGE, ...NEVER_LOOSENED]
