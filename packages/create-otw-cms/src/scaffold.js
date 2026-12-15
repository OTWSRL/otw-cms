// Plain JavaScript: `npm create otw-cms` runs this straight from the registry, before anything
// that could compile TypeScript is installed.
import { execFileSync } from 'node:child_process'
import { cp, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))
export const TEMPLATE = resolve(HERE, '../template')

/** @typedef {'pnpm' | 'npm' | 'yarn' | 'bun'} PackageManager */

/**
 * The CMS's packages, released together with this scaffolder under one version. The `cms` command
 * (`@otwdesign/cli`) is among what a site runs on, not a development tool: a server installed
 * without development dependencies starts, migrates and updates the site with it.
 */
const CORE = ['@otwdesign/next', '@otwdesign/sdk', '@otwdesign/admin-ui', '@otwdesign/cli']

/** Versions of what a site needs besides the CMS, tested with this release. */
const THIRD_PARTY = {
  '@electric-sql/pglite': '^0.5.13',
  // The CMS records requests with it. Listed here too so pnpm gives the site and the CMS one
  // drizzle-orm: drizzle has an optional peer dependency on it.
  '@opentelemetry/api': '~1.9.0',
  'drizzle-orm': '^0.45.4',
  next: '^16.4.6',
  react: '^19.3.1',
  'react-dom': '^19.3.1',
}
const THIRD_PARTY_DEV = {
  '@types/node': '^24.0.0',
  '@types/react': '^19.3.0',
  '@types/react-dom': '^19.2.0',
  typescript: '~6.0.3',
}

/**
 * A short name such as `lms` means the first-party `@otwdesign/plugin-lms`; anything else is a
 * package name.
 *
 * @param {string} name
 */
export function pluginPackage(name) {
  return name.startsWith('@') || name.includes('/') ? name : `@otwdesign/plugin-${name}`
}

// npm's rules for new package names; they end up in package.json and generated source.
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/

/** @param {string} dir */
export function siteName(dir) {
  const name = basename(resolve(dir))
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+/, '')
  if (!PACKAGE_NAME.test(name)) throw new Error(`Can't make a package name from "${dir}"`)
  return name
}

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

/**
 * @typedef {(command: string, args: string[], options: { cwd: string }) => string} Run
 */

/** @type {Run} */
const runCommand = (command, args, { cwd }) =>
  execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/**
 * A plugin's newest published version, from `npm view` in `cwd`, so the person's .npmrc applies:
 * a private registry, or a token for a paid plugin. Plugins release apart from the CMS, so a
 * site can't assume they share its version.
 *
 * @param {string} pkg
 * @param {{ cwd?: string, run?: Run }} [options]
 * @returns {string}
 */
export function latestVersion(pkg, { cwd = process.cwd(), run = runCommand } = {}) {
  let output
  try {
    output = run('npm', ['view', pkg, 'version'], { cwd })
  } catch (error) {
    const stderr = /** @type {{ stderr?: unknown }} */ (error).stderr
    const reason =
      String(stderr ?? '')
        .split('\n')
        .find((line) => line.trim()) ?? (error instanceof Error ? error.message : String(error))
    throw new Error(`Can't find ${pkg} on npm: ${reason.trim()}`, { cause: error })
  }
  const version = output.trim().split('\n').pop()?.trim() ?? ''
  if (!VERSION.test(version)) {
    throw new Error(`npm view ${pkg} version printed "${output.trim()}", not a version`)
  }
  return version
}

/** The package manager that ran us, from npm_config_user_agent (`pnpm/10.5.2 npm/? node/…`). */
export function detectPackageManager(userAgent = process.env.npm_config_user_agent ?? '') {
  const name = userAgent.split('/')[0] ?? ''
  return /** @type {PackageManager} */ (['pnpm', 'yarn', 'bun'].includes(name) ? name : 'npm')
}

/**
 * Its version, from the same place: `10.5.2` of `pnpm/10.5.2 npm/? node/…`. `undefined` where
 * that says none that reads as a version.
 */
export function detectPackageManagerVersion(userAgent = process.env.npm_config_user_agent ?? '') {
  return /^[a-z]+\/(\d+\.\d+\.\d+)(?:\s|$)/.exec(userAgent)?.[1]
}

