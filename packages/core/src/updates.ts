/*
 * What the admin's Updates screen shows and asks for. The kernel doesn't apply updates: a site
 * has to be rebuilt to change, so the app hands it an update service for its hosting, such as
 * the `cms serve` supervisor on your own server or a GitHub workflow on git-based hosts.
 */

import semver from 'semver'

export type AutoUpdateMode = 'off' | 'patch'

/**
 * The version from which a release lets no address of this machine or a private network into
 * anything, whoever names it. One from before takes such an address from the proxy's header
 * for a caller that is really there.
 */
export const ADDRESS_RULES_SINCE = '1.26.0'

/**
 * Whether a release is from before those rules, by the version of the CMS it has installed.
 * One whose version isn't known is taken for older: named too little, a visitor shares a
 * limit; named too much, a stranger is let in by a key. The number alone decides: a build
 * that kept an older number (a checkout of the CMS between two releases) is taken for that
 * older release.
 */
export function beforeAddressRules(versions: Readonly<Record<string, string>>): boolean {
  const version = versions['@otwdesign/next']
  return !version || !semver.valid(version) || semver.lt(version, ADDRESS_RULES_SINCE)
}

/** What plugin packages are tagged with on npm, so the admin's Add Plugins search finds them. */
export const PLUGIN_KEYWORD = 'otw-cms-plugin'

/** npm's own rule for a package name, scoped or not: nothing that could be a path, URL or range. */
const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/

/** Whether `name` is an npm package's name and nothing else, safe to hand to a package manager. */
export function isPackageName(name: string): boolean {
  return name.length <= 214 && PACKAGE_NAME.test(name)
}

export interface PackageChange {
  name: string
  /** Empty when the package is being added to the site. */
  from: string
  /** Empty when it is being removed. */
  to: string
}

export interface PluginUpdate {
  name: string
  from: string
  /** `null` when it stays where it is. */
  to: string | null
  /** The newest version published, usable or not. */
  latest: string | null
  /** Whether the version it would run declares support for the core it would run on. */
  compatible: 'yes' | 'unknown' | 'no'
  /** Why it isn't going to `latest`. */
  note?: string
}

export interface UpdateCheck {
  /** ISO timestamp. */
  at: string
  core: { from: string; to: string } | null
  plugins: PluginUpdate[]
  warnings: string[]
  /** Why updating everything would leave the site worse off. */
  blockers: string[]
  /** Set when the check itself failed. */
  error?: string
}

export interface ReleaseRecord {
  id: string
  createdAt: string
  /** Core and plugin package versions it runs. */
  versions: Record<string, string>
  status: 'live' | 'previous' | 'failed'
  reason?: string
}

export interface UpdateJobStep {
  name: string
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped'
}

export interface UpdateJob {
  id: string
  kind: 'check' | 'update' | 'rollback' | 'install' | 'remove'
  status: 'running' | 'succeeded' | 'failed'
  startedAt: string
  finishedAt?: string
  steps: UpdateJobStep[]
  /** The last lines of output, for when something goes wrong. */
  log: string[]
  /** What happened, for the admin's notice. */
  summary?: string
}

export interface UpdateRequest {
  /** Package names; none means everything. */
  packages?: string[]
  pluginsOnly?: boolean
}

export type UpdateOverview =
  | {
      channel: 'serve'
      /**
       * The version of the `cms serve` that answered: the program in front of the site, which
       * an update from the admin doesn't replace. One from before 1.26.0 doesn't say.
       */
      serveVersion?: string
      database: 'embedded' | 'postgres'
      current: ReleaseRecord | null
      releases: ReleaseRecord[]
      autoUpdate: AutoUpdateMode
      lastCheck: UpdateCheck | null
      job: UpdateJob | null
    }
  | {
      channel: 'github'
      repository: string
      /** Where the workflow's runs and their pull requests are listed. */
      runsUrl: string
    }
  | { channel: 'none' }
  /** Set up, but not answering now (the supervisor restarting, say). */
  | { channel: 'unavailable'; reason: string }

/** How many updates the menu badge shows: core counts as one. */
export function availableUpdates(overview: UpdateOverview): number {
  if (overview.channel !== 'serve' || !overview.lastCheck) return 0
  const { core, plugins } = overview.lastCheck
  return (core ? 1 : 0) + plugins.filter((plugin) => plugin.to).length
}

/** Each method returns the notice to show the administrator. */
export interface UpdateService {
  overview(): Promise<UpdateOverview>
  check(): Promise<string>
  update(request: UpdateRequest): Promise<string>
  rollback(releaseId: string): Promise<string>
  setAutoUpdate(mode: AutoUpdateMode): Promise<string>
  /**
   * Adds a plugin's npm package to the site and rebuilds it, like WordPress's Install Now. The
   * plugin arrives inactive. Missing where the hosting can't.
   */
  install?(packageName: string): Promise<string>
  /** Takes a plugin's package off the site and rebuilds it, like WordPress's Delete. */
  remove?(packageName: string): Promise<string>
}

const numbers = (version: string) => version.split(/[.+-]/, 3).map((part) => Number(part) || 0)
const older = (a: string, b: string) => {
  const [left, right] = [numbers(a), numbers(b)]
  for (let i = 0; i < 3; i++) {
    if ((left[i] ?? 0) !== (right[i] ?? 0)) return (left[i] ?? 0) < (right[i] ?? 0)
  }
  return false
}

/**
 * What an administrator is told when the `cms serve` in front of the site is older than the
 * site it serves, or `null`. An update from the admin builds a new release and switches to it;
 * the program that did so is the site's own install on the server, which nothing replaced. So
 * its part of the newer version (its proxy, its update steps) isn't running until someone
 * installs in the site's folder and starts it again.
 *
 * Said by the site, which is always the newer of the two: the older `cms serve` can't know
 * what a later version would have it say.
 */
export function staleServeNotice(
  serveVersion: string | undefined,
  siteVersion: string,
): string | null {
  if (serveVersion !== undefined && !older(serveVersion, siteVersion)) return null
  const theirs = serveVersion === undefined ? 'from before 1.26.0' : `version ${serveVersion}`
  return `cms serve itself is ${theirs}, and this site is ${siteVersion}. An update from the admin replaces the site, not cms serve: on the server, install in the site’s folder (npm install, or your package manager’s) and start cms serve again, so that its own part of ${siteVersion} runs too. Until then the proxy in front of the site is the older one.`
}
