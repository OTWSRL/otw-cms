import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, lstat, mkdir, open, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { readBounded, SITE_FILE_MAX } from './read-bounded.ts'
import { promisify } from 'node:util'
import { isPackageName, type Brand } from '@otwdesign/core'
import semver from 'semver'
import { isManaged, MARKER } from './generate.ts'
import {
  COMMAND_PATH,
  hasOwnInstall,
  LAUNCHER_FILE,
  launcherLines,
  pathToRunning,
} from './launcher.ts'
import { installFolders, launcherState, repairManifest, type Repairs } from './site-check.ts'

const run = promisify(execFile)

/** The CMS's own packages, released together under one version. `@otwdesign/next` sets it. */
export const CORE_PACKAGES = [
  '@otwdesign/next',
  '@otwdesign/cli',
  '@otwdesign/core',
  '@otwdesign/sdk',
  '@otwdesign/admin-ui',
  '@otwdesign/testing',
] as const
const CORE_VERSION_FROM = '@otwdesign/next'
/** Plugins declare the core they work with as a peer dependency on one of these. */
const COMPATIBILITY_PEERS = ['@otwdesign/sdk', '@otwdesign/next']

/** The parts of npm's package metadata this reads: each version's peer dependencies. */
export interface Packument {
  name: string
  versions: Record<string, { version: string; peerDependencies?: Record<string, string> }>
}

/** A package npm couldn't look up, with its reason (not found, no access, offline). */
export interface Unreachable {
  name: string
  error: string
}

export type FetchVersions = (name: string, installed: string) => Promise<Packument>

type Runner = (
  file: string,
  args: string[],
  options: { cwd: string; timeout: number; killSignal: NodeJS.Signals },
) => Promise<{ stdout: string }>

/**
 * How long one lookup may take. npm's own timeouts and retries wait about sixteen minutes for
 * a registry that takes the connection and never answers, and a check holds the one job slot
 * that Update and Roll back need: past this, npm is ended and the package is unreachable.
 */
export const VIEW_TIMEOUT_MS = 60_000

type ViewEntry = Packument['versions'][string]

function npmError(error: unknown): string {
  const stdout = (error as { stdout?: string }).stdout ?? ''
  try {
    const summary = (JSON.parse(stdout) as { error?: { summary?: string } }).error?.summary
    if (summary) return summary
  } catch {
    // Not npm's JSON: fall back to the process error.
  }
  return error instanceof Error ? (error.message.split('\n')[0] ?? error.message) : String(error)
}

/**
 * Asks npm from the site's directory, so `.npmrc` applies: the registry, scoped registries for
 * private and paid plugins, and their tokens. npm ships with Node, and pnpm and Bun read the same
 * file.
 */
export function npmView(
  root: string,
  runner: Runner = run,
  timeoutMs = VIEW_TIMEOUT_MS,
): FetchVersions {
  return async (name, installed) => {
    // Every stable version, or from a prerelease on, to include its later prereleases. Not `*`:
    // npm resolves that to the latest version alone.
    const range = semver.prerelease(installed) ? `>=${installed}` : '>=0.0.0'
    let stdout: string
    try {
      ;({ stdout } = await runner(
        'npm',
        ['view', `${name}@${range}`, 'version', 'peerDependencies', '--json'],
        { cwd: root, timeout: timeoutMs, killSignal: 'SIGKILL' },
      ))
    } catch (error) {
      if ((error as { killed?: boolean }).killed) {
        throw new Error(
          `npm didn’t answer in ${timeoutMs / 1000} seconds: the registry may be down or unreachable from the server.`,
          { cause: error },
        )
      }
      throw new Error(npmError(error), { cause: error })
    }
    if (!stdout.trim()) return { name, versions: {} }
    // One matching version comes back alone, several as a list; a version without peer
    // dependencies comes back as just its version string.
    const parsed = JSON.parse(stdout) as ViewEntry | string | (ViewEntry | string)[]
    const entries = (Array.isArray(parsed) ? parsed : [parsed]).map((entry) =>
      typeof entry === 'string' ? { version: entry } : entry,
    )
    return { name, versions: Object.fromEntries(entries.map((entry) => [entry.version, entry])) }
  }
}

export interface SitePackages {
  /** Name to the spec in package.json, such as `^0.1.0`. */
  specs: Record<string, string>
  /** Name to the version installed in node_modules. */
  installed: Record<string, string>
  /** Name to the installed version's peer dependencies, read from node_modules. */
  peers: Record<string, Record<string, string>>
  /** Plugin package names, from cms.config.json. */
  plugins: readonly string[]
}

