import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { readBounded, SITE_FILE_MAX } from '../read-bounded.ts'
import type { Env, PackageChange } from '@otwdesign/core'
import { isManaged, MARKER, removeRoute, replaceFile, siteFolders } from '../generate.ts'
import { backUp } from '../migrate.ts'
import { CMS_WRITTEN, COMMAND_PATH, LAUNCHER_FILE, launcherLines } from '../launcher.ts'
import { launcherNames, launcherState } from '../site-check.ts'
import {
  CORE_PACKAGES,
  readSitePackages,
  repairsSaid,
  writeChanges,
  type PackageManager,
} from '../update.ts'
import type { Built, BuiltRelease, Log } from './supervisor.ts'

/** Built, installed or local state: never copied into a release, never copied back. */
const NOT_SOURCE = new Set([
  'node_modules',
  '.next',
  '.cms',
  '.data',
  '.git',
  'coverage',
  'test-results',
  'playwright-report',
])

const LOCKFILES: Record<PackageManager, string[]> = {
  pnpm: ['pnpm-lock.yaml'],
  npm: ['package-lock.json'],
  yarn: ['yarn.lock'],
  bun: ['bun.lock', 'bun.lockb'],
}

function isSource(site: string, path: string): boolean {
  const top = relative(site, path).split(sep)[0]
  return top === '' || !NOT_SOURCE.has(top!)
}

interface PackageJson {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

/**
 * A release lives deeper than the site, so `link:../x` and `file:../x` would point elsewhere:
 * make them absolute. Returns whether any were, since such a lockfile can't go back to the site.
 */
async function anchorLocalSpecs(site: string, dir: string): Promise<boolean> {
  const file = join(dir, 'package.json')
  const manifest = JSON.parse(await readBounded(file)) as PackageJson
  let changed = false
  for (const deps of [manifest.dependencies, manifest.devDependencies]) {
    for (const [name, spec] of Object.entries(deps ?? {})) {
      const local = /^(link|file):(.+)$/.exec(spec)
      if (local && !isAbsolute(local[2]!)) {
        deps![name] = `${local[1]}:${resolve(site, local[2]!)}`
        changed = true
      }
    }
  }
  if (changed) await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`)
  return changed
}

/** Runs a command, streaming its output into the job's log, so a slow install shows it is alive. */
export function step(
  command: string,
  args: string[],
  cwd: string,
  log: Log,
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  log(`$ ${command} ${args.join(' ')}`)
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    for (const stream of [child.stdout, child.stderr]) {
      let pending = ''
      stream.setEncoding('utf8')
      stream.on('data', (chunk: string) => {
        const lines = (pending + chunk).split('\n')
        pending = lines.pop() ?? ''
        for (const line of lines) log(line)
      })
      stream.on('end', () => pending && log(pending))
    }
    child.on('error', reject)
    child.on('close', (code) =>
      code === 0
        ? resolvePromise()
        : reject(new Error(`${command} ${args[0]} exited with ${code}`)),
    )
  })
}

/**
 * A release is a copy with an install of its own. Its launcher names that one, whatever the
 * site's names: a path into the folders above would start the site's command, of the version
 * before, to build the new one.
 */
async function nameOwnInstall(dir: string): Promise<void> {
  const named = await launcherNames(dir)
  if (named === null || named === COMMAND_PATH) return
  await writeFile(join(dir, LAUNCHER_FILE), [MARKER, ...launcherLines(), ''].join('\n'))
}

function installArgs(manager: PackageManager): string[] {
  // The release is a standalone copy, even inside a workspace's tree; and package.json just changed.
  return manager === 'pnpm'
    ? ['install', '--ignore-workspace', '--no-frozen-lockfile']
    : ['install']
}

export interface ReleaseBuilder {
  site: string
  manager: PackageManager
  /** `.cms/releases` under the site. */
  releasesDir: string
}

/** Copies the site, applies the update, installs and builds: a release ready to start. */
export async function buildRelease(
  { site, manager, releasesDir }: ReleaseBuilder,
  id: string,
  changes: readonly PackageChange[],
  log: Log,
): Promise<Built> {
  const dir = join(releasesDir, id)
  const notes: string[] = []
  try {
    // Entry by entry: Node won't copy a directory into itself, even past a filter, and
    // releases live inside the site.
    await mkdir(dir, { recursive: true })
    for (const entry of await readdir(site)) {
      if (NOT_SOURCE.has(entry)) continue
      await cp(join(site, entry), join(dir, entry), { recursive: true })
    }
    await anchorLocalSpecs(site, dir)
    await nameOwnInstall(dir)
    if (changes.length > 0) {
      // In the update's log now, and in what the update says when it is done (`notes`): a
      // line this early is long gone from a screen that shows the log's end.
      for (const line of repairsSaid(await writeChanges(dir, changes))) {
        log(`cms: ${line}`)
        notes.push(`It ${line}`)
      }
      // Said once, by the update that rewrote the scripts: other files are the owner's to read.
      if (notes.length > 0) {
        notes.push(
          `Other files of the site (a Dockerfile, a workflow, a unit file) may still start the command by the name cms: after \`${manager} install\` in the site’s folder on the server, \`${CMS_WRITTEN} update --check\` shows the lines that hold it.`,
        )
      }
    }
    await step(manager, installArgs(manager), dir, log)
    await step(manager, ['run', 'build'], dir, log)
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
  const { installed, plugins } = await readSitePackages(dir)
  const versions = Object.fromEntries(
    Object.entries(installed).filter(
      ([name]) => plugins.includes(name) || (CORE_PACKAGES as readonly string[]).includes(name),
    ),
  )
  return {
    id,
    dir,
    createdAt: new Date().toISOString(),
    versions,
    ...(notes.length > 0 ? { notes } : {}),
  }
}

