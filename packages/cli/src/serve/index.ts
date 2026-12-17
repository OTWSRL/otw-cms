import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { access } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import type { UpdateRequest } from '@otwdesign/core'
import { loadEnv } from '../site.ts'
import {
  detectPackageManager,
  npmView,
  packageName,
  planInstall,
  planRemove,
  planSite,
} from '../update.ts'
import { ControlError, createControlServer } from './control.ts'
import { startRelease } from './processes.ts'
import { createProxy, proxyOptionsFromEnv, releaseAddressEnv } from './proxy.ts'
import { buildRelease, migrateRelease, removeRelease, writeBack } from './releases.ts'
import { backupDatabase, loadState, restoreDatabase, saveState } from './state.ts'
import { Supervisor, type Log } from './supervisor.ts'

const TWELVE_HOURS = 12 * 60 * 60 * 1000
const MAX_PACKAGES = 100

export interface ServeOptions {
  root: string
  port: number
  hostname: string
  /** For Postgres hosts that take their own backups; the embedded database is always copied. */
  backup: boolean
  checkEveryMs?: number
}

/** The package a request names, checked to be a package name and nothing else. */
function packageOf(body: unknown): string {
  const name = (body as { package?: unknown } | null)?.package
  if (typeof name !== 'string') throw new ControlError(400, '"package" is required')
  try {
    return packageName(name)
  } catch (error) {
    throw new ControlError(400, error instanceof Error ? error.message : String(error))
  }
}

function parseUpdateRequest(body: unknown): UpdateRequest {
  const { packages, pluginsOnly } = (body ?? {}) as { packages?: unknown; pluginsOnly?: unknown }
  if (
    packages !== undefined &&
    (!Array.isArray(packages) ||
      packages.length > MAX_PACKAGES ||
      !packages.every((name) => typeof name === 'string' && name.length <= 214))
  ) {
    throw new ControlError(400, '"packages" must be a list of package names')
  }
  return { packages: packages as string[] | undefined, pluginsOnly: pluginsOnly === true }
}

async function standaloneSite(root: string): Promise<void> {
  const lockfiles = ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb']
  for (const file of lockfiles) {
    if (
      await access(join(root, file)).then(
        () => true,
        () => false,
      )
    )
      return
  }
  throw new Error(
    'cms serve runs a site with its own lockfile (as create-otw-cms makes them). Run it in the site’s directory, after installing.',
  )
}

/** The version of this program: the `cms serve` that is running, whatever it goes on to build. */
export const OWN_VERSION = (
  JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
    version: string
  }
).version

/**
 * What every release is started with beside the site's own environment: where `cms serve`
 * listens for it, and that the proxy in front is `cms serve`'s own, which says who is asking
 * in `X-Real-IP` whatever a proxy further out writes. `direct` is whether `cms serve` itself
 * was told that nothing stands in front of it (`proxyOptionsFromEnv()`).
 */
export function releaseEnvironment({
  controlUrl,
  token,
  dataDir,
  uploadsDir,
}: {
  controlUrl: string
  token: string
  /** The embedded database's folder; `null` with Postgres. */
  dataDir: string | null
  uploadsDir: string
}): Record<string, string> {
  return {
    CMS_SUPERVISOR_URL: controlUrl,
    CMS_SUPERVISOR_TOKEN: token,
    ...releaseAddressEnv(),
    // Every release uses the site's database and uploads, wherever its own copy of the code is.
    ...(dataDir === null ? {} : { CMS_DATA_DIR: dataDir }),
    CMS_UPLOADS_DIR: uploadsDir,
  }
}

/**
 * The public proxy, told what the operator said of a proxy of their own in front of it
 * (`CMS_TRUST_PROXY` and `CMS_ADDRESS_HEADER` in the environment of `cms serve`). What is wrong
 * in those settings is said at once, before any request, and what requests show later through
 * the same `output`.
 */
export function publicProxy(
  env: Record<string, string | undefined>,
  target: () => number | null,
  output: (line: string) => void,
  /** Whether the release that answers now is from before 1.26.0: see `forwardedHeaders()`. */
  older: () => boolean = () => false,
) {
  const { outerProxy, trusts, addressHeader, notices } = proxyOptionsFromEnv(env)
  for (const notice of notices) output(notice)
  return createProxy(target, { outerProxy, trusts, addressHeader, older, warn: output })
}

/** What the supervisor is told of where it runs: the database's kind, and its own version. */
export function supervisorOptions(database: 'embedded' | 'postgres') {
  return { database, ownVersion: OWN_VERSION }
}

/**
 * `cms serve`: runs the site from built releases behind a proxy on the public port, and applies
 * updates from the admin. Resolves once it is serving; stops on SIGINT or SIGTERM.
 */