export interface PluginReport {
  name: string
  from: string
  /** `null` when it stays on the installed version. */
  to: string | null
  /** The newest version published, whether or not it can be used. */
  latest: string | null
  /** Whether the version it ends on declares support for the target core. */
  compatible: 'yes' | 'unknown' | 'no'
  /** Why it isn't going to `latest`, when it isn't. */
  note?: string
}

export interface UpdatePlan {
  core: { from: string; to: string } | null
  /**
   * Every package.json change, core and plugins. An empty `from` adds a plugin to the site (and
   * to cms.config.json), an empty `to` removes one.
   */
  changes: { name: string; from: string; to: string }[]
  /** The plugins this update looked at. */
  plugins: PluginReport[]
  /** Reasons the update would leave the site worse off; `--force` ignores them. */
  blockers: string[]
  /** Worth knowing, but no reason to stop. */
  warnings: string[]
  /** Packages that can't be updated from a registry, such as `workspace:` links. */
  linked: string[]
}

export interface UpdateScope {
  /** Allow a new major version of core. */
  major?: boolean
  /** Only these packages (from `resolveTargets`). Core packages move together. */
  only?: readonly string[]
  /** Leave core where it is. */
  pluginsOnly?: boolean
  /** Patch releases only (`~` of what's installed), for automatic updates. */
  patchOnly?: boolean
}

const INCLUDE_PRERELEASE = { includePrerelease: true }

/** Installed from a workspace, a folder or git: the registry has nothing to offer for it. */
export function isLinked(spec: string): boolean {
  return /^(workspace|file|link|git\+|github):/.test(spec) || spec.includes('/')
}

export function isCore(name: string): boolean {
  return (CORE_PACKAGES as readonly string[]).includes(name)
}

/** Stable releases, or prereleases too when the installed version is one. */
function candidates(packument: Packument, installed: string): string[] {
  const allowPrerelease = semver.prerelease(installed) !== null
  return Object.keys(packument.versions).filter(
    (version) => semver.valid(version) && (allowPrerelease || !semver.prerelease(version)),
  )
}

function coreSupport(
  peers: Readonly<Record<string, string>>,
  core: string,
): PluginReport['compatible'] {
  const range = COMPATIBILITY_PEERS.map((name) => peers[name]).find(Boolean)
  if (!range) return 'unknown'
  return semver.satisfies(core, range, INCLUDE_PRERELEASE) ? 'yes' : 'no'
}

/** `commerce` for `@otwdesign/plugin-commerce`, `forum` for `@acme/forum`, `core` for the CMS's own packages. */
export function resolveTargets(site: SitePackages, names: readonly string[]): string[] {
  return names.map((name) => {
    if (name === 'core') return CORE_VERSION_FROM
    if (site.plugins.includes(name) || (isCore(name) && name in site.specs)) return name
    const firstParty = `@otwdesign/plugin-${name}`
    if (site.plugins.includes(firstParty)) return firstParty
    // `forum` for `@acme/forum`, when only one installed plugin is called that.
    const unscoped = site.plugins.filter((plugin) => plugin.split('/').at(-1) === name)
    if (unscoped.length === 1) return unscoped[0]!
    if (unscoped.length > 1) {
      throw new Error(`${name} could be ${unscoped.join(' or ')}; use the full package name.`)
    }
    throw new Error(
      `${name} is not an installed plugin or a CMS package. Installed plugins: ${site.plugins.join(', ') || 'none'}.`,
    )
  })
}

function planCore(
  site: SitePackages,
  packuments: Readonly<Record<string, Packument | Unreachable>>,
  { major = false, patchOnly = false }: UpdateScope,
): { core: UpdatePlan['core']; changes: UpdatePlan['changes']; blockers: string[] } {
  const from = site.installed[CORE_VERSION_FROM]!
  const doc = packuments[CORE_VERSION_FROM]
  if (!doc || 'error' in doc) {
    throw new Error(`Can't look up ${CORE_VERSION_FROM}: ${doc?.error ?? 'not fetched'}`)
  }
  const range = patchOnly ? `~${from}` : major ? '*' : `^${from}`
  const target = semver.maxSatisfying(candidates(doc, from), range)
  if (!target || !semver.gt(target, from)) return { core: null, changes: [], blockers: [] }
  const changes: UpdatePlan['changes'] = []
  const blockers: string[] = []
  for (const name of CORE_PACKAGES.filter((n) => n in site.specs && !isLinked(site.specs[n]!))) {
    const published = packuments[name]
    if (!published || 'error' in published || !published.versions[target]) {
      blockers.push(`${name} ${target} is not published, and core packages update together.`)
    } else {
      changes.push({ name, from: site.installed[name] ?? site.specs[name]!, to: target })
    }
  }
  return { core: { from, to: target }, changes, blockers }
}