/**
 * The command, as the site's files start it and as a person types it: through the site's own
 * launcher, `cms.mjs`, which names the command's place in the site's `node_modules` and looks
 * nowhere else. Never by a name. The name `cms` on npm is someone else's package, and whatever
 * looks a command up by name finds that one where the site's own isn't: npx and bunx download
 * it or run it from their cache, and npx goes up the folders above a site to find one.
 */
export const CMS = 'node cms.mjs'

/** Each package manager's commands. */
const COMMANDS = {
  pnpm: {
    run: 'pnpm',
    ciInstall: 'corepack enable && pnpm install --frozen-lockfile',
  },
  npm: {
    run: 'npm run',
    ciInstall: 'npm ci',
  },
  // Yarn 1, which a Node image has and which most sites made with `yarn create` use. Its
  // flag for "the lockfile as it is, or fail"; `--immutable` it ignores, and installs anyway.
  yarn: {
    run: 'yarn',
    ciInstall: 'yarn install --frozen-lockfile',
  },
  bun: {
    run: 'bun run',
    ciInstall: 'npm install --global bun && bun install --frozen-lockfile',
  },
}

/**
 * A Dockerfile command in exec form, `["node", "cms.mjs", "migrate"]`, so arguments given to
 * `docker run` are appended.
 *
 * @param {readonly string[]} words
 */
const execForm = (words) => `[${words.map((word) => JSON.stringify(word)).join(', ')}]`

/** `{{run}}`-style placeholders in the template's text files. */
const PLACEHOLDER_FILES = ['README.md', '.github/workflows/cms-update.yml', 'Dockerfile']

/**
 * Where each CMS package lives in a checkout of the CMS, for `--link`: the site uses the
 * checkout's packages instead of the registry's, to try unreleased changes.
 *
 * @param {string} repo
 * @returns {Promise<Record<string, string>>}
 */
async function workspacePackages(repo) {
  /** @type {Record<string, string>} */
  const found = {}
  for (const group of ['packages', 'plugins']) {
    for (const dir of await readdir(join(repo, group))) {
      const manifest = await readFile(join(repo, group, dir, 'package.json'), 'utf8').catch(
        () => null,
      )
      if (manifest) found[JSON.parse(manifest).name] = join(repo, group, dir)
    }
  }
  return found
}

/**
 * Turbopack resolves only files under its root, so a site using a checkout's packages needs a
 * root above both. Only for `--link`: installed packages are inside the site.
 *
 * @param {string} target
 * @param {string} repo
 */
async function linkTurbopackRoot(target, repo) {
  const a = target.split(sep)
  const b = repo.split(sep)
  let shared = 0
  while (shared < a.length && a[shared] === b[shared]) shared++
  const root = a.slice(0, shared).join(sep) || sep
  const config = `import { withCms } from '@otwdesign/next/config'

// Linked to a checkout of the CMS (create-otw-cms --link), so Turbopack's root must hold both.
const root = ${JSON.stringify(root)}

export default withCms({ turbopack: { root }, outputFileTracingRoot: root })
`
  await writeFile(join(target, 'next.config.ts'), config)
}

/**
 * @param {{
 *   name: string
 *   version: string
 *   plugins: string[]
 *   pluginVersions: Record<string, string>
 *   link?: Record<string, string>
 *   target: string
 *   pinned?: string
 * }} input `pinned` is the package manager to record, as `pnpm@10.5.2`.
 */