/**
 * What cms serve does as it stops, before the process ends: an npm lookup in flight is ended
 * with it, never left running after it (round nine's n3, F8a); the servers close and the
 * release stops.
 */
export async function stopServing({
  output,
  stopping,
  servers,
  supervisor,
}: {
  output: (line: string) => void
  stopping: AbortController
  servers: readonly { close(): unknown }[]
  supervisor: { stop(): Promise<void> }
}): Promise<void> {
  output('cms: stopping')
  stopping.abort()
  for (const server of servers) server.close()
  await supervisor.stop()
}

export async function serve(options: ServeOptions): Promise<void> {
  const root = resolve(options.root)
  await standaloneSite(root)
  const env = loadEnv(root)
  const database = env.DATABASE_URL ? 'postgres' : 'embedded'
  const dataDir = resolve(root, env.CMS_DATA_DIR || '.data/pglite')
  const stateFile = join(root, '.cms', 'state.json')
  const manager = await detectPackageManager(root)
  const builder = { site: root, manager, releasesDir: join(root, '.cms', 'releases') }
  const token = randomBytes(32).toString('hex')
  const output: Log = (line) => console.log(line)

  // Bound first, so releases can be told where it is.
  const routes: Record<string, (body: unknown) => unknown> = {}
  const control = createControlServer(token, routes)
  control.listen(0, '127.0.0.1')
  await once(control, 'listening')
  const controlUrl = `http://127.0.0.1:${(control.address() as AddressInfo).port}`
  const releaseEnv = releaseEnvironment({
    controlUrl,
    token,
    dataDir: database === 'embedded' ? dataDir : null,
    uploadsDir: resolve(root, env.CMS_UPLOADS_DIR || '.data/uploads'),
  })

  // Ended as cms serve stops: what each of its registry lookups waits on.
  const stopping = new AbortController()
  const supervisor = new Supervisor(
    await loadState(stateFile),
    {
      plan: (release, scope) =>
        planSite(release.dir, scope, npmView(release.dir, undefined, undefined, stopping.signal)),
      planInstall: (release, name) =>
        planInstall(release.dir, name, npmView(release.dir, undefined, undefined, stopping.signal)),
      planRemove: (release, name) => planRemove(release.dir, name),
      build: (id, changes, log) => buildRelease(builder, id, changes, log),
      migrate: (release, log) =>
        migrateRelease(release, log, {
          site: root,
          siteEnv: env,
          backup: options.backup,
          releaseEnv,
        }),
      backup: async () =>
        database === 'embedded'
          ? backupDatabase(dataDir, join(root, '.cms', 'backups'), new Date())
          : null,
      restore: (backup) => restoreDatabase(backup, dataDir),
      start: (release, log) => startRelease(release, log, { env: releaseEnv, output }),
      writeBack: (release, changes) => writeBack(builder, release, changes),
      remove: removeRelease,
      save: (state) => saveState(stateFile, state),
      output,
      now: () => new Date(),
    },
    supervisorOptions(database),
  )

  Object.assign(routes, {
    'GET /status': () => supervisor.overview(),
    'POST /check': async () => ({ notice: await supervisor.check() }),
    'POST /update': (body: unknown) => ({ notice: supervisor.update(parseUpdateRequest(body)) }),
    'POST /rollback': (body: unknown) => {
      const release = (body as { release?: unknown } | null)?.release
      if (typeof release !== 'string') throw new ControlError(400, '"release" is required')
      return { notice: supervisor.rollback(release) }
    },
    'POST /install': (body: unknown) => ({ notice: supervisor.install(packageOf(body)) }),
    'POST /remove': (body: unknown) => ({ notice: supervisor.remove(packageOf(body)) }),
    'PUT /auto-update': async (body: unknown) => {
      const mode = (body as { mode?: unknown } | null)?.mode
      if (mode !== 'off' && mode !== 'patch') {
        throw new ControlError(400, '"mode" must be "off" or "patch"')
      }
      return { notice: await supervisor.setAutoUpdate(mode) }
    },
  })

  await supervisor.start(output)
  const proxy = publicProxy(
    env,
    () => supervisor.target(),
    output,
    () => supervisor.older(),
  )
  proxy.listen(options.port, options.hostname)
  await once(proxy, 'listening')
  output(`cms: serving on http://${options.hostname}:${options.port} (${database} database)`)

  const timer = setInterval(() => {
    supervisor
      .tick()
      .catch((error: unknown) => output(`cms: update check failed: ${String(error)}`))
  }, options.checkEveryMs ?? TWELVE_HOURS)

  const shutdown = async () => {
    clearInterval(timer)
    await stopServing({ output, stopping, servers: [proxy, control], supervisor })
    process.exit(0)
  }
  process.once('SIGINT', () => void shutdown())
  process.once('SIGTERM', () => void shutdown())
}