/**
 * Picks core (the newest within the installed version's caret range, or any with `major`) and
 * the newest version of each plugin that supports it. Plugins that say nothing about core stay
 * within their own caret range, flagged unknown, as WordPress shows "Compatibility: Unknown".
 *
 * Then it settles what plugins need from each other: a plugin's peer dependency on another
 * plugin must hold for the versions chosen. When it doesn't, the plugin required is held back if
 * it can be, so the plugins that need it keep working; otherwise the one requiring it is. Versions
 * only ever go down while settling, back to what is installed at worst, so it always ends.
 */
export function planUpdate(
  site: SitePackages,
  packuments: Readonly<Record<string, Packument | Unreachable>>,
  scope: UpdateScope = {},
): UpdatePlan {
  const linked = Object.keys(site.specs).filter(
    (name) => isLinked(site.specs[name]!) && (isCore(name) || site.plugins.includes(name)),
  )
  const installed = (name: string) => {
    const version = site.installed[name]
    if (!version)
      throw new Error(`${name} is not installed; run your package manager's install first`)
    return version
  }
  const coreFrom = installed(CORE_VERSION_FROM)
  const coreInScope = scope.only ? scope.only.some(isCore) : !scope.pluginsOnly
  const pluginInScope = (name: string) => (scope.only ? scope.only.includes(name) : true)

  const coreMove =
    coreInScope && !linked.includes(CORE_VERSION_FROM)
      ? planCore(site, packuments, scope)
      : { core: null, changes: [], blockers: [] }
  const coreTo = coreMove.core?.to ?? coreFrom
  const blockers = [...coreMove.blockers]
  const warnings: string[] = []

  const peersOf = (name: string, version: string): Record<string, string> => {
    if (version === site.installed[name]) return site.peers[name] ?? {}
    const doc = packuments[name]
    return (doc && !('error' in doc) && doc.versions[version]?.peerDependencies) || {}
  }

  // Each plugin's usable versions, newest first; the installed one is always the last resort.
  const options = new Map<string, string[]>()
  const latest = new Map<string, string | null>()
  for (const name of site.plugins) {
    const from = installed(name)
    const doc = packuments[name]
    if (doc && 'error' in doc)
      warnings.push(`Couldn't check ${name}: ${doc.error}. It stays at ${from}.`)
    if (linked.includes(name) || !pluginInScope(name) || !doc || 'error' in doc) {
      options.set(name, [from])
      continue
    }
    const newer = candidates(doc, from)
      .filter(
        (version) =>
          semver.gt(version, from) && (!scope.patchOnly || semver.satisfies(version, `~${from}`)),
      )
      .sort(semver.rcompare)
    latest.set(name, newer[0] ?? null)
    const usable = newer.filter((version) => {
      const support = coreSupport(peersOf(name, version), coreTo)
      return support === 'yes' || (support === 'unknown' && semver.satisfies(version, `^${from}`))
    })
    options.set(name, [...usable, from])
  }

  const chosen = new Map([...options].map(([name, list]) => [name, list[0]!]))
  const notes = new Map<string, string>()
  const unresolved = new Set<string>()
  for (let changed = true; changed;) {
    changed = false
    for (const a of site.plugins) {
      const va = chosen.get(a)!
      for (const [b, range] of Object.entries(peersOf(a, va))) {
        const vb = chosen.get(b)
        const pair = `${a} ${b}`
        if (vb === undefined || unresolved.has(pair)) continue
        if (semver.satisfies(vb, range, INCLUDE_PRERELEASE)) continue
        const lowerB = options
          .get(b)!
          .find((v) => semver.lt(v, vb) && semver.satisfies(v, range, INCLUDE_PRERELEASE))
        if (lowerB) {
          chosen.set(b, lowerB)
          notes.set(b, `${a} ${va} needs ${b} ${range}`)
          changed = true
          continue
        }
        const lowerA = options.get(a)!.find((v) => {
          const needs = peersOf(a, v)[b]
          return semver.lt(v, va) && (!needs || semver.satisfies(vb, needs, INCLUDE_PRERELEASE))
        })
        if (lowerA) {
          chosen.set(a, lowerA)
          notes.set(a, `${latest.get(a) ?? va} needs ${b} ${range}, and ${b} stays at ${vb}`)
          changed = true
          break
        }
        // Even the installed versions disagree: the site is already like this.
        unresolved.add(pair)
        warnings.push(`${a} ${va} needs ${b} ${range}, but ${b} is ${vb}.`)
      }
    }
  }

  const plugins: PluginReport[] = []
  const changes = [...coreMove.changes]
  for (const name of site.plugins.filter((n) => !linked.includes(n) && pluginInScope(n))) {
    const from = installed(name)
    const version = chosen.get(name)!
    const newest = latest.get(name) ?? null
    const compatible = coreSupport(peersOf(name, version), coreTo)
    let note = notes.get(name)
    if (!note && newest && version !== newest) {
      note =
        coreSupport(peersOf(name, newest), coreTo) === 'no'
          ? `${newest} needs a different core than ${coreTo}`
          : `${newest} is a new major version that doesn't say which core it supports`
    }
    plugins.push({
      name,
      from,
      to: version === from ? null : version,
      latest: newest,
      compatible,
      ...(note ? { note } : {}),
    })
    if (version !== from) changes.push({ name, from, to: version })
    if (compatible === 'no' && coreMove.core) {
      blockers.push(
        `${name} ${version} doesn't support core ${coreTo}, and no newer version does yet; it would be switched off.`,
      )
    }
  }
  // Out of scope, but they must still work with the new core.
  if (coreMove.core) {
    for (const name of site.plugins.filter((n) => !pluginInScope(n) && !linked.includes(n))) {
      if (coreSupport(peersOf(name, installed(name)), coreTo) === 'no') {
        blockers.push(
          `${name} ${installed(name)} doesn't support core ${coreTo}; update it too, or it would be switched off.`,
        )
      }
    }
  }
  return { core: coreMove.core, changes, plugins, blockers, warnings, linked }
}