export interface ReleaseMigration {
  site: string
  /** The site's environment, which has its DATABASE_URL. */
  siteEnv: Env
  /** False for Postgres hosts that take their own backups. */
  backup: boolean
  /** The environment releases run with. */
  releaseEnv: NodeJS.ProcessEnv
  now?: () => Date
}

/**
 * Runs the release's own `cms migrate`, which knows the release's plugins and migrations, but
 * never lets it back up: it would write into the release's folder, deleted when the release is
 * pruned. Postgres is dumped from here into the site's `.data/backups`, as `cms migrate` does in
 * the site; the supervisor copies the embedded database itself, and puts it back on failure.
 */
export async function migrateRelease(
  release: BuiltRelease,
  log: Log,
  { site, siteEnv, backup, releaseEnv, now }: ReleaseMigration,
): Promise<void> {
  if (siteEnv.DATABASE_URL && backup) {
    const file = await backUp({
      root: site,
      env: siteEnv,
      now,
      withoutBackup: 'node cms.mjs serve --no-backup',
    })
    if (file) log(`Backed up the database to ${relative(site, file)}`)
  }
  await step(
    process.execPath,
    [
      join(release.dir, 'node_modules', '@otwdesign', 'cli', 'bin', 'cms.js'),
      'migrate',
      '--root',
      release.dir,
      '--no-backup',
    ],
    release.dir,
    log,
    releaseEnv,
  )
}

/**
 * What stands at a path, for the copy back: nothing, a file of cms generate's, or anything
 * else, which is the site's own and left alone: a link, a pipe, a device, a file over a
 * megabyte (as generate takes one). Only a plain file is read, and only that far: a walk that
 * read every .tsx whole and through links filled cms serve's memory from one linked to
 * /dev/zero (round ten's o4, finding 6).
 */
async function routeStanding(path: string): Promise<'none' | 'managed' | 'other'> {
  // `undefined`: nothing there; `null`: something that isn't read.
  const text = await readBounded(path, SITE_FILE_MAX, { follow: false }).then(
    (read): string | null | undefined => read,
    (error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? undefined : null),
  )
  if (text === undefined) return 'none'
  return text !== null && isManaged(text) ? 'managed' : 'other'
}

/** Files `cms generate` owns in a tree, relative to it: plain files only, links never followed. */
async function managedFiles(root: string, dir = root): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (!isSource(root, path)) continue
    if (entry.isDirectory()) found.push(...(await managedFiles(root, path)))
    else if (entry.isFile() && /\.tsx?$/.test(entry.name)) {
      if ((await routeStanding(path)) === 'managed') found.push(relative(root, path))
    }
  }
  return found
}

/**
 * Copies a file of the release's into the site as a new file put in place by a rename, never
 * into what stands there: a hard link of the site's to a file outside it took the release's
 * route code and lockfile (round ten's o3, finding 6). generate's `replaceFile()` does the same.
 */
async function copyInto(from: string, to: string): Promise<void> {
  const fresh = `${to}.${process.pid}.new`
  await rm(fresh, { force: true })
  await copyFile(from, fresh, constants.COPYFILE_EXCL)
  await rename(fresh, to).catch(async (error: unknown) => {
    await rm(fresh, { force: true })
    throw error
  })
}

/** cms serve's own package: never named in a command printed for the owner to run. */
const COMMAND_PACKAGE = '@otwdesign/cli'

/** Each manager's command that installs exact versions, and the one that installs what is listed. */
const ADD: Record<PackageManager, [add: string, install: string]> = {
  npm: ['npm install', 'npm install'],
  pnpm: ['pnpm add', 'pnpm install'],
  yarn: ['yarn add', 'yarn install'],
  bun: ['bun add', 'bun install'],
}

