import { createKernel, type Env, type Kernel, type MemoryCache } from '@otwdesign/core'
import type { Database } from '@otwdesign/sdk'
import type { Site } from '../site-registry'
import {
  activePluginsFromEnv,
  migrationModeFromEnv,
  proxySettings,
  sayProxySettings,
  uploadsFromEnv,
} from './settings'
import { traceCollector } from './tracing'
import { updateServiceFromEnv } from './updates'

/** How `bootSite()` reads the environment, and what it tells the app. */
export interface BootOptions {
  env?: Env
  /** Called after an admin changes activation or settings. */
  onChange?: () => void
  /** Called when a job is queued, with the time it's due: the app wakes what runs its jobs. */
  onJobQueued?: (dueAt: Date) => void
  /** This process's cached values, shared by its kernels. */
  cacheMemory?: MemoryCache
}

/**
 * Boots the site's kernel on a database, configured from the environment as the app is. For
 * scripts that run outside Next.js, such as seeding.
 */
export function bootSite(
  site: Site,
  db: Database,
  { env = process.env, onChange, onJobQueued, cacheMemory }: BootOptions = {},
): Promise<Kernel> {
  const {
    trustProxy,
    addressFromProxy,
    addressFromPlatform,
    addressHeader,
    direct,
    nearFromProxy,
  } = proxySettings(env)
  // Said once for the process: by the site's instrumentation when the server starts, or here,
  // at the first boot, by a script or a site that has no instrumentation file.
  sayProxySettings(env)
  return createKernel({
    plugins: site.plugins,
    admin: site.admin,
    active: activePluginsFromEnv(env),
    migrations: migrationModeFromEnv(env),
    db,
    env,
    secret: env.CMS_SECRET || undefined,
    trustProxy,
    addressFromProxy,
    addressFromPlatform,
    addressHeader,
    addressNoticesSaid: true,
    directConnections: direct,
    nearFromProxy,
    // Webhooks and guarded requests stay off this machine and private networks unless told.
    allowPrivateAddresses: env.CMS_ALLOW_PRIVATE_ADDRESSES === '1',
    updates: updateServiceFromEnv(env),
    routes: site.routes,
    traces: traceCollector(),
    brand: site.brand,
    uploads: uploadsFromEnv(env),
    onChange,
    onJobQueued,
    cacheMemory,
  })
}