interface PackageJson {
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

/**
 * A package's own package.json as the site has it installed: in its `node_modules`, or in
 * those its command is installed in (`installFolders()`). No other folder above: what stands
 * there is not this site's.
 */
async function installedManifest(root: string, name: string): Promise<string | null> {
  for (const folder of await installFolders(root)) {
    const file = join(folder, 'node_modules', ...name.split('/'), 'package.json')
    const found = await readBounded(file).catch(() => null)
    if (found !== null) return found
  }
  return null
}

/** What `planUpdate` needs from the site: specs, installed versions and the plugin list. */
export async function readSitePackages(root: string): Promise<SitePackages> {
  const manifest = JSON.parse(await readBounded(join(root, 'package.json'))) as PackageJson
  const specs = { ...manifest.devDependencies, ...manifest.dependencies }
  const { plugins } = JSON.parse(await readBounded(join(root, 'cms.config.json'))) as {
    plugins: string[]
  }
  const installed: Record<string, string> = {}
  const peers: Record<string, Record<string, string>> = {}
  for (const name of Object.keys(specs).filter((n) => isCore(n) || plugins.includes(n))) {
    const found = await installedManifest(root, name)
    if (!found) continue
    const pkg = JSON.parse(found) as PackageJson & { version: string }
    installed[name] = pkg.version
    peers[name] = pkg.peerDependencies ?? {}
  }
  return { specs, installed, peers, plugins }
}

/**
 * Plans an update for the site at `root`: reads what is installed, looks up what is published
 * (through npm, so `.npmrc` applies), and plans. `packages` are names as typed, resolved with
 * `resolveTargets`. What `cms update` and `cms serve` both run.
 */
export async function planSite(
  root: string,
  { packages = [], ...scope }: Omit<UpdateScope, 'only'> & { packages?: readonly string[] } = {},
  fetchVersions: FetchVersions = npmView(root),
): Promise<UpdatePlan> {
  const site = await readSitePackages(root)
  const only = packages.length > 0 ? resolveTargets(site, packages) : undefined
  const coreInScope = only ? only.some(isCore) : !scope.pluginsOnly
  const lookups = [
    ...(coreInScope ? CORE_PACKAGES.filter((name) => name in site.specs) : []),
    ...site.plugins.filter((name) => !only || only.includes(name)),
  ].filter((name) => site.specs[name] && !isLinked(site.specs[name]))
  // One plugin npm can't reach (a private registry without a token, say) doesn't stop the rest.
  const packuments: Record<string, Packument | Unreachable> = Object.fromEntries(
    await Promise.all(
      lookups.map(async (name) => {
        const found = await fetchVersions(name, site.installed[name] ?? '0.0.0').catch(
          (error: unknown): Unreachable => ({
            name,
            error: error instanceof Error ? error.message : String(error),
          }),
        )
        return [name, found] as const
      }),
    ),
  )
  return planUpdate(site, packuments, { ...scope, only })
}

/** The name as npm knows it, or an error for the person who typed it. */
export function packageName(name: string): string {
  const trimmed = name.trim()
  if (!isPackageName(trimmed)) {
    throw new Error(
      `"${trimmed}" isn't a package name. Use the plugin's name on npm, such as @acme/forum.`,
    )
  }
  return trimmed
}

const emptyPlan = (): UpdatePlan => ({
  core: null,
  changes: [],
  plugins: [],
  blockers: [],
  warnings: [],
  linked: [],
})

/**
 * Plans adding a plugin to the site at `root`: the newest version on npm that says it works with
 * the CMS the site runs. Through npm, so `.npmrc` applies and private plugins can be added. A
 * package that says nothing about the CMS isn't one of its plugins, and is refused.
 */
export async function planInstall(
  root: string,
  name: string,
  fetchVersions: FetchVersions = npmView(root),
): Promise<UpdatePlan> {
  const plan = emptyPlan()
  const wanted = packageName(name)
  const site = await readSitePackages(root)
  if (isCore(wanted)) {
    plan.blockers.push(`${wanted} is part of the CMS, not a plugin.`)
    return plan
  }
  if (site.plugins.includes(wanted)) {
    plan.blockers.push(`${wanted} is already installed.`)
    return plan
  }
  const core = site.installed[CORE_VERSION_FROM]
  if (!core) throw new Error(`${CORE_VERSION_FROM} is not installed in ${root}`)
  let packument: Packument
  try {
    packument = await fetchVersions(wanted, '0.0.0')
  } catch (error) {
    plan.blockers.push(
      `npm has no package ${wanted} that this site can read: ${error instanceof Error ? error.message : String(error)}`,
    )
    return plan
  }
  const versions = semver.rsort(candidates(packument, '0.0.0'))
  const peersOf = (version: string) => packument.versions[version]?.peerDependencies ?? {}
  const latest = versions[0] ?? null
  if (!latest) {
    plan.blockers.push(`${wanted} has no released version.`)
    return plan
  }
  const supported = versions.find((version) => coreSupport(peersOf(version), core) === 'yes')
  if (!supported) {
    plan.blockers.push(
      versions.every((version) => coreSupport(peersOf(version), core) === 'unknown')
        ? `${wanted} isn't a plugin for this CMS: it doesn't say which version of ${COMPATIBILITY_PEERS[0]} it works with.`
        : `No version of ${wanted} supports core ${core}. The newest is ${latest}.`,
    )
    return plan
  }
  // What it needs of plugins already on the site must hold for the versions they're at. A
  // plugin it needs that isn't installed shows when it's activated: "Stripe requires Commerce".
  for (const [peer, range] of Object.entries(peersOf(supported))) {
    const installed = site.plugins.includes(peer) ? site.installed[peer] : undefined
    if (installed && !semver.satisfies(installed, range, INCLUDE_PRERELEASE)) {
      plan.blockers.push(
        `${wanted} ${supported} needs ${peer} ${range}; ${installed} is installed.`,
      )
    }
  }
  plan.changes.push({ name: wanted, from: '', to: supported })
  plan.plugins.push({
    name: wanted,
    from: '',
    to: supported,
    latest,
    compatible: 'yes',
    ...(supported === latest ? {} : { note: `${latest} doesn't support core ${core}` }),
  })
  return plan
}

/** Plans taking a plugin's package off the site at `root`. Other plugins mustn't need it. */
export async function planRemove(root: string, name: string): Promise<UpdatePlan> {
  const plan = emptyPlan()
  const site = await readSitePackages(root)
  const [wanted] = resolveTargets(site, [name])
  if (!wanted || !site.plugins.includes(wanted)) {
    plan.blockers.push(`${name} is not an installed plugin.`)
    return plan
  }
  for (const other of site.plugins.filter((plugin) => plugin !== wanted)) {
    if (site.peers[other]?.[wanted])
      plan.blockers.push(`${other} needs ${wanted}: remove that first.`)
  }
  plan.changes.push({
    name: wanted,
    from: site.installed[wanted] ?? site.specs[wanted] ?? '',
    to: '',
  })
  return plan
}

/** Keeps the spec's style: `^1.2.0` stays a caret range, `1.2.0` stays exact. */
export function nextSpec(current: string, version: string): string {
  const prefix = /^[\^~]/.exec(current)?.[0] ?? ''
  return `${prefix}${version}`
}

/**
 * Rewrites a JSON file with one change, in the shape it had: its indent, its line ends (a
 * file kept on Windows has `\r\n`) and its byte-order mark, where it has one. A change that
 * changes nothing writes nothing: a file is never touched to be told it was already right.
 */
/**
 * Changes a JSON file of the site's in place, keeping its style. Never through a link, which
 * could lead outside the site: such a file is refused, read and written by itself alone
 * (round eight's m4, finding 2). In place, not replaced: a file mounted on its own (a
 * container's) can't be moved over.
 */
async function rewriteJson<T>(file: string, change: (json: T) => void): Promise<boolean> {
  const read = await readBounded(file, SITE_FILE_MAX, { follow: false })
  const mark = read.startsWith('\uFEFF') ? '\uFEFF' : ''
  const raw = read.slice(mark.length)
  const json = JSON.parse(raw) as T
  const before = JSON.stringify(json)
  change(json)
  if (JSON.stringify(json) === before) return false
  // Spaces or tabs before the first key. Not `\s`: a blank line would be taken for an indent.
  const indent = /^([ \t]+)"/m.exec(raw)?.[1] ?? '  '
  // Windows line ends where every line has them; one stray `\r\n` in a file isn't its style.
  const lineEnd = raw.includes('\r\n') && !/(^|[^\r])\n/.test(raw) ? '\r\n' : '\n'
  const text = `${JSON.stringify(json, null, indent)}\n`
  await writeInPlace(file, mark + (lineEnd === '\n' ? text : text.replaceAll('\n', lineEnd)))
  return true
}

/** Writes a file that is there, never through a link put in its place since it was read. */
async function writeInPlace(file: string, text: string): Promise<void> {
  const handle = await open(
    file,
    constants.O_WRONLY | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0),
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ELOOP') throw new Error(`${file} is a link, and is not written.`)
    throw error
  })
  try {
    await handle.writeFile(text)
  } finally {
    await handle.close()
  }
}