function packageJson({ name, version, plugins, pluginVersions, link, target, pinned }) {
  /**
   * The CMS's packages at this release; plugins at their own newest version.
   *
   * @param {string} pkg
   */
  const spec = (pkg) => {
    if (!link) return `^${pluginVersions[pkg] ?? version}`
    if (!link[pkg]) throw new Error(`${pkg} is not in the linked checkout`)
    return `link:${relative(target, link[pkg])}`
  }
  const sorted = (/** @type {Record<string, string>} */ deps) =>
    Object.fromEntries(Object.entries(deps).sort(([a], [b]) => a.localeCompare(b)))
  return {
    name,
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: {
      dev: `${CMS} generate && next dev`,
      build: `${CMS} generate && next build`,
      // For several instances or serverless: migrate before the new version takes traffic.
      'build:deploy': `${CMS} generate && ${CMS} migrate --no-backup && next build`,
      start: 'next start',
      typecheck: `${CMS} generate && next typegen && tsc --noEmit`,
    },
    dependencies: sorted({
      ...Object.fromEntries([...CORE, ...plugins].map((pkg) => [pkg, spec(pkg)])),
      ...THIRD_PARTY,
    }),
    devDependencies: sorted(THIRD_PARTY_DEV),
    // The pnpm that made the site and its lockfile. The Dockerfile enables Corepack, which
    // reads this: without it, the image installs with whatever pnpm is newest that day, and
    // a later one has refused the lockfile's packages their build steps.
    ...(pinned ? { packageManager: pinned } : {}),
  }
}

/**
 * Writes a new site into `target`, which must be empty or missing.
 *
 * @param {{
 *   target: string
 *   version: string
 *   plugins?: string[]
 *   packageManager?: PackageManager
 *   packageManagerVersion?: string
 *   link?: string
 *   resolveVersion?: (pkg: string) => string | Promise<string>
 * }} options `resolveVersion` gives a plugin's newest version: `npm view` unless a test says.
 */
export async function scaffold({
  target,
  version,
  plugins = [],
  packageManager = 'npm',
  packageManagerVersion,
  link,
  resolveVersion = (pkg) => latestVersion(pkg),
}) {
  const existing = await readdir(target).catch(() => [])
  if (existing.length > 0) throw new Error(`${target} is not empty`)
  const name = siteName(target)
  const packages = plugins.map(pluginPackage)
  const invalid = packages.find((pkg) => !PACKAGE_NAME.test(pkg))
  if (invalid) throw new Error(`Invalid plugin package name: ${invalid}`)
  // Before anything is written, so a plugin npm doesn't know leaves no half-made site behind.
  // A linked checkout brings its own plugins.
  /** @type {Record<string, string>} */
  const pluginVersions = {}
  if (!link) {
    for (const pkg of packages) pluginVersions[pkg] = await resolveVersion(pkg)
  }

  await mkdir(target, { recursive: true })
  await cp(TEMPLATE, target, { recursive: true })
  // npm drops .gitignore from published packages, so the template ships it under another name.
  await rename(join(target, 'gitignore'), join(target, '.gitignore'))

  // The version that made the site, where it said one that is only a version.
  const madeWith =
    packageManagerVersion && /^\d+\.\d+\.\d+$/.test(packageManagerVersion)
      ? packageManagerVersion
      : undefined
  // Yarn from 2 on is another program: it comes through corepack, by the version package.json
  // names, and its flag for "the lockfile as it is, or fail" is its own.
  const modernYarn =
    packageManager === 'yarn' && madeWith !== undefined && !madeWith.startsWith('1.')
  const commands = modernYarn
    ? { run: 'yarn', ciInstall: 'corepack enable && yarn install --immutable' }
    : COMMANDS[packageManager]
  for (const file of PLACEHOLDER_FILES) {
    const path = join(target, file)
    await writeFile(
      path,
      (await readFile(path, 'utf8'))
        .replaceAll('{{name}}', name)
        .replaceAll('{{run}}', commands.run)
        .replaceAll('{{cms}}', CMS)
        .replaceAll('{{ci_install}}', commands.ciInstall)
        .replaceAll('{{docker_migrate}}', execForm([...CMS.split(' '), 'migrate'])),
    )
  }
  const linked = link ? await workspacePackages(resolve(link)) : undefined
  if (link) await linkTurbopackRoot(resolve(target), resolve(link))
  const manifest = packageJson({
    name,
    version,
    plugins: packages,
    pluginVersions,
    link: linked,
    target: resolve(target),
    // For the managers an image gets through corepack, which reads this to pick the version.
    pinned:
      madeWith && (packageManager === 'pnpm' || modernYarn)
        ? `${packageManager}@${madeWith}`
        : undefined,
  })
  await writeFile(join(target, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  await writeFile(
    join(target, 'cms.config.json'),
    `${JSON.stringify({ plugins: packages }, null, 2)}\n`,
  )
  return { name, commands }
}