/**
 * What brings a site's lockfile to the versions a switch put live: they are in package.json
 * already. Never the command's own package: that is cms serve itself, and installed at an
 * older version after a Roll back it put an older cms serve in front of the site (round
 * nine's n3, finding 1). package.json's range for it holds, and its lockfile entry stays.
 */
function lockfileCommand(manager: PackageManager, changes: readonly PackageChange[]): string {
  const [add, install] = ADD[manager]
  const exact = changes.filter((change) => change.to !== '' && change.name !== COMMAND_PACKAGE)
  return exact.length > 0
    ? `${add} ${exact.map((change) => `${change.name}@${change.to}`).join(' ')}`
    : install
}

/** Whether something other than a plain file is at a path: a link, a folder, a pipe. */
async function notPlainFile(path: string): Promise<boolean> {
  return lstat(path).then(
    (entry) => !entry.isFile(),
    () => false,
  )
}

/** Whether a file is there to copy: only its absence is an answer, any other error is thrown. */
async function present(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    },
  )
}

/**
 * After a switch, the site's own copy should say what runs: the new versions in package.json,
 * the lockfile, and the route files the new CLI wrote, without the ones it retired. Files the
 * site owns (no marker) stay. A file that can't be copied fails it, the lockfile too. Returns
 * what the administrator must do that it couldn't, in words.
 */
export async function writeBack(
  { site, manager }: ReleaseBuilder,
  release: BuiltRelease,
  changes: readonly PackageChange[],
): Promise<string[]> {
  const said: string[] = []
  if (changes.length > 0) await writeChanges(site, changes)
  const anchored = await readBounded(join(release.dir, 'package.json')).then((raw) =>
    /"(link|file):\//.test(raw),
  )
  for (const lockfile of LOCKFILES[manager]) {
    const from = join(release.dir, lockfile)
    if (!(await present(from))) continue
    // A lockfile with the release's own local paths would be wrong in the site; the site's,
    // left as it was, would build the next release from the versions before.
    if (anchored) {
      if (changes.length > 0) {
        said.push(
          `The site’s ${lockfile} was left as it was: the release names its local packages (file: or link:) by its own folder, which would be wrong in the site. So that the next update or install builds from what runs now, run in the site’s folder: ${lockfileCommand(manager, changes)}`,
        )
      }
      continue
    }
    const to = join(site, lockfile)
    if (await notPlainFile(to)) {
      said.push(
        `The site’s ${lockfile} is a link, or not a file (a folder, a pipe): it was not written, since a link can lead outside the site. Make it a file and copy ${from} over it.`,
      )
      continue
    }
    await copyInto(from, to)
  }
  const released = new Set(await managedFiles(release.dir))
  // generate's guards: nothing written through a link, nor into a folder that leads outside
  // the site (round nine's n4, finding 5).
  const inside = siteFolders(site)
  for (const file of released) {
    const target = join(site, file)
    const shown = file.split(sep).join('/')
    if (!(await inside(dirname(target)))) {
      said.push(
        `${shown} was not copied back: its folder leads outside the site (a link). Copy it from ${release.dir} yourself, to where it belongs.`,
      )
      continue
    }
    if (await notPlainFile(target)) {
      said.push(
        `${shown} was not copied back: it is a link, or not a file, in the site. Copy it from ${release.dir} yourself, to where it belongs.`,
      )
      continue
    }
    // The site's own file of that name, unmarked or too large to be generate's, stays.
    if ((await routeStanding(target)) === 'other') continue
    await mkdir(dirname(target), { recursive: true })
    await copyInto(join(release.dir, file), target)
  }
  for (const file of await managedFiles(site)) {
    if (!released.has(file)) await removeRoute(join(site, file))
  }
  await launcherBack(site, release.dir)
  return said
}

/**
 * The launcher comes back to the site like a route file, so that a change to it reaches a
 * site that only ever updates from the admin. Not where the site's own file is the owner's
 * (no marker, a link), and not where it names another install than its own `node_modules`:
 * a release's launcher names the release's.
 */
async function launcherBack(site: string, dir: string): Promise<void> {
  const launcher = (tree: string) =>
    readBounded(join(tree, LAUNCHER_FILE), SITE_FILE_MAX, { follow: false }).catch(() => null)
  const released = await launcher(dir)
  if (released === null || !isManaged(released) || (await launcherState(site)) === 'theirs') return
  const named = await launcherNames(site)
  if (named !== null && named !== COMMAND_PATH) return
  if ((await launcher(site)) === released) return
  await replaceFile(join(site, LAUNCHER_FILE), released)
}

export async function removeRelease(release: BuiltRelease): Promise<void> {
  await rm(release.dir, { recursive: true, force: true })
}