// As npm orders dependencies when it writes them.
const byName = (a: string, b: string) => a.localeCompare(b, 'en')
const inOrder = (names: readonly string[]) =>
  names.every((name, i) => i === 0 || byName(names[i - 1]!, name) <= 0)

/** What `writeManifest()` did beside the versions it was asked to write. */
export type Written = Repairs

type Changes = readonly UpdatePlan['changes'][number][]

/**
 * Rewrites package.json in place, leaving everything else in it as it was. Every write also
 * puts right what a site made before 1.26.0 has there that starts the `cms` command by its
 * name (`repairManifest()`), and says what it did.
 */
export async function writeManifest(
  root: string,
  changes: Changes,
  /** The command's path a launcher written here names: this run's own, for a site. */
  command: string = hasOwnInstall(root) ? COMMAND_PATH : (pathToRunning(root) ?? COMMAND_PATH),
): Promise<Written> {
  const added = changes.some((change) => change.from === '' && change.to !== '')
  let repairs: Repairs = { commandMoved: false, scripts: [] }
  const launcher = await launcherState(root)
  await rewriteJson<PackageJson>(join(root, 'package.json'), (manifest) => {
    // An owner's own order is theirs: only a list that was in order is put back in order.
    const wasInOrder = inOrder(Object.keys(manifest.dependencies ?? {}))
    for (const { name, from, to } of changes) {
      if (to === '') {
        for (const deps of [manifest.dependencies, manifest.devDependencies]) delete deps?.[name]
      } else if (
        from === '' &&
        !manifest.dependencies?.[name] &&
        !manifest.devDependencies?.[name]
      ) {
        manifest.dependencies = { ...manifest.dependencies, [name]: `^${to}` }
      } else {
        for (const deps of [manifest.dependencies, manifest.devDependencies]) {
          if (deps?.[name]) deps[name] = nextSpec(deps[name], to)
        }
      }
    }
    repairs = repairManifest(manifest, launcher !== 'theirs')
    // npm keeps dependencies in order; one added by hand goes where npm would have put it.
    if ((added || (repairs.commandMoved && wasInOrder)) && manifest.dependencies) {
      manifest.dependencies = Object.fromEntries(
        Object.entries(manifest.dependencies).sort(([a], [b]) => byName(a, b)),
      )
    }
  })
  // Scripts rewritten to start `node cms.mjs` need the file there before the next
  // `cms generate` would write it. Only where there is nothing, by the write itself: never
  // over a launcher that is there (its line may name a workspace's install above), never
  // through a link.
  if (repairs.scripts.length > 0) {
    const text = [MARKER, ...launcherLines(command), ''].join('\n')
    await writeFile(join(root, LAUNCHER_FILE), text, { flag: 'wx' }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      },
    )
  }
  return repairs
}

/**
 * Lists in cms.config.json the plugins a change adds, and takes off the ones it removes.
 * Apart from `writeManifest()`, because the order matters where an install can fail: a
 * plugin is listed only once its package is installed, and taken off the list before its
 * package goes. A plugin that is listed and not installed is looked for by Node in every
 * folder above the site.
 */
export async function writeConfig(root: string, changes: Changes): Promise<void> {
  const added = changes.filter((change) => change.from === '' && change.to !== '')
  const gone = new Set(changes.filter((change) => change.to === '').map((change) => change.name))
  if (added.length === 0 && gone.size === 0) return
  await rewriteJson<{ plugins?: string[] }>(join(root, 'cms.config.json'), (config) => {
    const plugins = (config.plugins ?? []).filter((name) => !gone.has(name))
    for (const { name } of added) if (!plugins.includes(name)) plugins.push(name)
    config.plugins = plugins
  })
}

/**
 * Both, for a copy of the site that is thrown away whole if its install fails (a release
 * `cms serve` builds). Such a copy has an install of its own, and a launcher written there
 * names that one: the command running now is the supervisor's, in the folders above it.
 */
export async function writeChanges(root: string, changes: Changes): Promise<Written> {
  const repairs = await writeManifest(root, changes, COMMAND_PATH)
  await writeConfig(root, changes)
  return repairs
}

/** What `writeManifest()` put right, in words for whoever ran the update; none when nothing. */
export function repairsSaid(repairs: Repairs): string[] {
  const said: string[] = []
  if (repairs.commandMoved) {
    said.push(
      'moved @otwdesign/cli from devDependencies to dependencies in package.json: a server installed without development dependencies needs it to migrate and update the site.',
    )
  }
  if (repairs.scripts.length > 0) {
    said.push(
      `rewrote ${repairs.scripts.length === 1 ? 'the script' : 'the scripts'} ${repairs.scripts.join(', ')} in package.json to start the command through the site’s own file (node cms.mjs), not by the name cms, which on npm is another package’s.`,
    )
  }
  if (repairs.ownLauncher) {
    said.push(
      'left the scripts in package.json as they are: this site has a cms.mjs of its own, which is not the launcher this program keeps. Rename your file and run the update again, or point the scripts at the command yourself: node node_modules/@otwdesign/cli/bin/cms.js generate.',
    )
  }
  return said
}

export type PackageManager = 'pnpm' | 'npm' | 'yarn' | 'bun'

const LOCKFILES: [string, PackageManager][] = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['yarn.lock', 'yarn'],
  ['package-lock.json', 'npm'],
]

/** From the lockfile next to package.json, or the nearest one above (workspaces). */
export async function detectPackageManager(root: string): Promise<PackageManager> {
  for (let dir = root; ; dir = join(dir, '..')) {
    for (const [file, manager] of LOCKFILES) {
      if (
        await access(join(dir, file)).then(
          () => true,
          () => false,
        )
      )
        return manager
    }
    if (join(dir, '..') === dir) return 'npm'
  }
}

export async function install(root: string, manager: PackageManager): Promise<void> {
  await run(manager, ['install'], { cwd: root })
}

/*
 * An install that is owed.
 *
 * An update writes package.json and then installs, and the install can fail or be stopped:
 * by a script of the site's, the network, Ctrl-C, a time limit, a closed terminal. The files
 * are not put back: what the package manager had already installed, and what it wrote into a
 * lockfile above the site, can't be put back with them, and a site whose files say one thing
 * and whose `node_modules` another is told "nothing to update" by the next run. So the files
 * stay as written, and a note says an install is owed until one finished. The next run sees
 * the note before it plans anything, and finishes the install first.
 *
 * The note is in `node_modules`, where tools keep what belongs to one install: it is in no
 * commit and no image, and goes with the folder. It says only that this program started
 * something; whether the install is whole is the package manager's to decide, by installing.
 *
 * A repository can commit that path all the same, and an install keeps it: the note is read
 * only as a small file of its own and written through no link, in folders that are folders
 * (round eight's m4, finding 2).
 */
const OWED_FOLDERS = ['.cache', 'otw-cms'] as const
const OWED_FILE = 'install-owed'
/** The most a note holds: what this program writes is a fifth of it. */
const OWED_MAX = 1024

/** What an install is owed for, so that the run that finishes it can say and finish all of it. */
export interface Owed {
  /** An update, or a plugin's package added or taken off. */
  kind: 'update' | 'add' | 'remove'
  /** The version of the CMS the update moves to, where it moves. */
  core?: string
  /** The plugin added or removed, with the version added. */
  plugin?: { name: string; to: string }
  /** The run was `--commit`, from a clean tree: its changes are to go on a branch of their own. */
  commit: boolean
}

const OWED_LINE = 'owed: '

/**
 * The folder the note is in, each part of it a folder of its own below `node_modules`, made
 * where `make` says so; `null` where it isn't there. `node_modules` itself is the install's,
 * wherever it is.
 */
async function owedFolder(root: string, make: boolean): Promise<string | null> {
  let folder = join(root, 'node_modules')
  if (make) await mkdir(folder, { recursive: true })
  for (const part of OWED_FOLDERS) {
    folder = join(folder, part)
    const found = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (found === null) {
      if (!make) return null
      await mkdir(folder)
    } else if (!found.isDirectory()) {
      throw new Error(
        `${relative(root, folder).split(sep).join('/')} is not a folder (a link, say): the note of an owed install is kept in no other. Delete it, then run the command again.`,
      )
    }
  }
  return folder
}

/** Notes that the site's files are about to change and an install is owed for them. */
export async function oweInstall(root: string, owed: Owed): Promise<void> {
  const note = join((await owedFolder(root, true))!, OWED_FILE)
  // A link put there is taken away, never written through; a new file is made in its place.
  await rm(note, { force: true })
  await writeFile(
    note,
    `cms update or cms plugin wrote this site's package.json at ${new Date().toISOString()}, and no install has finished since.\nnode cms.mjs update finishes it.\n${OWED_LINE}${JSON.stringify(owed)}\n`,
    { flag: 'wx' },
  )
}

/**
 * What an earlier run left owed, or `null` where nothing is. A note this program can't read
 * (cut short, or an older one's) is an update's: the install is finished all the same.
 */
export async function installOwed(root: string): Promise<Owed | null> {
  const folder = await owedFolder(root, false)
  if (folder === null) return null
  const note = join(folder, OWED_FILE)
  const text = await readBounded(note, OWED_MAX, { follow: false }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw new Error(
        error.message.replace(note, relative(root, note).split(sep).join('/')) +
          ' Delete it, then run the command again.',
        { cause: error },
      )
    },
  )
  if (text === null) return null
  const line = text.split('\n').find((each) => each.startsWith(OWED_LINE))
  try {
    const owed = JSON.parse(line?.slice(OWED_LINE.length) ?? '') as Partial<Owed>
    if (owed.kind === 'update' || owed.kind === 'add' || owed.kind === 'remove') {
      return {
        kind: owed.kind,
        ...(typeof owed.core === 'string' ? { core: owed.core } : {}),
        ...(owed.plugin &&
        typeof owed.plugin.name === 'string' &&
        typeof owed.plugin.to === 'string'
          ? { plugin: { name: owed.plugin.name, to: owed.plugin.to } }
          : {}),
        commit: owed.commit === true,
      }
    }
  } catch {
    // Not one this program wrote whole.
  }
  return { kind: 'update', commit: false }
}

/** An install finished: nothing is owed. Never through a folder that isn't one. */
export async function settleInstall(root: string): Promise<void> {
  const folder = await owedFolder(root, false).catch(() => null)
  if (folder !== null) await rm(join(folder, OWED_FILE), { force: true })
}

/** `--commit`'s message, which the GitHub workflow makes the pull request's title. */
export function updateCommitMessage(brand: Brand, coreTarget: string | undefined): string {
  return coreTarget ? `Update ${brand.name} to ${coreTarget}` : `Update ${brand.name} plugins`
}

/**
 * The update's own files that differ from the last commit, as `git add` takes them from the
 * site (`UpdateIo.changed`): package.json and cms.config.json, the lockfile beside or above
 * the site, and the site's files `cms generate` keeps, those it deleted included. Nothing of
 * the owner's: a file is the update's by its name or by the line that marks it.
 */
export async function updateFiles(root: string): Promise<string[]> {
  const git = (...args: string[]) => run('git', args, { cwd: root, maxBuffer: 16 * 1024 * 1024 })
  const top = await realpath((await git('rev-parse', '--show-toplevel')).stdout.trim())
  const site = await realpath(root)
  const { stdout } = await git(
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--no-renames',
  )
  const lockfiles = new Set(LOCKFILES.map(([file]) => file))
  const found: string[] = []
  for (const entry of stdout.split('\0')) {
    if (entry.length < 4) continue
    const path = entry.slice(3)
    const full = join(top, path)
    const fromSite = relative(site, full)
    const folder = dirname(full)
    const own =
      fromSite === 'package.json' ||
      fromSite === 'cms.config.json' ||
      (lockfiles.has(basename(full)) && (site === folder || site.startsWith(folder + sep)))
    const inSite = !fromSite.startsWith('..') && !isAbsolute(fromSite)
    if (own || (inSite && (await keptByGenerate(git, full, path, entry.includes('D'))))) {
      found.push(fromSite.split(sep).join('/'))
    }
  }
  return found
}

/** Whether a file is one `cms generate` keeps: by its first line, or its last commit's. */
async function keptByGenerate(
  git: (...args: string[]) => Promise<{ stdout: string }>,
  full: string,
  path: string,
  deleted: boolean,
): Promise<boolean> {
  const text = deleted
    ? await git('show', `HEAD:${path}`).then(
        ({ stdout }) => stdout,
        () => null,
      )
    : await readBounded(full).catch(() => null)
  return isManaged(text)
}

/** `--commit`: the change on its own branch, for hosts that build from git. */
export async function commitUpdate(root: string, branch: string, message: string): Promise<void> {
  const git = (...args: string[]) => run('git', args, { cwd: root })
  const status = await git('status', '--porcelain')
  if (!status.stdout.trim()) throw new Error('Nothing changed, so there is nothing to commit')
  await git('checkout', '-b', branch)
  // The whole repository: the lockfile may sit above the site, in a workspace. The caller made
  // sure the tree was clean, so this is only the update.
  await git('add', '--all')
  await git('commit', '--message', message)
}
