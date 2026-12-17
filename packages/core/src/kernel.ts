import { randomBytes } from 'node:crypto'
import type {
  AdminIconName,
  ActionName,
  Actions,
  AdminDefinition,
  AdminPage,
  ApiRoute,
  CacheApi,
  CacheStore,
  CapabilityArgs,
  CapabilityName,
  ContentTemplate,
  ContentTypeDefinition,
  ContentView,
  MailTransport,
  SignInProviderLink,
  SignInStep,
  MediaStorage,
  Database,
  TaxonomyDefinition,
  FilterContext,
  FilterName,
  FilterValue,
  HooksApi,
  Logger,
  MetaCapabilityName,
  PageMetadata,
  PageContext,
  PageProps,
  PageRoute,
  PluginContext,
  PluginDefinition,
  RegistryName,
  RegistryOf,
  SearchParams,
  ServiceName,
  Services,
  SettingName,
  RequestSummary,
  Settings,
  SettingsPage,
  SettingsValues,
  SlotComponent,
  SlotName,
  User,
} from '@otwdesign/sdk'
import { ActionError, ForbiddenError, PageRedirect } from '@otwdesign/sdk'
import {
  actionPath,
  ADMIN_PREFIX,
  adminPath,
  actionEmbeddable,
  createActionHandler,
  SIGNED_OUT_FORM_BYTES,
  type AdminPageEntry,
  type AdminResolution,
  type ContentScreen,
  type MediaScreen,
  type InternalAction,
  type SettingsResolution,
} from './admin'
import { resolve as resolvePath } from 'node:path'
import { AdminMenu, type AdminMenuSection, type MenuIcon } from './admin-menu'
import {
  apiPath,
  checkedCors,
  dispatchApi,
  HTTP_METHODS,
  type ApiDependencies,
  type ApiEntry,
  type LimitCheck,
} from './api'
import {
  addressForList,
  clientAddress,
  clientKey,
  currentConnection,
  arrivedForwarding,
  fromUntoldProxy,
  isLoopback as isThisMachine,
  isNear,
  proxyTrust,
  proxyWords,
  readAddress,
  watchClientAddresses,
  type AddressRead,
} from './client-address'
import { countedNotices, countedWords, type Counted } from './notice-limit'
import { isPrivateNetwork } from './public-address'
import { addressHeaderName, addressNotices, NAME_THE_HEADER } from './tracing'
import { imageAddress, imageFile, imageResponse, type ImageFile } from './image-files'
import { AuthError, createAuthService, type AuthService } from './auth'
import { createSignInService, type SignInService } from './sign-in'
import { createSignInProviders } from './sign-in-providers'
import { signInActions } from './sign-in-actions'
import { DEFAULT_BRAND, type Brand } from './brand'
import { CapabilityStore, type CapabilityInfo, type RoleInfo } from './capabilities'
import { createContentService, type ContentService } from './content'
import { coreImageSizes, createMediaService, ImageSizeStore, type MediaService } from './media'
import {
  MEDIA_PATH,
  mediaActions,
  mediaDirectUploadRoutes,
  mediaListRoute,
  mediaUploadRoute,
} from './media-actions'
import { createMediaUploadService } from './media-uploads'
import { serveUpload } from './media-serve'
import { createSitemap, robots, sitemapFile, sitemapIndex, type Sitemap } from './sitemap'
import { createCacheService, createMemoryCache, type MemoryCache } from './cache'
import { registerCoreEvents } from './core-events'
import { registerCoreJobs } from './core-jobs'
import { createJobService, cronHandler, JobStore, type JobService } from './jobs'
import { createMailService, type MailService } from './mail'
import { createWebhookService, EventStore, type WebhookService } from './webhooks'
import { createSafeFetch } from './safe-fetch'
import { accountActions } from './account-actions'
import {
  accountMenu,
  accountPage,
  createAccountPages,
  type AccountCookies,
  type AccountPage,
  type AccountResolution,
} from './account-pages'
import { createAccountService, signInUrl, type AccountService } from './accounts'
import { uninstallPlan, uninstallPlugin, type UninstallPlan } from './uninstall'
import { createUsersService, UserMetaStore, type UsersService } from './users'
import { userActions } from './user-actions'
import { localStorage, UPLOADS_PATH } from './media-storage'
import { contentActions, type FailedSave } from './content-actions'
import { ContentScreenStore, type ContentScreenExtensions } from './content-screens'
import { MetaStore } from './content-meta'
import { ContentRoutes } from './content-routes'
import { TemplateStore } from './content-templates'
import { createSiteContent, type ContentResolution } from './site-content'
import { ContentTypeStore } from './content-types'
import { TaxonomyStore } from './taxonomies'
import { createTermService } from './terms'
import {
  CORE,
  coreActions,
  coreDefinition,
  registerCoreCapabilities,
  registerCoreContent,
  registerCoreSettings,
} from './core-plugin'
import { DatabaseContext } from './database'
import { PluginBootError } from './errors'
import { createFlashCodec, type Flash, type FlashCodec } from './flash'
import { HookBus } from './hooks'
import { consoleLogger, withContext } from './logger'
import { pendingMigrations, runMigrations } from './migrations'
import { isBareOrigin, isLoopback, mailOrigin, publicOrigin, type OriginPolicy } from './origins'
import { apiKeyActions } from './api-key-actions'
import { createApiKeyService, ScopeStore, type ApiKeyService } from './api-keys'
import { connectRoutes } from './connect-routes'
import { createConnectionService, type ConnectionService } from './connections'
import { createPrivacyService, PrivacyStore, type PrivacyService } from './privacy'
import { accountExporter, privacyActions } from './privacy-core'
import { checkedRateLimit, createRateLimiter } from './rate-limit'
import { parseCookies } from './session-cookie'
import { readSiteCookie, siteCookie } from './site-cookies'
import { DatabaseUpdateRequiredError, migrateSite } from './site-migrations'
import type { UpdateService } from './updates'
import {
  bumpGeneration,
  ensureSecret,
  readBootState,
  readGeneration,
  type WebhookTopics,
} from './options'
import type { HashCost } from './passwords'
import {
  activationBlockers,
  deactivationBlockers,
  displayName,
  loadActiveIds,
  saveActive,
} from './plugin-state'
import { RegistryStore } from './registries'
import { resolvePlugins, type Resolution, type SkippedPlugin } from './resolver'
import { fillPattern, paramNames, parsePattern, Router } from './router'
import { createSigner } from './signing'
import { ServiceStore } from './services'
import {
  declaredSettings,
  loadStoredSettings,
  resolveSettings,
  saveSettings,
  type Env,
  type ResolvedSetting,
  type SettingValue,
} from './settings'
import {
  pageUpdates,
  pageView,
  SettingsLayoutStore,
  type ResolvedSettingsPage,
} from './settings-pages'
import { SlotStore } from './slots'
import { currentTraceId, listenerHeaders, traced, type TraceCollector } from './tracing'
import { CORE_VERSION } from './version'

/** Why a request's visitor is unknown where nobody noted its connection. */
const UNNOTED =
  'the connection’s own address isn’t known here (this runtime doesn’t say when a request starts, as Bun’s doesn’t, the site’s own instrumentation doesn’t call the CMS’s register(), or the connection was reset before it was read), and no proxy’s word is taken from a connection that can’t be shown to be the proxy’s'
/** What puts that right: no header does. */
const RUN_ON_NODE =
  'Run the site on Node.js’s own server (next start, or a standalone build), with an instrumentation file that calls the CMS’s register() (see Hosting › Tracing).'

export interface KernelOptions {
  /** Every installed plugin (from the generated import map). */
  plugins: readonly PluginDefinition[]
  /**
   * The plugins' admin entries, where the app shows the admin (its screens and API routes).
   * Leave it out where visitors are, so admin components never reach them.
   */
  admin?: readonly AdminDefinition[]
  /**
   * Pins the active plugins and turns off activation in the admin (tests, or sites that manage
   * plugins in configuration). Without it, activation lives in the database; on first boot every
   * installed plugin is active.
   */
  active?: readonly string[]
  db: Database
  /** Environment variables, for settings that declare an `env` override. */
  env?: Env
  /** Fixed values that win over the environment and the database (tests, embedding). */
  settings?: SettingsValues
  /** Page route path overrides, e.g. `{ 'commerce.product': '/p/:slug' }`. */
  routes?: Readonly<Record<string, string>>
  /** Extra origins allowed to send unsafe API requests. */
  allowedOrigins?: readonly string[]
  /**
   * A reverse proxy the site trusts sits in front (cms serve sets this): take the visitor's
   * origin from X-Forwarded-Host and X-Forwarded-Proto.
   */
  trustProxy?: boolean
  /**
   * Where that proxy connects from (`CMS_TRUST_PROXY`'s ranges), beside this machine; unset,
   * this machine only. Its word, for the visitor and for the site's own address, is taken from
   * those connections only: see `ProxyTrust`.
   */
  trustedProxies?: readonly string[]
  /**
   * Whether a visitor's address is what a proxy says in `addressHeader`: behind a proxy the
   * site trusts, or on a platform that is one. Defaults to `trustProxy`.
   */
  addressFromProxy?: boolean
  /**
   * The one header the proxy in front writes the visitor's address in (`x-real-ip`,
   * `x-forwarded-for`, `cf-connecting-ip`): only it is believed. Without it no header is, and
   * every visitor behind the proxy is counted as the proxy; the site says so when it starts.
   */
  addressHeader?: string
  /**
   * The site has already said what `addressNotices()` gives for these settings, when its
   * server started: the kernel then doesn't say it again at boot.
   */
  addressNoticesSaid?: boolean
  /**
   * The proxy in front is the CMS's own (`cms serve`): where the visitor isn't known, its log
   * says why, and its environment is where a proxy in front of it is named.
   */
  underServe?: boolean
  logger?: Logger
  /** Throw when a plugin fails to boot instead of booting without it. Use in tests and CI. */
  strict?: boolean
  coreVersion?: string
  /** Signs flash messages. Defaults to a random secret stored in the database. */
  secret?: string
  /** Runs after the admin changes activation or settings, so the app can reboot its kernel. */
  onChange?: () => void
  /**
   * Runs when a job has been queued and its transaction committed, with the time it's due, so
   * the app can wake what runs its jobs (`kernel.jobs.runDue()`).
   */
  onJobQueued?: (dueAt: Date) => void
  /**
   * What sends webhook deliveries and plugins' guarded requests (`cms.http.safeFetch`), once
   * their address has been checked. Defaults to a connection pinned to that address; tests give
   * their own.
   */
  fetch?: typeof fetch
  /** Every address a name leads to, for that check. Defaults to the system's resolver. */
  lookup?: (host: string) => Promise<readonly string[]>
  /**
   * Lets webhooks and guarded requests reach this machine and private networks: development and
   * intranets. `CMS_ALLOW_PRIVATE_ADDRESSES=1` sets it for a deploy.
   */
  allowPrivateAddresses?: boolean
  /**
   * This server's cached values (`createMemoryCache()`), for the app to share between its
   * kernels, so what one deletes is gone for the others. Without it, the kernel has its own.
   */
  cacheMemory?: MemoryCache
  /** `fast` lowers the password hashing cost. Only for test suites. */
  passwordHashing?: HashCost
  /**
   * `startup` (default) applies pending migrations when the site boots. `deploy` never does: run
   * `cms migrate` when deploying. Until then plugins with pending migrations stay off, and pending
   * core migrations stop the boot with `DatabaseUpdateRequiredError`.
   */
  migrations?: 'startup' | 'deploy'
  /** How this site applies updates from the admin (Dashboard › Updates), if it can. */
  updates?: UpdateService
  /** The name the admin shows for the CMS. Defaults to DEFAULT_BRAND. */
  brand?: Brand
  /**
   * Collects request traces, when the site loads the CMS's instrumentation. A plugin that calls
   * `cms.traces.enable()` turns recording on.
   */
  traces?: TraceCollector
  /**
   * Where uploads are kept on disk unless a plugin provides storage (default `.data/uploads`), and
   * the largest file one upload may be (default 64 MB).
   */
  uploads?: { dir?: string; maxBytes?: number }
}

export interface ResolvedPage {
  key: string
  pluginId: string
  props: PageProps<unknown>
  Component: PageRoute<unknown>['component']
  metadata(): Promise<PageMetadata>
  /** What the page named of what it shows, for a page cache to forget it by. */
  tags: readonly string[]
  /** Whether the page said it's its visitor's own, never to be kept for another. */
  personal: boolean
}

export interface PluginStatus {
  id: string
  name: string
  version: string
  description?: string
  requires: Readonly<Record<string, string>>
  /** `failed`: switched on, but it (or something it needs) didn't load. */
  status: 'active' | 'inactive' | 'failed'
  reason?: string
  /** Why it can't be activated (when inactive) or deactivated (when on) right now. */
  blockers: string[]
}

export interface Kernel {
  readonly coreVersion: string
  readonly brand: Brand
  /** Loaded plugin ids, in load order. */
  readonly active: readonly string[]
  readonly skipped: readonly SkippedPlugin[]
  /** Plugins kept off because their migrations haven't run (`migrations: 'deploy'`). */
  readonly databaseUpdates: readonly string[]
  /** The site's update service, for Dashboard › Updates; `null` when it has none. */
  readonly updates: UpdateService | null
  readonly warnings: readonly string[]
  readonly db: Database
  /** Changes when the admin changes activation or settings. */
  readonly generation: number
  /** `pinned` when the active set comes from configuration rather than the admin. */
  readonly activation: 'database' | 'pinned'
  /** False once activation or settings changed after this kernel booted. */
  isCurrent(): Promise<boolean>
  isActive(pluginId: string): boolean
  transaction<T>(fn: (db: Database) => Promise<T>): Promise<T>
  applyFilters<K extends FilterName>(
    name: K,
    value: FilterValue<K>,
    context: FilterContext<K>,
  ): Promise<FilterValue<K>>
  doAction<K extends ActionName>(name: K, payload: Actions[K]): Promise<void>
  service<K extends ServiceName>(name: K): Services[K]
  registry<K extends RegistryName>(name: K): RegistryOf<K>
  setting<K extends SettingName>(key: K): Settings[K] | undefined
  url(name: string, params?: Record<string, string>): string
  /**
   * Matches a page route and runs its loader. `null` means 404. `user` looks up who's asking,
   * when the page asks; without it, nobody is signed in. A loader may throw `PageRedirect` (as
   * `requireUser()` does for a signed-out visitor) or `ForbiddenError`, for the caller to answer.
   */
  resolvePage(
    pathname: string,
    searchParams?: SearchParams,
    options?: {
      user?: () => Promise<User | null>
      /** The request's cookies and headers, asked for only once a page matches. */
      request?: () => Promise<{ cookie(name: string): string | undefined; headers: Headers }>
    },
  ): Promise<ResolvedPage | null>
  slot<K extends SlotName>(name: K): SlotComponent<K>[]
  handleApi(request: Request): Promise<Response>

  readonly auth: AuthService
  /** Sign-ins held for a plugin's sign-in step, for the screen that asks for their code. */
  readonly signIns: SignInService
  /** Content types and their entries, for the admin's screens and the site's pages. */
  readonly content: ContentService
  /** The media library. */
  readonly media: MediaService
  /** Sending email, through the transport a plugin provides. */
  readonly mail: MailService
  /** The job queue: what a runner calls, and what Tools › Scheduled Actions lists. */
  readonly jobs: JobService
  /** Events and the webhooks they're sent to: Settings › Webhooks. */
  readonly webhooks: WebhookService
  /** What deleting an installed plugin's data would remove; `null` when it isn't installed. */
  uninstallPlan(pluginId: string): Promise<UninstallPlan | null>
  /** `cms.cache` for the site's own code: its keys are apart from every plugin's. */
  readonly cache: Omit<CacheApi, 'store'>
  /** People's own accounts: signing up, resetting passwords, changing their details. */
  readonly accounts: AccountService
  /** Users and the fields plugins give them. */
  readonly users: UsersService
  /** What the site keeps about a person: the export and the erasure of one person's data. */
  readonly privacy: PrivacyService
  /** API keys: making, listing and ending them. Requests are checked in `handleApi`. */
  readonly apiKeys: ApiKeyService
  /** Connected sites: a customer's say-so that another site may see their account. */
  readonly connections: ConnectionService
  /** The account page at a site path (`/account`, its reset and email pages), or `null`. */
  resolveAccount(
    pathname: string,
    searchParams: SearchParams,
    user: User | null,
    cookies?: AccountCookies,
  ): Promise<AccountResolution | null>
  /** The sign-in pages' buttons for other services, such as "Continue with Google"; often none. */
  signInProviders(screen: 'admin' | 'account', next: string | null): SignInProviderLink[]
  /** The largest file one upload may be, in bytes. */
  readonly maxUploadBytes: number
  /**
   * Set when the storage takes files straight from the browser: those of `minBytes` or more go
   * there. `null` with the disk, where every upload goes through the site.
   */
  readonly directUploads: { minBytes: number } | null
  /** Answers a request for an upload, `/uploads/{key}`, from the storage. */
  serveUpload(request: Request, key: string): Promise<Response>
  /**
   * Answers `/sitemap.xml`, the index, when `parts` is left out, and otherwise the file under
   * `/sitemaps/` those parts name: a 404 when there's no such file.
   */
  sitemap(request: Request, parts?: readonly string[]): Promise<Response>
  /** Answers `/robots.txt`: keeps crawlers out of the admin and the API, and names the sitemap. */
  robots(request: Request): Response
  can<C extends CapabilityName | MetaCapabilityName>(
    user: User | null,
    capability: C,
    ...args: CapabilityArgs<C>
  ): boolean
  roles(): RoleInfo[]
  /**
   * The roles `user` may give: to `target`, or to a new user without one. None for themselves,
   * for someone whose role allows more than theirs, or without `core.manage_users`.
   */
  rolesToGive(user: User, target?: User): RoleInfo[]
  capabilities(): CapabilityInfo[]
  plugins(): PluginStatus[]
  /** A settings page by qualified name, such as `core.general`, for this user. */
  settingsPage(key: string, user: User): SettingsResolution
  resolveAdminPage(
    pathname: string,
    searchParams: SearchParams,
    user: User,
  ): Promise<AdminResolution>
  adminMenu(user: User): AdminMenuSection[]
  /** The columns, meta boxes, row actions and bulk actions plugins add to a content type's screens. */
  contentScreens(type: string): ContentScreenExtensions
  /**
   * The form of a save that failed, by the id its redirect carried (`?failed=`), with what the
   * boxes' checks found: only for the person who sent it and the entry it was for, for ten
   * minutes. `null` otherwise.
   */
  failedSave(
    id: unknown,
    user: User,
    type: string,
    entryId: string | null,
  ): Promise<{ form: FormData; errors: Record<string, string> } | null>
  /**
   * The content at a site path, after plugins' routes: a preview, the homepage, an archive, a
   * page, a post. `null` when there's none this user may see.
   */
  resolveContent(
    pathname: string,
    searchParams: SearchParams,
    user: User | null,
  ): Promise<ContentResolution | null>
  /** A plugin's template for a view of a type or taxonomy, if one replaces the default. */
  contentTemplate(view: ContentView, name: string): ContentTemplate['component'] | undefined
  adminUrl(name: string, params?: Record<string, string>): string
  actionUrl(pluginId: string, name: string): string
  readFlash(value: string | string[] | undefined): Flash | null
}

interface PageEntry {
  pluginId: string
  route: PageRoute<unknown>
}

/** State read once per `createKernel()`, shared by the recovery-mode reboots. */
interface Prepared {
  options: KernelOptions
  logger: Logger
  db: DatabaseContext
  generation: number
  /** Who is told of which event, read with the generation. */
  webhookTopics: WebhookTopics
  flash: FlashCodec
  /** The site's own secret, for what it signs: flash messages, a provider sign-in's cookie. */
  secret: string
  configured: readonly string[]
  stored: ReadonlyMap<string, unknown>
  databaseUpdates: readonly string[]
  /** The admin entries by plugin id; empty where the admin isn't loaded. */
  adminEntries: ReadonlyMap<string, AdminDefinition>
}

/** Used by trial boots, which test values before they are stored. */
interface StartOptions {
  stored?: ReadonlyMap<string, unknown>
}

const ROUTE_NAME = /^[a-z][a-z0-9-]*$/
const RESERVED_PATHS = ['/api', '/_next', '/admin', UPLOADS_PATH]
/** Where uploads go without `uploads.dir` or a plugin's storage, relative to the site. */
const DEFAULT_UPLOADS_DIR = '.data/uploads'
/** The largest upload without `uploads.maxBytes`: 64 MB. */
const DEFAULT_MAX_UPLOAD = 64 * 1024 * 1024
/** What one API key may ask for: ten requests a second, kept up. */
const API_KEY_LIMIT = { limit: 600, windowSeconds: 60 }
/** How many wrong API keys one address may send before it waits. */
const WRONG_KEY_LIMIT = { limit: 20, windowSeconds: 300 }
const APP = 'app'
const PINNED = 'Plugins are switched on in the site configuration, so they cannot be changed here.'

/**
 * Boots the plugins. If one fails to migrate or set up, the kernel boots again without it (and
 * without anything that requires it), like WordPress recovery mode, unless `strict` is set.
 */
export async function createKernel(options: KernelOptions): Promise<Kernel> {
  return traced('kernel boot', { 'otw.kind': 'boot' }, () => startKernel(options, {}))
}

async function startKernel(options: KernelOptions, start: StartOptions): Promise<Kernel> {
  const logger = options.logger ?? consoleLogger
  const db = new DatabaseContext(options.db)
  const atDeploy = options.migrations === 'deploy'
  if (atDeploy) {
    const pending = await pendingMigrations(db, [coreDefinition])
    if (pending.length > 0) throw new DatabaseUpdateRequiredError(pending)
  } else {
    await runMigrations(db, [coreDefinition], logger)
  }
  // Read the generation before the state it guards, so a change in between triggers a reboot.
  const { generation, webhookTopics, pluginsInitialized } = await readBootState(db.root)
  const secret = options.secret ?? (await ensureSecret(db.root))
  const prepared: Prepared = {
    options,
    logger,
    db,
    generation,
    webhookTopics,
    flash: createFlashCodec(secret),
    secret,
    configured:
      options.active ??
      (await loadActiveIds(db.root, options.plugins, pluginsInitialized || undefined)),
    stored: start.stored ?? (await loadStoredSettings(db.root)),
    databaseUpdates: [],
    adminEntries: adminEntriesByPlugin(options),
  }
  const failed = new Map<string, string>()
  if (atDeploy) {
    // Off until their migrations run, as WooCommerce waits for "Update database".
    const configured = options.plugins.filter((plugin) => prepared.configured.includes(plugin.id))
    const pending = new Map<string, string[]>()
    for (const key of await pendingMigrations(db, configured)) {
      const id = key.slice(0, key.indexOf('/'))
      pending.set(id, [...(pending.get(id) ?? []), key])
    }
    for (const [id, keys] of pending) {
      failed.set(
        id,
        `Needs a database update (${keys.join(', ')}). Run \`node cms.mjs migrate\`, or update it from the admin.`,
      )
      logger.warn(`Plugin "${id}" is waiting for a database update`, { plugin: id, pending: keys })
    }
    prepared.databaseUpdates = [...pending.keys()]
  }

  for (;;) {
    try {
      return await boot(
        prepared,
        prepared.configured.filter((id) => !failed.has(id)),
        failed,
      )
    } catch (error) {
      if (!(error instanceof PluginBootError) || options.strict) throw error
      logger.error(`Booting without plugin "${error.pluginId}"`, { plugin: error.pluginId, error })
      failed.set(error.pluginId, error.message)
    }
  }
}

/** The admin entries by plugin id, each for an installed plugin, one per plugin. */
function adminEntriesByPlugin({
  plugins,
  admin = [],
}: KernelOptions): ReadonlyMap<string, AdminDefinition> {
  const installed = new Set(plugins.map((plugin) => plugin.id))
  const entries = new Map<string, AdminDefinition>()
  for (const entry of admin) {
    const id = entry.plugin.id
    if (!installed.has(id)) throw new Error(`Admin entry for "${id}", which isn't installed`)
    if (entries.has(id)) throw new Error(`Plugin "${id}" has two admin entries`)
    entries.set(id, entry)
  }
  return entries
}

/** Admin slots: the core's (`admin.*`) and plugins' (`*.admin.*`), which only the admin shows. */
function isAdminSlot(name: string): boolean {
  return name.startsWith('admin.') || name.includes('.admin.')
}

async function boot(
  prepared: Prepared,
  activeIds: readonly string[],
  failed: ReadonlyMap<string, string>,
): Promise<Kernel> {
  const { options, logger, db } = prepared
  const coreVersion = options.coreVersion ?? CORE_VERSION
  const resolution = resolvePlugins(options.plugins, activeIds, coreVersion)
  const skipped = [...[...failed].map(([id, reason]) => ({ id, reason })), ...resolution.skipped]
  for (const { id, reason } of resolution.skipped) {
    logger.warn(`Plugin "${id}" not loaded: ${reason}`)
  }
  for (const warning of resolution.warnings) logger.warn(warning)

  if (options.migrations !== 'deploy') await runMigrations(db, resolution.order, logger)

  const settings = resolveSettings({
    declared: [coreDefinition, ...resolution.order].flatMap((plugin) =>
      declaredSettings(plugin.id, plugin.settings),
    ),
    env: options.env ?? {},
    stored: prepared.stored,
    overrides: options.settings ?? {},
  })
  for (const warning of settings.warnings) logger.warn(warning)
  const values = settings.values as SettingsValues
  const trusts = proxyTrust(options.trustedProxies)
  const proxyInFront = options.trustProxy ?? false
  const origins: OriginPolicy = {
    // Asked of each request: the proxy's word for the site's own address is taken from the
    // proxy's connections only, as its word for the visitor is.
    get trustProxy() {
      return proxyInFront && trusts(currentConnection())
    },
    siteUrl: () => values['site.url'],
    allowedOrigins: options.allowedOrigins ?? [],
  }
  const settingsByKey = new Map(settings.settings.map((setting) => [setting.key, setting]))

  /**
   * Fills in an empty Site address with the address an administrator works at. Links in the
   * site's emails carry tokens, and must not follow whatever host a stranger's request names:
   * an administrator's browser sends its session only to the site's real address.
   */
  let adopting = false
  const adoptSiteAddress = async (user: User, origin: string): Promise<void> => {
    if (adopting || values['site.url']) return
    if (!stores.capabilities.can(user, 'core.manage_settings')) return
    // A developer's own machine is nobody's public address.
    if (!isBareOrigin(origin) || isLoopback(new URL(origin).hostname)) return
    adopting = true
    try {
      await saveSettings(db.root, new Map([['site.url', origin]]))
      // This kernel uses it at once; the others pick it up with the change.
      values['site.url'] = origin
      await bumpGeneration(db.root)
      options.onChange?.()
      logger.info('The Site address was empty and is now the address an administrator uses', {
        address: origin,
      })
    } finally {
      adopting = false
    }
  }
  /** The site's address: the one in Settings, or else the one this request came to. */
  const siteOrigin = (request: Request) => {
    const site = origins.siteUrl()
    return new URL(site && URL.canParse(site) ? site : publicOrigin(request, origins.trustProxy))
      .origin
  }
  /** Whether the site is reached over https, as this request reached it: for its cookies. */
  const secureFor = (request: Request) => new URL(siteOrigin(request)).protocol === 'https:'
  // Routes and form actions with a rate limit count each visitor by the address their request
  // comes from. A site's instrumentation starts the noting of connections when the server
  // starts; a site without it starts when this kernel has booted.
  const rateLimits = createRateLimiter(() => db.root)
  const addressFromProxy = options.addressFromProxy ?? options.trustProxy ?? false
  const addressHeader = addressHeaderName(options.addressHeader)
  // A site says these when its server starts (its instrumentation does, before any request).
  // A kernel booted another way, by a script or a test, says them itself.
  if (!options.addressNoticesSaid) {
    for (const notice of addressNotices(addressFromProxy, options.addressHeader)) {
      logger.error(notice)
    }
  }
  let saidUnknown = 0
  let saidUnnamed = false
  let saidNoAddress = 0
  /** Where a proxy in front is named, for whoever reads the log. */
  const whereToName = options.underServe
    ? 'This site runs under cms serve, which says in its own log why it could not name the visitor: a proxy in front of it is named in the environment of cms serve (CMS_TRUST_PROXY=1 and CMS_ADDRESS_HEADER).'
    : NAME_THE_HEADER
  /** Why the address known for a request is the proxy's and not the visitor's. */
  const notTheVisitors = () => {
    if (!addressHeader) return 'CMS_ADDRESS_HEADER names no header'
    return options.underServe
      ? 'cms serve did not name the visitor'
      : `the header CMS_ADDRESS_HEADER names (${addressHeader}) held no address`
  }
  const addressOf = (request: Request) =>
    readAddress(request.headers, addressFromProxy, addressHeader, trusts)
  // The operator's lines about where requests come from say what happened and how often,
  // never from where (`countedNotices()`): an address a line names is one a stranger can
  // make it name, and the advice beside it would lead to trusting the stranger.
  /**
   * Each kind's line as a count, naming nothing of any one request: said where a window ends
   * with requests not yet said, as well as with the next such request (round ten's o2,
   * finding 5). Filled in below, beside each line.
   */
  const addressTexts = new Map<string, (said: Counted) => string>()
  const addressLines = countedNotices(600_000, {
    flush: (kind, said) => {
      const text = addressTexts.get(kind)
      if (text) logger.error(text(said))
    },
  })
  // Whose word the site takes, as this site was told: said in the lines below.
  const trustedWhere =
    options.trustedProxies && options.trustedProxies.length > 0
      ? `this machine and the ${options.trustedProxies.length === 1 ? 'range' : `${options.trustedProxies.length} ranges`} CMS_TRUST_PROXY lists`
      : 'this machine'
  const listItsAddresses =
    'If a proxy of yours connects from elsewhere (another container, a load balancer, a CDN), list the addresses and ranges it connects from in CMS_TRUST_PROXY, from your network’s settings or as its provider publishes them, never an address read from a log (see Hosting › Reverse proxy).'
  const setIt =
    'set CMS_TRUST_PROXY=1 for one on this machine (nginx or Caddy beside the site), or to the addresses it connects from for one elsewhere, and name the header it writes with CMS_ADDRESS_HEADER (see Hosting › Reverse proxy)'
  /** The line about a proxy nobody told the site of; only the first names the headers seen. */
  const untoldWords = (said: Counted, words?: readonly string[]) =>
    `${countedWords(said, 'A request', 'requests')} came from this machine or a private network carrying a proxy’s headers${words ? ` (${words.join(', ')})` : ''}, and the site trusts no proxy. If a proxy of yours is in front, every visitor is counted as that proxy and they share each rate limit: ${setIt}. If nothing of yours is in front, nothing needs doing.`
  addressTexts.set('untold', (said) => untoldWords(said))
  /**
   * Said where an address decides something and the request looks as if a proxy nobody told
   * the site of had passed it on: it came from this machine or a private network carrying a
   * proxy's headers. Every visitor is then that proxy for a limit, and only the operator can
   * say whether one is there. The headers looked for are the common ones: a proxy that
   * writes another is not seen here, and nothing is decided by this.
   */
  const sayUntoldProxy = (request: Request, read: AddressRead) => {
    // This machine or a private network, as the line says: not 6to4, Teredo or a range kept for
    // another use, which aren't the internet's either and carry its callers.
    const { address } = read
    if (addressFromProxy || address === null) return
    // The internet's answer is kept (`isNear`): most requests stop at it.
    if (!isNear(address) || (!isThisMachine(address) && !isPrivateNetwork(address))) return
    const words = proxyWords(request.headers, read.forwardedFor, addressHeader, arrivedForwarding())
    if (!fromUntoldProxy(read, words)) return
    const said = addressLines.see('untold')
    if (!said) return
    // Only the first names headers: a count names none, as it names no address (round ten's
    // o1, finding 2: a count named the last request's).
    logger.error(said.since === null ? untoldWords(said, words) : untoldWords(said))
  }
  // A request asked about twice (a key's list, then a limit) is one request in the count.
  const counted = new WeakSet<Request>()
  const pastWords = (said: Counted) =>
    `${countedWords(said, 'A request', 'requests')} from a connection the site takes no proxy’s word from carried ${addressHeader}, and ${said.since === null ? 'was' : 'were'} counted as that connection: the site takes it from ${trustedWhere} only. ${listItsAddresses}`
  addressTexts.set('past proxy', pastWords)
  /**
   * Said where a request reached a site that trusts a proxy from a connection that proxy's
   * word isn't taken from, carrying the header that names the visitor: a caller past the
   * proxy, or a proxy of the operator's that connects from elsewhere and isn't listed.
   * `x-forwarded-for` counts only where the request arrived with it: the framework fills it
   * in on every other.
   */
  const sayPastProxy = (request: Request, read: AddressRead) => {
    if (!read.pastProxy || !addressHeader || counted.has(request)) return
    const carried =
      addressHeader === 'x-forwarded-for'
        ? read.forwardedFor === true
        : request.headers.has(addressHeader)
    if (!carried) return
    counted.add(request)
    const said = addressLines.see('past proxy')
    if (!said) return
    logger.error(pastWords(said))
  }
  /** How a refused post's line begins: what was refused, and why the site's own address was. */
  const refusedPost = (said: Counted) =>
    `${countedWords(said, 'A post', 'posts')} from the site’s own address, as the forwarding headers ${said.since === null ? 'it' : 'they'} came with describe it, ${said.since === null ? 'was' : 'were'} refused as not from one of the site’s own pages: the site has no Site address (SITE_URL), so it took its own from the connection`
  addressTexts.set(
    'refused, untold',
    (said) =>
      `${refusedPost(said)}, and it trusts no proxy, whose word would have said that address. If a proxy of yours is in front, every form posted through it is refused until you do one of two things: ${setIt}; or set SITE_URL to the site’s address.`,
  )
  addressTexts.set(
    'refused, past proxy',
    (said) =>
      `${refusedPost(said)}, and ${said.since === null ? 'it' : 'they'} came from a connection it takes no proxy’s word from (it takes it from ${trustedWhere} only). Set SITE_URL to the site’s address, which needs no proxy’s word. ${listItsAddresses}`,
  )
  addressTexts.set(
    'refused, unnoted',
    (said) =>
      `${refusedPost(said)}, and ${UNNOTED}. Set SITE_URL to the site’s address, or ${RUN_ON_NODE.charAt(0).toLowerCase()}${RUN_ON_NODE.slice(1)}`,
  )
  const firstWord = (value: string | null) => value?.split(',')[0]?.trim() || undefined
  /**
   * Said where a post is refused as not from one of the site's own pages, and only for one a
   * proxy's word would have let through: the site has no Site address, so it took its own
   * from the connection, and the post's Origin is the address the forwarding headers it
   * arrived with describe. An honest page behind a proxy whose word wasn't taken. A stranger's
   * page, a script's post, a site with a Site address are said nothing: the line said its
   * remedies of every refused post (round ten's o1, finding 1). It names no header (o1, 2).
   */
  const crossOrigin = (request: Request) => {
    if (values['site.url']) return
    const origin = request.headers.get('origin')
    if (!origin || !URL.canParse(origin)) return
    const read = addressOf(request)
    // Where nothing noted the request, a header can't be told from the framework's fill.
    const arrived = arrivedForwarding()
    const host =
      arrived === null || arrived.host
        ? firstWord(request.headers.get('x-forwarded-host'))
        : undefined
    const proto =
      arrived === null || arrived.proto
        ? firstWord(request.headers.get('x-forwarded-proto'))
        : undefined
    if (!host && !proto) return
    const own = new URL(request.url)
    const described = `${proto ?? own.protocol.slice(0, -1)}://${host ?? request.headers.get('host') ?? own.host}`
    if (!URL.canParse(described) || new URL(described).origin !== new URL(origin).origin) return
    let kind: string
    if (read.address === null) kind = 'refused, unnoted'
    else if (addressFromProxy) {
      if (!read.pastProxy) return
      kind = 'refused, past proxy'
    } else {
      // This machine or a private network, where a proxy beside the site would be.
      if (!isThisMachine(read.address) && !isPrivateNetwork(read.address)) return
      kind = 'refused, untold'
    }
    const said = addressLines.see(kind)
    if (said) logger.error(addressTexts.get(kind)!(said))
  }
  /**
   * The doubt about a request from this machine with nothing of a proxy's (`AddressRead.local`):
   * a proxy beside the site that writes none of the headers looks the same.
   */
  const proxyHereWritesNothing = (said: Counted) =>
    `If ${said.since === null ? 'it' : 'they'} came through a proxy of yours on this machine, that proxy writes none of the headers it should: make it write ${addressHeader} on every request (see Hosting › Reverse proxy).`
  addressTexts.set(
    'local',
    (said) =>
      `${countedWords(said, 'A request', 'requests')} from this machine that carried none of a proxy’s headers ${said.since === null ? 'was' : 'were'} counted as this machine’s own (a script or a health check); behind a proxy that writes none, every visitor shares one count. ${proxyHereWritesNothing(said)}`,
  )
  const limited: LimitCheck = async (request, what, limit, how) => {
    const read = addressOf(request)
    const { address, visitor } = read
    sayUntoldProxy(request, read)
    sayPastProxy(request, read)
    if (read.local && how !== 'give-back') {
      const said = addressLines.see('local')
      if (said) logger.error(addressTexts.get('local')!(said), { route: what })
    }
    if (how === 'give-back') {
      await rateLimits.giveBack(what, clientKey(address), limit)
      return null
    }
    if (addressFromProxy && !addressHeader && !saidUnnamed) {
      saidUnnamed = true
      // Once more where it bites: the first limit that is asked counts everyone together.
      logger.error(
        `A rate limit is counting every visitor as the proxy, so one visitor can use up everyone’s: CMS_ADDRESS_HEADER names no header. ${NAME_THE_HEADER}`,
        { route: what },
      )
    }
    // A request nobody noted was said above, as what it is: not one counted as the proxy.
    if (
      addressFromProxy &&
      addressHeader &&
      !visitor &&
      !read.unnoted &&
      Date.now() - saidNoAddress > 60_000
    ) {
      saidNoAddress = Date.now()
      // The operator named a header and this request came without it: a proxy that doesn't
      // write that one, or a request that didn't come by the proxy. Counted with the proxy.
      logger.error(
        `A rate limit counted a request as the proxy: ${notTheVisitors()}. ${options.underServe ? '' : 'If your proxy doesn’t set that header on every request, every visitor shares one count, and one who writes it is believed. '}${whereToName}`,
        { route: what },
      )
    }
    if (address === null && Date.now() - saidUnknown > 60_000) {
      saidUnknown = Date.now()
      // Without an address every visitor is counted as one: the limit still holds against a
      // flood, and one visitor can use up everyone's. Loud, so it's put right. A header
      // doesn't help here: no proxy's word is taken from a connection nobody noted.
      logger.error(
        `A rate limit could not tell where a request came from: ${UNNOTED}. Such requests share one count. ${RUN_ON_NODE}`,
        { route: what },
      )
    }
    const answer = await rateLimits.take(what, clientKey(address), limit)
    return answer.allowed ? null : answer.retryAfterSeconds
  }
  /**
   * The address a key's list of allowed addresses is asked about, or `null`, which no list
   * allows: `addressForList()` says when. Counting a visitor as the proxy costs them a shared
   * limit; allowing them as the proxy, or by an address they wrote into a header, would open
   * a key that is good "only from the server" to everyone.
   */
  const addressToAllow = (request: Request): string | null => {
    // A refusal says itself why (`keyRefusedByAddress()`), a proxy nobody named included; a
    // caller past the proxy is said as it is where a limit is asked.
    const read = addressOf(request)
    sayPastProxy(request, read)
    const answer = addressForList(read)
    return 'address' in answer ? answer.address : null
  }
  // Each reason counted apart, so one doesn't keep the other out of the log; never by address:
  // a line that named the caller's beside "list your proxy's addresses" let a stranger with a
  // stolen key be listed as the proxy (round nine's n2).
  const keyTexts = new Map<string, (said: Counted) => string>()
  const keyRefusals = countedNotices(600_000, {
    flush: (kind, said) => {
      const text = keyTexts.get(kind)
      if (text) logger.error(text(said))
    },
  })
  const keyRefused = (said: Counted) =>
    `${countedWords(said, 'A request', 'requests')} with an API key that is only good from some addresses ${said.since === null ? 'was' : 'were'} refused`
  const theyCame = (said: Counted) => (said.since === null ? 'it' : 'they')
  // One kind for each text, so that a count says what each of its requests was.
  keyTexts.set(
    'local',
    (said) =>
      `${keyRefused(said)}: ${theyCame(said)} came from this machine carrying none of a proxy’s headers, taken for this machine’s own (a script or a health check), and a key’s list takes addresses of the internet only: such a caller uses a key without a list. ${proxyHereWritesNothing(said)}`,
  )
  keyTexts.set(
    'unknown',
    (said) =>
      `${keyRefused(said)}: behind the proxy the visitor’s address isn’t known, because ${notTheVisitors()}. ${whereToName}`,
  )
  keyTexts.set('unknown, unnoted', (said) => `${keyRefused(said)}: ${UNNOTED}. ${RUN_ON_NODE}`)
  const nearWords = (said: Counted, byHeader: boolean) =>
    `${keyRefused(said)}: ${theyCame(said)} came from an address that isn’t the internet’s (this server, a private network, or a range kept for another use)${byHeader ? `, by the proxy’s header (${addressHeader})` : ''}, and a key’s list takes addresses of the internet only. ${
      byHeader || addressFromProxy
        ? 'A caller on the server or its network uses a key without a list.'
        : 'If a proxy of yours is in front, every visitor arrives from it: list the addresses it connects from in CMS_TRUST_PROXY (1 for one on this machine), from your network’s settings, never an address read from a log, and name the header it writes with CMS_ADDRESS_HEADER. A caller on the server or its network uses a key without a list.'
    }`
  keyTexts.set('near', (said) => nearWords(said, false))
  keyTexts.set('near, said', (said) => nearWords(said, true))
  /** Why a key with a list was refused, for the operator. */
  const keyRefusedByAddress = (request: Request) => {
    const read = addressOf(request)
    const answer = addressForList(read)
    // An address that was read and isn't on the key's list is the key's own business.
    if ('address' in answer) return
    const kind = read.local
      ? 'local'
      : answer.refused === 'unknown'
        ? addressFromProxy && !read.unnoted
          ? 'unknown'
          : 'unknown, unnoted'
        : read.said
          ? 'near, said'
          : 'near'
    const said = keyRefusals.see(kind)
    if (said) logger.error(keyTexts.get(kind)!(said))
  }

  let sealed = false
  const assertOpen = (what: string) => {
    if (sealed) throw new Error(`Cannot register ${what} after boot; register it in setup()`)
  }
  const stores = {
    hooks: new HookBus({ logger, isolate: (fn) => db.isolate(fn), assertOpen }),
    registries: new RegistryStore(assertOpen),
    services: new ServiceStore(assertOpen),
    slots: new SlotStore(assertOpen),
    capabilities: new CapabilityStore(assertOpen, (capability, pluginId, error) =>
      logger.error('Capability check failed; denying', { capability, plugin: pluginId, error }),
    ),
    pages: new Router<PageEntry>(),
    accountPages: [] as AccountPage[],
    apis: new Router<ApiEntry>(),
    adminPages: new Router<AdminPageEntry>(),
    menu: new AdminMenu(),
    settingsLayout: new SettingsLayoutStore(
      assertOpen,
      new Map(settings.settings.map((setting) => [setting.key, setting.pluginId])),
    ),
  }
  // Placed once every plugin has set up; actions read it only after boot.
  let settingsPages = new Map<string, ResolvedSettingsPage>()
  const installed = new Map(options.plugins.map((plugin) => [plugin.id, plugin]))
  const activeSet = new Set(resolution.order.map((plugin) => plugin.id))
  const overridesUsed = new Set<string>()
  // Who read each setting while setting up: only they can fail to start on a new value.
  const startupReaders = new Map<string, Set<string>>()
  let settingUp: string | undefined
  let tracingRequested = false
  const traceListeners: ((request: RequestSummary) => void)[] = []
  const traceHeaders = new Set<string>()
  const requiredCapabilities: { what: string; capability: string }[] = []
  const auth = createAuthService(db, {
    roleExists: (role) => stores.capabilities.hasRole(role),
    roleCovers: (by, role) => stores.capabilities.covers(by, role),
    hashCost: options.passwordHashing,
    deleting: (user, reassignTo) => stores.hooks.doAction('user.deleting', { user, reassignTo }),
    deleted: (user, reassignTo) => stores.hooks.doAction('user.deleted', { user, reassignTo }),
  })
  let signInStep: { pluginId: string; step: SignInStep } | null = null
  const signIns = createSignInService({
    db,
    auth,
    step: () => signInStep?.step ?? null,
    message: (error) => (error instanceof ActionError ? error.message : null),
  })
  /** A plugin's sign-in step: one, so a person is asked for one code, by one plugin's rules. */
  const provideSignInStep = (pluginId: string, step: SignInStep) => {
    assertOpen(`sign-in step from "${pluginId}"`)
    if (signInStep) {
      throw new Error(
        `Plugin "${pluginId}" adds a sign-in step, but "${signInStep.pluginId}" already does; only one can`,
      )
    }
    if (!step || typeof step.methods !== 'function' || typeof step.verify !== 'function') {
      throw new TypeError(`The sign-in step from "${pluginId}" needs methods() and verify()`)
    }
    signInStep = { pluginId, step }
  }
  // Signing in at another service, such as Google: plugins add the providers.
  const signInProviders = createSignInProviders({
    db,
    signIns,
    flash: prepared.flash,
    secret: prepared.secret,
    origins,
    logger,
    roleExists: (role) => stores.capabilities.hasRole(role),
    canUseAdmin: (user) => stores.capabilities.can(user, 'core.access_admin'),
  })
  const contentTypes = new ContentTypeStore(assertOpen, stores.capabilities)
  const taxonomies = new TaxonomyStore(assertOpen, stores.capabilities)
  const privacyStore = new PrivacyStore(assertOpen)
  const scopeStore = new ScopeStore(assertOpen)
  const routeScopes: { what: string; scope: string }[] = []
  const metaFields = new MetaStore(assertOpen)
  const templates = new TemplateStore(assertOpen)
  // Where entries live on the site, built once every plugin has registered its types.
  let contentRoutes: ContentRoutes | null = null
  const frontPage = () =>
    values['reading.show_on_front'] === 'page' ? (values['reading.page_on_front'] ?? null) : null
  const jobStore = new JobStore(assertOpen)
  const jobs = createJobService({
    db,
    logger,
    hooks: stores.hooks,
    store: jobStore,
    onQueued: options.onJobQueued,
  })
  const content = createContentService({
    db,
    types: contentTypes,
    hooks: stores.hooks,
    terms: createTermService({ db, taxonomies, hooks: stores.hooks }),
    meta: metaFields,
    links: { routes: () => contentRoutes, frontPage: () => frontPage() || null },
    jobs,
  })
  const contentScreens = new ContentScreenStore(assertOpen)
  const typesInMenu = new Map<string, number>()

  const userFields = new UserMetaStore(assertOpen)
  const imageSizes = new ImageSizeStore(assertOpen)
  const maxUploadBytes = options.uploads?.maxBytes ?? DEFAULT_MAX_UPLOAD
  if (!Number.isSafeInteger(maxUploadBytes) || maxUploadBytes < 1) {
    throw new Error(`The upload limit must be a whole number of bytes, not ${maxUploadBytes}`)
  }
  const diskStorage = localStorage(options.uploads?.dir ?? resolvePath(DEFAULT_UPLOADS_DIR))
  let pluginStorage: { pluginId: string; storage: MediaStorage } | null = null
  const mediaStorage = () => pluginStorage?.storage ?? diskStorage
  /** What plugins may do with the disk: read what's there, for copying it elsewhere. */
  const diskFiles = {
    read: diskStorage.read.bind(diskStorage),
    stat: diskStorage.stat.bind(diskStorage),
  }
  const media = createMediaService({
    db,
    hooks: stores.hooks,
    logger,
    storage: mediaStorage,
    imageSizes: () => [
      ...coreImageSizes({
        thumbnail: [
          values['media.thumbnail_size_w'] ?? '',
          values['media.thumbnail_size_h'] ?? '',
          values['media.thumbnail_crop'] ?? true,
        ],
        medium: [values['media.medium_size_w'] ?? '', values['media.medium_size_h'] ?? ''],
        large: [values['media.large_size_w'] ?? '', values['media.large_size_h'] ?? ''],
      }),
      ...imageSizes.list(),
    ],
    byMonth: () => values['media.uploads_use_yearmonth_folders'] ?? true,
    maxBytes: maxUploadBytes,
  })
  let mailTransport: { pluginId: string; transport: MailTransport } | null = null
  const mail = createMailService({
    hooks: stores.hooks,
    logger,
    from: () => values['mail.from'] ?? '',
    transport: () => mailTransport?.transport ?? null,
    production: (options.env ?? process.env).NODE_ENV === 'production',
  })
  let cacheStore: { pluginId: string; store: CacheStore } | null = null
  const cache = createCacheService({
    db,
    memory: options.cacheMemory ?? createMemoryCache(),
    store: () => cacheStore?.store ?? null,
  })
  /**
   * Forms whose save failed, kept ten minutes under an id only their redirect carries, where
   * every server finds them. Read back only for the person and the entry they were for.
   */
  const failedSaves = {
    async keep(save: FailedSave): Promise<string | null> {
      const id = randomBytes(16).toString('hex')
      try {
        await cache.for(CORE).set(`failed-save:${id}`, save, { ttlSeconds: 600, durable: true })
        return id
      } catch {
        // Too much to keep (a very long body): the form goes back as it always did.
        return null
      }
    },
    async read(id: unknown, user: User, type: string, entryId: string | null) {
      if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) return null
      const save = await cache.for(CORE).get<FailedSave>(`failed-save:${id}`, { durable: true })
      if (!save || save.userId !== user.id || save.type !== type || save.entryId !== entryId) {
        return null
      }
      const form = new FormData()
      for (const [name, value] of save.fields) form.append(name, value)
      return { form, errors: save.errors }
    },
  }
  /** A plugin's cache store: one, as one object-cache drop-in replaces WordPress's. */
  const provideCacheStore = (pluginId: string, store: CacheStore) => {
    assertOpen(`cache store from "${pluginId}"`)
    if (cacheStore) {
      throw new Error(
        `Plugin "${pluginId}" provides a cache store, but "${cacheStore.pluginId}" already does; only one can`,
      )
    }
    const methods = ['get', 'set', 'delete', 'flush'] as const
    if (!store || methods.some((method) => typeof store[method] !== 'function')) {
      throw new TypeError(`The cache store from "${pluginId}" needs ${methods.join(', ')}`)
    }
    cacheStore = { pluginId, store }
  }
  /** A plugin's mail transport: one, as one SMTP plugin replaces wp_mail()'s mailer. */
  const provideTransport = (pluginId: string, transport: MailTransport) => {
    assertOpen(`mail transport from "${pluginId}"`)
    if (mailTransport) {
      throw new Error(
        `Plugin "${pluginId}" provides a mail transport, but "${mailTransport.pluginId}" already does; only one can`,
      )
    }
    if (!transport || typeof transport.send !== 'function') {
      throw new TypeError(`The mail transport from "${pluginId}" needs a send() method`)
    }
    mailTransport = { pluginId, transport }
  }
  /** A plugin's storage, checked as far as it can be before it's used. */
  const provideStorage = (pluginId: string, storage: MediaStorage) => {
    assertOpen(`media storage from "${pluginId}"`)
    if (pluginStorage) {
      throw new Error(
        `Plugin "${pluginId}" provides media storage, but "${pluginStorage.pluginId}" already does; only one can`,
      )
    }
    const methods = ['create', 'read', 'stat', 'delete', 'url'] as const
    if (!storage || methods.some((method) => typeof storage[method] !== 'function')) {
      throw new TypeError(`Media storage from "${pluginId}" needs ${methods.join(', ')}`)
    }
    const direct = storage.directUploads
    if (
      direct !== undefined &&
      (direct === null ||
        typeof direct.target !== 'function' ||
        !Number.isSafeInteger(direct.minBytes) ||
        direct.minBytes < 0)
    ) {
      throw new TypeError(
        `Media storage from "${pluginId}": directUploads needs target() and minBytes, 0 or more`,
      )
    }
    pluginStorage = { pluginId, storage }
  }

  /** Registers the type, and its list, Add New and edit screens and menu items when it has them. */
  const registerContentType = (
    pluginId: string,
    name: string,
    definition: ContentTypeDefinition,
  ) => {
    if (taxonomies.has(`${pluginId}.${name}`)) {
      throw new Error(`Content type "${pluginId}.${name}" has a taxonomy's name; they share names`)
    }
    const type = contentTypes.register(pluginId, name, definition)
    const base = type.adminPath
    if (!base) return
    const screen = (kind: ContentScreen, path: string) =>
      stores.adminPages.add(`${type.name}.${kind}`, path, {
        pluginId,
        content: { type: type.name, screen: kind },
      })
    screen('list', base)
    screen('new', `${base}/new`)
    screen('edit', `${base}/:id`)
    if (type.revisions > 0) screen('revisions', `${base}/:id/revisions`)
    if (!type.showInMenu) return
    // Core's types have sections of their own (Posts, Pages); a plugin's come first in its section.
    const index = typesInMenu.get(pluginId) ?? 0
    typesInMenu.set(pluginId, index + 1)
    const parent = pluginId === CORE ? base.slice(ADMIN_PREFIX.length + 1) : undefined
    const order = pluginId === CORE ? 0 : -100 + 2 * index
    const item = { pluginId, parent, capability: type.capabilities.edit }
    stores.menu.add({
      ...item,
      key: `${type.name}.list`,
      label: `All ${type.labels.plural}`,
      url: base,
      order,
    })
    stores.menu.add({
      ...item,
      key: `${type.name}.new`,
      label: `Add New ${type.labels.singular}`,
      url: `${base}/new`,
      order: order + 1,
    })
  }

  const registerPage = (pluginId: string, route: PageRoute<unknown>) => {
    assertOpen(`page route "${route.name}"`)
    if (!ROUTE_NAME.test(route.name)) throw new Error(`Invalid page route name "${route.name}"`)
    if (typeof route.component !== 'function') {
      throw new TypeError(`Page "${route.name}" needs a component`)
    }
    const key = `${pluginId}.${route.name}`
    const override = options.routes?.[key]
    if (override !== undefined) {
      const expected = paramNames(parsePattern(route.path)).sort().join(',')
      const actual = paramNames(parsePattern(override)).sort().join(',')
      if (expected !== actual) {
        throw new Error(`Override for "${key}" must use parameters [${expected}], got [${actual}]`)
      }
      overridesUsed.add(key)
    }
    const path = override ?? route.path
    if (RESERVED_PATHS.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
      throw new Error(`Page "${key}" cannot use reserved path "${path}"`)
    }
    // Checked before the page is added, so a page that can't be in the menu isn't a page.
    const listed = route.account === undefined ? null : accountPage(key, route.account, path)
    stores.pages.add(key, path, { pluginId, route })
    if (listed) stores.accountPages.push(listed)
  }

  const registerApi = (pluginId: string, route: ApiRoute) => {
    assertOpen(`API route ${route.method} ${route.path}`)
    if (!HTTP_METHODS.includes(route.method)) {
      throw new Error(`Unsupported method "${route.method}"`)
    }
    if (typeof route.handler !== 'function') {
      throw new TypeError(`API route ${route.path} needs a handler`)
    }
    const rateLimit =
      route.rateLimit === undefined
        ? undefined
        : checkedRateLimit(route.rateLimit, `API route ${route.method} ${route.path}`)
    const cors =
      route.cors === undefined
        ? undefined
        : checkedCors(route.cors, `API route ${route.method} ${route.path}`)
    // A customer's token comes from another site's page: the route must let listed sites in.
    if (route.customer !== undefined && route.customer !== false) {
      if (route.customer !== true || cors?.origins !== 'listed') {
        throw new Error(
          `API route ${route.method} ${route.path} takes customers' tokens only with cors: { origins: 'listed' }`,
        )
      }
    }
    if (route.scope !== undefined) {
      if (typeof route.scope !== 'string' || (route.scope as string) === '') {
        throw new TypeError(`API route ${route.path} names a scope that isn't one`)
      }
      routeScopes.push({ what: `API route ${route.method} ${route.path}`, scope: route.scope })
    }
    stores.apis.add(
      `${pluginId} ${route.method} ${route.path}`,
      apiPath(pluginId, route.path),
      {
        pluginId,
        method: route.method,
        handler: route.handler,
        rateLimit,
        scope: route.scope,
        cors,
        customer: route.customer === true,
        embeddable: route.embeddable === true,
      },
      route.method,
    )
  }

  const registerAdminPage = (pluginId: string, page: AdminPage<unknown>) => {
    assertOpen(`admin page "${page.name}"`)
    if (!ROUTE_NAME.test(page.name)) throw new Error(`Invalid admin page name "${page.name}"`)
    if (typeof page.component !== 'function') {
      throw new TypeError(`Admin page "${page.name}" needs a component`)
    }
    const key = `${pluginId}.${page.name}`
    const path = adminPath(pluginId, page.path)
    if (page.menu && paramNames(parsePattern(path)).length > 0) {
      throw new Error(`Admin page "${key}" has parameters, so it cannot be in the menu`)
    }
    stores.adminPages.add(key, path, { pluginId, page })
    requiredCapabilities.push({ what: `Admin page "${key}"`, capability: page.capability })
    if (page.menu) {
      stores.menu.add({ ...page.menu, key, pluginId, url: path, capability: page.capability })
    }
  }

  const registerSettingsPage = (pluginId: string, page: SettingsPage) => {
    const path = adminPath(pluginId, page.path)
    if (paramNames(parsePattern(path)).length > 0) {
      throw new Error(`Settings page "${pluginId}.${page.name}" cannot have parameters`)
    }
    const entry = stores.settingsLayout.page(pluginId, page, path)
    stores.adminPages.add(entry.key, path, { pluginId, settingsPage: entry.key })
    requiredCapabilities.push({
      what: `Settings page "${entry.key}"`,
      capability: entry.capability,
    })
  }

  const registerAction = (pluginId: string, action: InternalAction) => {
    assertOpen(`admin action "${action.name}"`)
    if (!ROUTE_NAME.test(action.name)) throw new Error(`Invalid admin action name "${action.name}"`)
    if (typeof action.handler !== 'function') {
      throw new TypeError(`Admin action "${action.name}" needs a handler`)
    }
    const path = `/actions/${action.name}`
    stores.apis.add(
      `${pluginId} POST ${path}`,
      apiPath(pluginId, path),
      {
        pluginId,
        method: 'POST',
        handler: createActionHandler(action, {
          pluginId,
          userForSession: (token) => auth.userForSession(token),
          can: (user, capability) => stores.capabilities.can(user, capability),
          flash: prepared.flash,
          logger: withContext(logger, { plugin: pluginId }),
          origins,
          limited,
          adoptAddress: (user, origin) => adoptSiteAddress(user, origin),
          crossOrigin,
        }),
        embeddable: actionEmbeddable(pluginId, action),
      },
      'POST',
    )
  }

  // A trial boot's warnings repeat the running kernel's; its errors are the point of the trial.
  const trialOptions: KernelOptions = {
    ...options,
    strict: false,
    onChange: undefined,
    onJobQueued: undefined,
    // Only the kernel that serves requests decides whether they're recorded.
    traces: undefined,
    logger: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: (message, context) => logger.error(message, context),
    },
  }

  const changed = async () => {
    await bumpGeneration(db.root)
    options.onChange?.()
  }

  registerCoreCapabilities(stores.capabilities)
  /** Registers the taxonomy, and its screen and menu item under its first type with screens. */
  const registerTaxonomy = (pluginId: string, name: string, definition: TaxonomyDefinition) => {
    if (contentTypes.get(`${pluginId}.${name}`)) {
      throw new Error(`Taxonomy "${pluginId}.${name}" has a content type's name; they share names`)
    }
    const taxonomy = taxonomies.register(
      pluginId,
      name,
      definition,
      (type) => contentTypes.get(type)?.adminPath,
    )
    const base = taxonomy.adminPath
    if (!base) return
    const screen = (kind: 'terms' | 'term', path: string) =>
      stores.adminPages.add(`${taxonomy.name}.${kind}`, path, {
        pluginId,
        taxonomy: { name: taxonomy.name, screen: kind },
      })
    screen('terms', base)
    screen('term', `${base}/:id`)
    const type = taxonomy.types.map((name) => contentTypes.get(name)).find((t) => t?.adminPath)!
    if (!type.showInMenu) return
    const index = typesInMenu.get(`${type.pluginId}:taxonomies`) ?? 0
    typesInMenu.set(`${type.pluginId}:taxonomies`, index + 1)
    stores.menu.add({
      key: `${taxonomy.name}.terms`,
      pluginId,
      label: taxonomy.labels.plural,
      url: base,
      // After the type's All and Add New, in the type's section: Posts › Categories.
      order: type.pluginId === CORE ? 2 + index : -50 + index,
      capability: taxonomy.capabilities.manage,
      parent:
        type.pluginId === CORE ? type.adminPath!.slice(ADMIN_PREFIX.length + 1) : type.pluginId,
    })
  }

  registerCoreContent({ register: registerContentType, taxonomy: registerTaxonomy })
  const eventStore = new EventStore(assertOpen)
  const testFetch = options.fetch
  const safeFetch = createSafeFetch({
    allowPrivate: options.allowPrivateAddresses,
    lookup: options.lookup,
    transport: testFetch
      ? (url, _addresses, init) =>
          testFetch(url, {
            method: init.method,
            headers: init.headers,
            body: init.body as BodyInit | undefined,
            signal: init.signal,
            redirect: 'manual',
          })
      : undefined,
  })
  const webhooks = createWebhookService({
    db,
    logger,
    store: eventStore,
    jobs,
    safeFetch,
    userAgent: `cms-webhooks/${coreVersion}`,
    subscriptions: prepared.webhookTopics,
    changed: () => changed(),
  })
  registerCoreEvents({
    store: eventStore,
    hooks: stores.hooks,
    webhooks,
    permalinks: (list) => content.permalinks(list),
  })
  const mediaUploads = createMediaUploadService({
    db,
    logger,
    storage: mediaStorage,
    media,
    jobs,
    maxBytes: maxUploadBytes,
  })
  registerCoreJobs({
    store: jobStore,
    db,
    logger,
    content,
    jobs,
    webhooks,
    cache,
    uploads: mediaUploads,
    rateLimits,
  })
  const actions = coreActions({
    adoptSiteAddress,
    auth,
    signIns,
    jobs,
    webhooks,
    canUseAdmin: (user) => stores.capabilities.can(user, 'core.access_admin'),
    can: (user, capability, ...args) => stores.capabilities.can(user, capability, ...args),
    roleExists: (role) => stores.capabilities.hasRole(role),
    canManagePlugins: (user) => stores.capabilities.can(user, 'core.manage_plugins'),
    async activate(id) {
      if (options.active) throw new ActionError(PINNED)
      const plugin = installed.get(id)
      if (!plugin) throw new ActionError('That plugin is not installed.')
      const name = displayName(plugin, id)
      const current = await loadActiveIds(db.root, options.plugins, true)
      if (current.includes(id)) return `${name} is already active.`
      const blockers = activationBlockers(plugin, installed, new Set(current), coreVersion)
      if (blockers.length > 0) throw new ActionError(blockers.join(' '))

      // Switching a plugin on is the moment to update its tables, even when the site migrates at
      // deploy: an administrator asked for it, and it runs under the same lock.
      if (options.migrations === 'deploy') await runMigrations(db, [plugin], logger)
      // Boot once with it switched on, as WordPress does, so a fatal error never reaches visitors.
      const trial = await createKernel({ ...trialOptions, active: [...current, id] })
      if (!trial.isActive(id)) {
        const reason = trial.skipped.find((entry) => entry.id === id)?.reason ?? 'it did not load'
        throw new ActionError(`${name} could not be activated. ${reason}`)
      }
      await saveActive(db.root, id, true)
      await changed()
      return `${name} activated.`
    },
    async deactivate(id) {
      if (options.active) throw new ActionError(PINNED)
      const name = displayName(installed.get(id), id)
      const current = new Set(await loadActiveIds(db.root, options.plugins, true))
      if (!current.has(id)) return `${name} is already inactive.`
      const blockers = deactivationBlockers(id, options.plugins, current)
      if (blockers.length > 0) throw new ActionError(blockers.join(' '))
      await saveActive(db.root, id, false)
      await changed()
      return `${name} deactivated.`
    },
    async uninstall(id) {
      if (options.active) throw new ActionError(PINNED)
      const plugin = installed.get(id)
      if (!plugin) throw new ActionError('That plugin is not installed.')
      const name = displayName(plugin, id)
      if ((await loadActiveIds(db.root, options.plugins, true)).includes(id)) {
        throw new ActionError(`Deactivate ${name} before deleting its data.`)
      }
      try {
        await uninstallPlugin(db, plugin, withContext(logger, { plugin: id }))
      } catch (error) {
        logger.error(`Deleting the data of plugin "${id}" failed; nothing was deleted`, {
          plugin: id,
          error,
        })
        throw new ActionError(
          `${name}’s data could not be deleted, and nothing was: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      await changed()
      return `${name}’s data was deleted.`
    },
    updates: options.updates ?? null,
    async updateDatabase() {
      const result = await migrateSite({
        db: db.root,
        plugins: options.plugins,
        active: options.active,
        logger,
        coreVersion,
      })
      if ('applied' in result && result.applied.length > 0) await changed()
      return 'Database updated.'
    },
    async saveSettings(key, user, form) {
      const page = settingsPages.get(key)
      if (!page) throw new ActionError('That settings page does not exist.')
      if (!stores.capabilities.can(user, page.capability)) throw new ForbiddenError()
      const updates = pageUpdates(page, settingsByKey, form)
      await trialSettings(updates)
      // What each was and is, for whoever keeps a record: a cleared one is at its default.
      const defaultOf = (each: string): unknown => {
        const definition = settingsByKey.get(each)?.definition
        return definition && definition.type !== 'secret' ? definition.default : undefined
      }
      const changes = [...updates]
        .map(([each, value]) => ({
          key: each,
          before: values[each as keyof Settings] as unknown,
          after: value ?? defaultOf(each),
        }))
        .filter((change) => JSON.stringify(change.before) !== JSON.stringify(change.after))
      await saveSettings(db.root, updates)
      if (changes.length > 0) {
        await stores.hooks.doAction('settings.saved', { page: key, by: user, changes })
      }
      await changed()
    },
  })
  for (const action of actions) registerAction(CORE, action)
  // Plugins' drawn menu icons, at the addresses the menu gives them once the plugins are known.
  const menuIcons = new Map<string, ImageFile>()
  registerApi(CORE, {
    method: 'GET',
    path: '/icons/:plugin',
    handler: async (request, { params, user }) => {
      const file = menuIcons.get(params.plugin ?? '')
      // Only the admin shows the menu, and nobody outside it learns which plugins a site has.
      if (!file || !stores.capabilities.can(await user(), 'core.access_admin')) {
        return Response.json({ error: 'Not found' }, { status: 404 })
      }
      return imageResponse(request, file, 'private')
    },
  })
  // Where nothing runs between requests, a cron request runs the jobs that are due.
  registerApi(CORE, {
    method: 'GET',
    path: '/cron',
    handler: cronHandler({
      secret: () => (options.env ?? {}).CRON_SECRET,
      runDue: (runOptions) => jobs.runDue(runOptions),
    }),
  })
  const contentForms = contentActions({
    content,
    types: contentTypes,
    screens: contentScreens,
    can: (user, capability, ...args) => stores.capabilities.can(user, capability, ...args),
    transaction: (fn) => db.transaction(() => fn()),
    locale: () => values['site.locale'],
    keepFailedSave: (save) => failedSaves.keep(save),
  })
  for (const action of contentForms) registerAction(CORE, action)
  // WordPress's upload.php, media-new.php and the attachment's edit screen.
  stores.adminPages.add('core.media.library', MEDIA_PATH, { pluginId: CORE, media: 'library' })
  stores.adminPages.add('core.media.new', `${MEDIA_PATH}/new`, { pluginId: CORE, media: 'new' })
  stores.adminPages.add('core.media.edit', `${MEDIA_PATH}/:id`, { pluginId: CORE, media: 'edit' })
  const mediaDependencies = {
    media,
    can: (user: User, capability: string, ...args: unknown[]) =>
      stores.capabilities.can(user, capability, ...args),
    transaction: <T>(fn: () => Promise<T>) => db.transaction(() => fn()),
    maxBytes: maxUploadBytes,
    uploads: mediaUploads,
  }
  for (const action of mediaActions(mediaDependencies)) registerAction(CORE, action)
  const accounts = createAccountService({
    db,
    auth,
    mail,
    logger,
    siteTitle: () => values['site.title'] ?? '',
    registrationOpen: () => values['users.can_register'] ?? false,
    roleExists: (role) => stores.capabilities.hasRole(role),
    hashCost: options.passwordHashing,
  })
  const users = createUsersService({ db, fields: userFields, accounts })
  // The sites Settings lists for the API, read as they stand at each request.
  let listed: { text: string; origins: readonly string[] } = { text: '', origins: [] }
  const listedOrigins = (): readonly string[] => {
    const text = values['api.origins'] ?? ''
    if (text !== listed.text) {
      listed = { text, origins: text.split(/\s+/).filter((line) => isBareOrigin(line)) }
    }
    return listed.origins
  }
  const connections = createConnectionService({
    db,
    listedOrigins,
    getUser: (id) => users.get(id),
  })
  for (const route of connectRoutes(connections)) registerApi(CORE, route)
  for (const action of accountActions({
    auth,
    signIns,
    accounts,
    users,
    connections,
    mailOrigin: (requestOrigin) => {
      const to = mailOrigin(origins, requestOrigin)
      if (to === null && Date.now() - saidNoAddress > 60_000) {
        saidNoAddress = Date.now()
        logger.error(
          'An email with a link was asked for, and the site has no address to put in it: nothing was sent. Set Settings › General › Site address, or open the admin at the site’s own address.',
        )
      }
      return to
    },
  })) {
    registerAction(CORE, action)
  }
  for (const action of signInActions(signIns)) registerAction(CORE, action)
  for (const route of signInProviders.routes()) registerApi(CORE, route)
  const userForms = userActions({
    auth,
    accounts,
    users,
    can: (user, capability, ...args) => stores.capabilities.can(user, capability, ...args),
  })
  for (const action of userForms) registerAction(CORE, action)
  const apiKeys = createApiKeyService({
    db,
    scopes: scopeStore,
    can: (user, capability) => stores.capabilities.can(user, capability as CapabilityName),
    getUser: (id) => users.get(id),
  })
  for (const action of apiKeyActions({
    apiKeys,
    users,
    can: (user, capability, ...args) => stores.capabilities.can(user, capability, ...args),
  })) {
    registerAction(CORE, action)
  }
  // A key is counted by itself, however many machines use it; a wrong key, by where it came
  // from, so guessing is slow and locks nobody else out.
  const keyLimited = async (request: Request, keyId: string | null): Promise<number | null> => {
    const answer =
      keyId === null
        ? await rateLimits.take(
            'api key refused',
            clientKey(clientAddress(request.headers, addressFromProxy, addressHeader, trusts)),
            WRONG_KEY_LIMIT,
          )
        : await rateLimits.take('api key', `key ${keyId}`, API_KEY_LIMIT)
    return answer.allowed ? null : answer.retryAfterSeconds
  }
  const privacy = createPrivacyService({
    store: privacyStore,
    findByEmail: (email) => users.findByEmail(email),
    logger,
  })
  // Core's own part of an export. Registered here rather than in setup: it reads the services.
  privacyStore.exporter(
    CORE,
    'account',
    accountExporter({
      db,
      users,
      media,
      roleLabel: (role) =>
        stores.capabilities.roles().find((each) => each.id === role)?.label ?? role,
    }),
  )
  for (const action of privacyActions({
    privacy,
    auth,
    can: (user, capability, ...args) => stores.capabilities.can(user, capability, ...args),
  })) {
    registerAction(CORE, action)
  }
  // user-edit.php; the router sends someone editing themselves to their Profile.
  stores.adminPages.add('core.user-edit', '/admin/users/:id', { pluginId: CORE, user: 'edit' })
  const resolveAccount = createAccountPages({
    accounts,
    signIns,
    users,
    connections,
    providers: (next) => signInProviders.links('account', next),
    canUseAdmin: (user) => stores.capabilities.can(user, 'core.access_admin'),
    actionUrl: (name) => actionPath(CORE, name),
    readFlash: (value) => prepared.flash.decode(value),
    menu: (current) => accountMenu(stores.accountPages, (key) => stores.pages.url(key), current),
  })
  registerApi(CORE, mediaUploadRoute(mediaDependencies))
  for (const route of mediaDirectUploadRoutes(mediaDependencies)) registerApi(CORE, route)
  registerApi(CORE, mediaListRoute(mediaDependencies))

  /** These plugins and, transitively, the active plugins they require or optionally use. */
  const withDependencies = (ids: Iterable<string>): string[] => {
    const needed = new Set<string>()
    const visit = (id: string) => {
      if (needed.has(id) || !activeSet.has(id)) return
      needed.add(id)
      const { requires, optional } = installed.get(id)!
      for (const dependency of Object.keys({ ...requires, ...optional })) visit(dependency)
    }
    for (const id of ids) visit(id)
    return resolution.order.map((plugin) => plugin.id).filter((id) => needed.has(id))
  }

  /**
   * Boots the plugins that read a changed setting while starting, with the new values, so a value
   * a plugin rejects at startup never reaches visitors. Field validation can't catch these: they
   * depend on other values or on what the plugin does with them. Plugins that didn't read the
   * setting can't fail on it, so they stay out and a save costs what it touches, not every plugin.
   */
  const trialSettings = async (updates: ReadonlyMap<string, SettingValue | undefined>) => {
    const read = [...updates.keys()].filter((key) => {
      const setting = settingsByKey.get(key)!
      const fallback = setting.definition.type === 'secret' ? undefined : setting.definition.default
      return startupReaders.has(key) && (updates.get(key) ?? fallback) !== setting.value
    })
    if (read.length === 0) return
    const readers = read.flatMap((key) => [...startupReaders.get(key)!])
    // The owners declare the settings, so their values resolve in the trial.
    const owners = read.map((key) => settingsByKey.get(key)!.pluginId)
    const stored = new Map(await loadStoredSettings(db.root))
    for (const [key, value] of updates) {
      if (value === undefined) stored.delete(key)
      else stored.set(key, value)
    }
    const trial = await startKernel(
      { ...trialOptions, active: withDependencies([...readers, ...owners]) },
      { stored },
    )
    const broken = trial.skipped.filter((plugin) => activeSet.has(plugin.id))
    if (broken.length > 0) {
      const names = broken.map((plugin) => displayName(installed.get(plugin.id), plugin.id))
      throw new ActionError(
        `Settings not saved: ${names.join(', ')} could not start with them. ${broken[0]!.reason}`,
      )
    }
  }
  registerCoreSettings(stores.settingsLayout)

  const hooksFor = (pluginId: string): HooksApi => ({
    addFilter: (name, handler, opts) =>
      stores.hooks.addFilter(pluginId, name, handler, opts?.priority),
    applyFilters: (name, value, context) => stores.hooks.applyFilters(name, value, context),
    addAction: (name, handler, opts) =>
      stores.hooks.addAction(pluginId, name, handler, opts?.priority),
    doAction: (name, payload) => stores.hooks.doAction(name, payload),
  })

  // The main entry (setup) runs everywhere, the site included; the admin entry only in the admin.
  const contextFor = (plugin: PluginDefinition, entry: 'setup' | 'admin'): PluginContext => {
    const inAdminEntry = (what: string) => {
      if (entry === 'admin') return
      throw new Error(
        `Register ${what} in the plugin's admin entry (defineAdmin), not in setup(): setup() also runs for the site, so its code would reach visitors`,
      )
    }
    const inSetup = (what: string) => {
      if (entry === 'setup') return
      throw new Error(
        `Change roles and capabilities (${what}) in setup(), so every part of the site agrees on them: the admin entry is loaded only where the admin is`,
      )
    }
    const declared = new Set([
      ...Object.keys(plugin.requires ?? {}),
      ...Object.keys(plugin.optional ?? {}),
    ])
    const available = resolution.available.get(plugin.id) ?? new Set<string>()
    return {
      plugin: { id: plugin.id, version: plugin.version },
      hooks: hooksFor(plugin.id),
      registries: {
        define: (name) => {
          stores.registries.define(plugin.id, name)
          return stores.registries.view(plugin.id, name)
        },
        get: (name) => stores.registries.view(plugin.id, name),
      },
      services: {
        provide: (name, service) => stores.services.provide(plugin.id, name, service),
        get: (name) => stores.services.get(name) as never,
      },
      routes: {
        page: (route) => registerPage(plugin.id, route as PageRoute<unknown>),
        api: (route) => registerApi(plugin.id, route),
        action: (action) => {
          const what = `Site action "${plugin.id}.${action.name}"`
          const maxBytes = action.maxBytes ?? SIGNED_OUT_FORM_BYTES
          if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 1024 * 1024) {
            throw new TypeError(`${what} reads a form of up to 1 MB: maxBytes is a whole number`)
          }
          registerAction(plugin.id, {
            name: action.name,
            // A site's forms are for everyone; who may do what is the handler's to decide.
            capability: null,
            site: true,
            embeddable: action.embeddable === true,
            maxForm: { bytes: maxBytes, message: 'That is more than this form takes.' },
            rateLimit:
              action.rateLimit === undefined ? undefined : checkedRateLimit(action.rateLimit, what),
            handler: async ({ user, form, cookie, secure, origin, counted }) => {
              const get = (name: string) => cookie([name]) ?? undefined
              const result = await action.handler({
                user,
                form,
                cookies: { get, site: (name) => readSiteCookie(get, name, secure) },
                origin,
                counted,
              })
              if (!result) return
              return {
                redirect: result.redirect,
                notice: result.notice,
                cookies: (result.cookies ?? []).map((each) => siteCookie(plugin.id, each, secure)),
              }
            },
          })
        },
        actionUrl: (name) => actionPath(plugin.id, name),
        cookie: (cookie, request) => siteCookie(plugin.id, cookie, secureFor(request)),
        readCookie: (request, name) => {
          const cookies = parseCookies(request.headers.get('cookie'))
          return readSiteCookie((each) => cookies.get(each), name, secureFor(request))
        },
        url: (name, params) => stores.pages.url(name, params),
        apiUrl: (path) => apiPath(plugin.id, path),
        signInUrl: (returnTo) => signInUrl(returnTo),
        origin: () => {
          const url = values['site.url']
          return url && URL.canParse(url) ? new URL(url).origin : null
        },
        changed: async (...names) => {
          for (const name of names) {
            if (
              typeof name !== 'string' ||
              !name.startsWith(`${plugin.id}.`) ||
              name.length > 200
            ) {
              throw new Error(
                `Plugin "${plugin.id}" names what changed with text that starts with "${plugin.id}.", not "${String(name)}"`,
              )
            }
          }
          const tags = [...new Set(names)]
          if (tags.length === 0) return
          // Heard once the change is kept: a page made again before then would show the old.
          await db.afterCommit(() => stores.hooks.doAction('pages.changed', { tags }))
        },
      },
      slots: {
        fill: (name, fill) => {
          if (isAdminSlot(name) && entry === 'setup') {
            throw new Error(
              `Fill the admin slot "${name}" in the plugin's admin entry (defineAdmin), not in setup(): setup() also runs for the site, so its code would reach visitors`,
            )
          }
          if (!isAdminSlot(name) && entry === 'admin') {
            throw new Error(
              `Fill the site slot "${name}" in setup(): the admin entry isn't loaded where visitors are, so the fill would never show there`,
            )
          }
          stores.slots.fill(plugin.id, name, fill.component as SlotComponent, fill.priority)
        },
        get: (name) => stores.slots.get(name).map((fill) => fill.component) as never,
      },
      settings: {
        get: (key) => {
          if (settingUp !== undefined) {
            const readers = startupReaders.get(key) ?? new Set()
            startupReaders.set(key, readers.add(settingUp))
          }
          return values[key]
        },
      },
      auth: {
        role: (id, definition) => {
          inSetup(`role "${id}"`)
          stores.capabilities.role(plugin.id, id, definition)
        },
        capability: (name, definition) => {
          inSetup(`capability "${name}"`)
          stores.capabilities.capability(plugin.id, name, definition)
        },
        scope: (name, definition) => {
          inSetup(`scope "${name}"`)
          scopeStore.define(plugin.id, name, definition)
        },
        grant: (role, capabilities) => {
          inSetup(`granting "${role}"`)
          stores.capabilities.grant(plugin.id, role, capabilities)
        },
        revoke: (role, capabilities) => {
          inSetup(`revoking from "${role}"`)
          stores.capabilities.revoke(plugin.id, role, capabilities)
        },
        metaCapability: (name, definition) => {
          inSetup(`meta capability "${name}"`)
          stores.capabilities.metaCapability(plugin.id, name, definition as never)
        },
        extendCapability: (name, extension) => {
          inSetup(`extending "${name}"`)
          stores.capabilities.extendCapability(plugin.id, name, extension as never)
        },
        can: (user, capability, ...args) => stores.capabilities.can(user, capability, ...args),
        signInStep: (step) => {
          if (entry === 'admin') {
            throw new Error(
              `Add the sign-in step in setup(): people sign in on the site too, where the admin entry isn't loaded`,
            )
          }
          provideSignInStep(plugin.id, step)
        },
        signInProvider: (provider) => {
          if (entry === 'admin') {
            throw new Error(
              `Add the sign-in provider in setup(): people sign in on the site too, where the admin entry isn't loaded`,
            )
          }
          inSetup(`sign-in provider "${provider?.id}"`)
          signInProviders.add(plugin.id, provider)
        },
        linkIdentity: (provider, user, subject) =>
          signInProviders.link(plugin.id, provider, user, subject),
        unlinkIdentity: (provider, user, subject) =>
          signInProviders.unlink(plugin.id, provider, user, subject),
        checkPassword: async (user, password) => {
          try {
            return await auth.checkPassword(user.email, password)
          } catch (error) {
            if (error instanceof AuthError) throw new ActionError(error.message)
            throw error
          }
        },
      },
      content: {
        ...content,
        type: (name, definition) => {
          if (entry === 'admin') {
            throw new Error(
              `Register content type "${plugin.id}.${name}" in setup(), so every part of the site knows it: the admin entry is loaded only where the admin is`,
            )
          }
          registerContentType(plugin.id, name, definition)
        },
        taxonomy: (name, definition) => {
          if (entry === 'admin') {
            throw new Error(
              `Register taxonomy "${plugin.id}.${name}" in setup(), so every part of the site knows it: the admin entry is loaded only where the admin is`,
            )
          }
          registerTaxonomy(plugin.id, name, definition)
        },
        template: (template) => {
          if (entry === 'admin') {
            throw new Error(
              `Register templates in setup(): they render the site's pages, where the admin entry isn't loaded`,
            )
          }
          templates.register(plugin.id, template as ContentTemplate<unknown>)
        },
        meta: (key, definition) => {
          if (entry === 'admin') {
            throw new Error(
              `Register custom field "${key}" in setup(), so every part of the site knows it: the admin entry is loaded only where the admin is`,
            )
          }
          metaFields.register(plugin.id, key, definition)
        },
      },
      media: {
        ...media,
        imageSize: (name, size) => {
          if (entry === 'admin') {
            throw new Error(
              `Register image size "${plugin.id}.${name}" in setup(): uploads use it wherever they're made`,
            )
          }
          imageSizes.register(plugin.id, name, size)
        },
        storage: (storage) => {
          if (entry === 'admin') {
            throw new Error(
              `Provide media storage in setup(): the site serves uploads, where the admin entry isn't loaded`,
            )
          }
          provideStorage(plugin.id, storage)
        },
        disk: diskFiles,
      },
      users: {
        ...users,
        meta: (key, definition) => {
          if (entry === 'admin') {
            throw new Error(
              `Register user field "${key}" in setup(), so every part of the site knows it: the admin entry is loaded only where the admin is`,
            )
          }
          userFields.register(plugin.id, key, definition as never)
        },
      },
      mail: {
        ...mail,
        transport: (transport) => {
          if (entry === 'admin') {
            throw new Error(
              `Provide the mail transport in setup(): the site sends email too, where the admin entry isn't loaded`,
            )
          }
          provideTransport(plugin.id, transport)
        },
      },
      jobs: {
        define: (name, definition) => {
          if (entry === 'admin') {
            throw new Error(
              `Define the job "${name}" in setup(): jobs run wherever the site does, where the admin entry isn't loaded`,
            )
          }
          jobStore.define(plugin.id, name, definition as never)
        },
        enqueue: (name, args, enqueueOptions) =>
          jobs.enqueue(name, args as Record<string, unknown>, enqueueOptions),
        cancel: (name, unique) => jobs.cancel(name, unique),
        next: (name, unique) => jobs.next(name, unique),
      },
      events: {
        define: (name, definition) => {
          if (entry === 'admin') {
            throw new Error(
              `Define the event "${name}" in setup(): events are emitted wherever the site runs, where the admin entry isn't loaded`,
            )
          }
          eventStore.define(plugin.id, name, definition)
        },
        emit: (name, data) => webhooks.emit(name, data),
        hasSubscribers: (name) => webhooks.hasSubscribers(name),
      },
      cache: {
        ...cache.for(plugin.id),
        store: (store) => {
          if (entry === 'admin') {
            throw new Error(
              `Provide the cache store in setup(): the site caches too, where the admin entry isn't loaded`,
            )
          }
          provideCacheStore(plugin.id, store)
        },
      },
      admin: {
        page: (page) => {
          inAdminEntry(`admin page "${plugin.id}.${page.name}"`)
          registerAdminPage(plugin.id, page as AdminPage<unknown>)
        },
        settingsPage: (page) => {
          inAdminEntry(`settings page "${plugin.id}.${page.name}"`)
          registerSettingsPage(plugin.id, page)
        },
        settingsSection: (section) => {
          inAdminEntry(`settings section "${plugin.id}.${section.name}"`)
          stores.settingsLayout.section(plugin.id, section)
        },
        settingsFields: (fields) => {
          inAdminEntry(`settings fields for "${fields.section}"`)
          stores.settingsLayout.fields(plugin.id, fields)
        },
        action: (action) => {
          inAdminEntry(`admin action "${plugin.id}.${action.name}"`)
          requiredCapabilities.push({
            what: `Admin action "${plugin.id}.${action.name}"`,
            capability: action.capability,
          })
          registerAction(plugin.id, {
            name: action.name,
            capability: action.capability,
            // A capability is always set, so the wrapper has already required a signed-in user.
            handler: ({ user, form }) => action.handler({ user: user!, form }),
          })
        },
        url: (name, params = {}) => {
          if (name.startsWith('/')) {
            return fillPattern(
              parsePattern(adminPath(plugin.id, name)),
              params,
              `Admin path "${name}"`,
            )
          }
          if (!options.admin && !stores.adminPages.get(name)) {
            throw new Error(
              `Admin page names are known only where the admin is loaded ("${name}"). Here, link to the page by its path: cms.admin.url('/path/of/the/page')`,
            )
          }
          return stores.adminPages.url(name, params)
        },
        actionUrl: (name) => actionPath(plugin.id, name),
        column: (types, column) => {
          inAdminEntry(`column "${plugin.id}.${column.name}"`)
          contentScreens.column(plugin.id, types, column as never)
        },
        metaBox: (types, box) => {
          inAdminEntry(`meta box "${plugin.id}.${box.name}"`)
          contentScreens.metaBox(plugin.id, types, box)
        },
        rowAction: (types, action) => {
          inAdminEntry(`row action "${plugin.id}.${action.name}"`)
          contentScreens.rowAction(plugin.id, types, action)
        },
        bulkAction: (types, action) => {
          inAdminEntry(`bulk action "${plugin.id}.${action.name}"`)
          requiredCapabilities.push({
            what: `Bulk action "${plugin.id}.${action.name}"`,
            capability: action.capability,
          })
          contentScreens.bulkAction(plugin.id, types, action)
        },
        listFilter: (types, filter) => {
          inAdminEntry(`list filter "${plugin.id}.${filter.name}"`)
          contentScreens.listFilter(plugin.id, types, filter)
        },
        listSearch: (types, search) => {
          inAdminEntry(`list search "${plugin.id}.${search.name}"`)
          contentScreens.listSearch(plugin.id, types, search)
        },
      },
      http: { safeFetch: (input, init) => safeFetch(input, init) },
      signing: createSigner(prepared.secret, plugin.id),
      privacy: {
        exporter: (name, exporter) => privacyStore.exporter(plugin.id, name, exporter),
        eraser: (name, eraser) => privacyStore.eraser(plugin.id, name, eraser),
      },
      traces: {
        enable: () => {
          tracingRequested = true
        },
        get available() {
          return Boolean(options.traces?.enabled)
        },
        currentId: currentTraceId,
        keep: (id) => options.traces?.keep(id),
        get: (id) => options.traces?.get(id),
        list: () => options.traces?.list() ?? [],
        onRequest: (listener, wants = {}) => {
          assertOpen('a request listener')
          if (typeof listener !== 'function') {
            throw new TypeError('cms.traces.onRequest() takes a function')
          }
          for (const name of listenerHeaders(wants.headers)) traceHeaders.add(name)
          // A listener that throws must not end the request's trace, or the others' turn.
          traceListeners.push((request) => {
            try {
              listener(request)
            } catch (error) {
              logger.error('A plugin’s request listener threw', { plugin: plugin.id, error })
            }
          })
        },
      },
      logger: withContext(logger, { plugin: plugin.id }),
      get db() {
        return db.current
      },
      transaction: (fn) => db.transaction(fn),
      afterCommit: (fn) =>
        db.afterCommit(async () => {
          try {
            await fn()
          } catch (error) {
            // The data is saved; what was to follow it failed, and says so under its plugin.
            logger.error('What a plugin ran after its transaction threw', {
              plugin: plugin.id,
              error,
            })
          }
        }),
      when: async (pluginId, fn) => {
        if (!declared.has(pluginId)) {
          throw new Error(
            `Plugin "${plugin.id}" called when("${pluginId}") without declaring it in requires or optional`,
          )
        }
        if (available.has(pluginId)) await fn()
      },
      isActive: (pluginId) => activeSet.has(pluginId),
    }
  }

  for (const plugin of resolution.order) {
    // Setups run one at a time, so a read through another plugin's service counts as this one's.
    settingUp = plugin.id
    try {
      await traced(`setup ${plugin.id}`, { 'otw.kind': 'setup', 'otw.plugin': plugin.id }, () =>
        plugin.setup?.(contextFor(plugin, 'setup')),
      )
    } catch (error) {
      throw new PluginBootError(plugin.id, 'setup', error)
    }
  }
  // After every setup(), so an admin entry can use any plugin's services and slots.
  for (const plugin of resolution.order) {
    const admin = prepared.adminEntries.get(plugin.id)
    if (!admin) continue
    settingUp = plugin.id
    try {
      await traced(
        `admin setup ${plugin.id}`,
        { 'otw.kind': 'setup', 'otw.plugin': plugin.id },
        () => admin.setup(contextFor(plugin, 'admin')),
      )
    } catch (error) {
      throw new PluginBootError(plugin.id, 'admin setup', error)
    }
  }
  settingUp = undefined
  options.traces?.setListeners(traceListeners, {
    headers: [...traceHeaders],
    proxied: addressFromProxy,
    addressHeader,
    trusts,
  })
  await options.traces?.setEnabled(tracingRequested)
  // Every site counts by address (its own sign-in does), and a key's list and the request log
  // read the same note: taken from here on, where the site's instrumentation didn't start it.
  watchClientAddresses()
  sealed = true
  stores.capabilities.seal()
  const label = (pluginId: string) => displayName(installed.get(pluginId), pluginId)
  const layout = stores.settingsLayout.resolve({
    isActive: (pluginId) => activeSet.has(pluginId),
    label,
    automaticUrl: (pluginId) => adminPath(pluginId, '/settings'),
  })
  for (const page of layout.pages) {
    if (page.automatic) {
      try {
        stores.adminPages.add(page.key, page.url, {
          pluginId: page.pluginId,
          settingsPage: page.key,
        })
      } catch (error) {
        throw new PluginBootError(page.pluginId, 'setup', error)
      }
    }
    stores.menu.add({
      ...page.menu,
      key: page.key,
      pluginId: page.pluginId,
      url: page.url,
      capability: page.capability,
    })
  }
  settingsPages = new Map(layout.pages.map((page) => [page.key, page]))
  const menuWarnings = stores.menu.seal({
    active: resolution.order.map((plugin) => plugin.id),
    installed: new Set(installed.keys()),
    label,
    icon: (pluginId) => {
      const icon = installed.get(pluginId)?.icon ?? 'admin'
      if (!icon.startsWith('data:')) return icon as AdminIconName
      const file = imageFile(icon)
      if (!file) return 'admin'
      menuIcons.set(pluginId, file)
      return imageAddress(apiPath(CORE, `/icons/${pluginId}`), file) as MenuIcon
    },
  })

  contentRoutes = new ContentRoutes({
    types: contentTypes.list(),
    taxonomies: taxonomies.list(),
    overrides: options.routes ?? {},
    used: (key) => overridesUsed.add(key),
  })
  const resolveContent = createSiteContent({
    db,
    content,
    routes: () => contentRoutes,
    can: (user, capability, ...args) => stores.capabilities.can(user, capability, ...args),
    setting: (key) => {
      const value = (values as Record<string, unknown>)[key]
      return typeof value === 'string' ? value : undefined
    },
    getUsers: (ids) => auth.getUsers(ids),
    media: (ids) => media.getMany(ids),
    template: (view, name) => templates.stored(view, name),
  })

  const registrationWarnings = [
    ...unusedOverrideWarnings(options.routes, overridesUsed),
    ...contentScreens
      .allMetaBoxes()
      .flatMap((box) =>
        (box.fields ?? [])
          .filter((key) => !metaFields.get(key))
          .map(
            (key) =>
              `Meta box "${box.key}" shows custom field "${key}", which no active plugin registers`,
          ),
      ),
    ...layout.warnings,
    ...menuWarnings,
    ...routeScopes
      .filter(({ scope }) => !scopeStore.get(scope))
      .map(
        ({ what, scope }) => `${what} asks for undefined scope "${scope}"; no API key can call it`,
      ),
    ...scopeStore
      .list()
      .filter((scope) => !stores.capabilities.isDefined(scope.capability))
      .map(
        (scope) =>
          `Scope "${scope.name}" needs undeclared capability "${scope.capability}"; only administrators' keys can have it`,
      ),
    ...requiredCapabilities
      .filter(({ capability }) => !stores.capabilities.isDefined(capability))
      .map(
        ({ what, capability }) =>
          `${what} requires undeclared capability "${capability}"; only administrators can use it`,
      ),
  ]
  for (const warning of registrationWarnings) logger.warn(warning)
  const warnings = [...resolution.warnings, ...settings.warnings, ...registrationWarnings]

  return buildKernel({
    coreVersion,
    origins,
    prepared,
    resolution,
    skipped,
    warnings,
    stores,
    values,
    settingsByKey,
    settingsPages,
    installed,
    auth,
    signIns,
    content,
    contentTypes,
    contentScreens,
    failedSave: failedSaves.read,
    templates,
    resolveContent,
    media,
    mediaStorage,
    sitemap: createSitemap({
      db,
      types: () => contentTypes.list(),
      taxonomies: () => taxonomies.list(),
      permalinks: (entries) => content.permalinks(entries),
      archiveUrl: (type) => content.archiveUrl(type),
      termUrl: (term) => content.termUrl(term),
      filter: (entries, context) => stores.hooks.applyFilters('sitemap.entries', entries, context),
      pages: (pages) => stores.hooks.applyFilters('sitemap.pages', pages, {}),
    }),
    siteOrigin,
    crossOrigin,
    maxUploadBytes,
    directUploads: () => mediaUploads.direct(),
    mail,
    jobs,
    webhooks,
    cache: cache.for(APP),
    accounts,
    resolveAccount,
    signInProviders: (screen, next) => signInProviders.links(screen, next),
    users,
    privacy,
    apiKeys,
    connections,
    keyFor: async (request, key, scope) => {
      const found = await apiKeys.authenticate(key, scope, addressToAllow(request))
      if ('refused' in found && found.refused === 'address') keyRefusedByAddress(request)
      return found
    },
    keyLimited,
    listedOrigins,
    limited,
  })
}

/** `?a=1&b=2` from a page's search parameters, or nothing: the page's own address, to come back to. */
function queryString(searchParams: SearchParams): string {
  const query = new URLSearchParams()
  for (const [name, value] of Object.entries(searchParams)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
      query.append(name, item)
    }
  }
  const text = query.toString()
  return text ? `?${text}` : ''
}

function unusedOverrideWarnings(
  routes: KernelOptions['routes'],
  used: ReadonlySet<string>,
): string[] {
  return Object.keys(routes ?? {})
    .filter((key) => !used.has(key))
    .map((key) => `Route override "${key}" does not match any registered page route`)
}

function buildKernel(input: {
  coreVersion: string
  prepared: Prepared
  resolution: Resolution
  skipped: SkippedPlugin[]
  warnings: string[]
  stores: {
    hooks: HookBus
    registries: RegistryStore
    services: ServiceStore
    slots: SlotStore
    capabilities: CapabilityStore
    pages: Router<PageEntry>
    accountPages: AccountPage[]
    apis: Router<ApiEntry>
    adminPages: Router<AdminPageEntry>
    menu: AdminMenu
  }
  values: SettingsValues
  settingsByKey: ReadonlyMap<string, ResolvedSetting>
  settingsPages: ReadonlyMap<string, ResolvedSettingsPage>
  installed: ReadonlyMap<string, PluginDefinition>
  auth: AuthService
  signIns: SignInService
  content: ContentService
  contentTypes: ContentTypeStore
  contentScreens: ContentScreenStore
  failedSave: Kernel['failedSave']
  templates: TemplateStore
  resolveContent: ReturnType<typeof createSiteContent>
  origins: OriginPolicy
  media: MediaService
  mediaStorage: () => MediaStorage
  sitemap: Sitemap
  /** The site's address: the one in Settings, or else the one this request came to. */
  siteOrigin: (request: Request) => string
  /** Told when a post is refused as from another site's page. */
  crossOrigin: (request: Request) => void
  maxUploadBytes: number
  directUploads: () => { minBytes: number } | null
  mail: MailService
  jobs: JobService
  webhooks: WebhookService
  cache: Omit<CacheApi, 'store'>
  accounts: AccountService
  resolveAccount: ReturnType<typeof createAccountPages>
  signInProviders: Kernel['signInProviders']
  users: UsersService
  privacy: PrivacyService
  apiKeys: ApiKeyService
  connections: ConnectionService
  keyFor: ApiDependencies['keyFor']
  keyLimited: ApiDependencies['keyLimited']
  listedOrigins: ApiDependencies['listedOrigins']
  limited: LimitCheck
}): Kernel {
  const { prepared, stores, values, installed, origins } = input
  const { options, logger, db } = prepared
  const active = input.resolution.order.map((plugin) => plugin.id)
  const activeSet = new Set(active)
  const configured = new Set(prepared.configured)
  const capabilities = stores.capabilities

  const settingsPage = (key: string, user: User): SettingsResolution => {
    const page = input.settingsPages.get(key)
    if (!page) return { kind: 'not-found' }
    if (!capabilities.can(user, 'core.access_admin') || !capabilities.can(user, page.capability)) {
      return { kind: 'forbidden' }
    }
    const roles = capabilities.roles().map(({ id, label }) => ({ id, label }))
    const view = pageView(page, { settings: input.settingsByKey, roles })
    return { kind: 'settings', key, title: page.title, view }
  }

  /**
   * A content type's screens need the type's `edit` capability, as edit.php and post-new.php need
   * `edit_posts`; an entry's edit screen needs the meta capability on that entry too.
   */
  /** A taxonomy's screen needs `manage_`, as edit-tags.php does; a term's, `edit_` on it too. */
  const taxonomyScreen = async (
    screen: { name: string; screen: 'terms' | 'term' },
    params: Record<string, string>,
    user: User,
  ): Promise<AdminResolution> => {
    const taxonomy = input.content.getTaxonomy(screen.name)!
    if (
      !capabilities.can(user, 'core.access_admin') ||
      !capabilities.can(user, taxonomy.capabilities.manage)
    ) {
      return { kind: 'forbidden' }
    }
    if (screen.screen === 'terms') return { kind: 'taxonomy-terms', taxonomy }
    const term = await input.content.getTerm(params.id ?? '')
    if (term?.taxonomy !== taxonomy.name) return { kind: 'not-found' }
    if (!capabilities.can(user, taxonomy.capabilities.editTerm, term)) return { kind: 'forbidden' }
    return { kind: 'taxonomy-term', taxonomy, term }
  }

  /** The library and Add New need `core.upload_files`, as upload.php does; a file's screen, `core.edit_media` on it. */
  const mediaScreen = async (
    screen: MediaScreen,
    params: Record<string, string>,
    user: User,
  ): Promise<AdminResolution> => {
    if (
      !capabilities.can(user, 'core.access_admin') ||
      !capabilities.can(user, 'core.upload_files')
    ) {
      return { kind: 'forbidden' }
    }
    if (screen === 'library') return { kind: 'media-library' }
    if (screen === 'new') return { kind: 'media-new' }
    const item = await input.media.get(params.id ?? '')
    if (!item) return { kind: 'not-found' }
    if (!capabilities.can(user, 'core.edit_media', item)) return { kind: 'forbidden' }
    return { kind: 'media-edit', item }
  }

  const contentScreen = async (
    screen: { type: string; screen: ContentScreen },
    params: Record<string, string>,
    user: User,
  ): Promise<AdminResolution> => {
    const type = input.contentTypes.get(screen.type)!
    if (
      !capabilities.can(user, 'core.access_admin') ||
      !capabilities.can(user, type.capabilities.edit)
    ) {
      return { kind: 'forbidden' }
    }
    if (screen.screen === 'list') return { kind: 'content-list', type }
    if (screen.screen === 'new') return { kind: 'content-edit', type, entry: null }
    const entry = await input.content.get(params.id ?? '')
    if (entry?.type !== type.name) return { kind: 'not-found' }
    if (!capabilities.can(user, type.capabilities.editEntry, entry)) return { kind: 'forbidden' }
    if (screen.screen === 'revisions') return { kind: 'content-revisions', type, entry }
    return { kind: 'content-edit', type, entry }
  }

  return {
    coreVersion: input.coreVersion,
    brand: options.brand ?? DEFAULT_BRAND,
    active,
    skipped: input.skipped,
    databaseUpdates: prepared.databaseUpdates,
    updates: options.updates ?? null,
    warnings: input.warnings,
    generation: prepared.generation,
    activation: options.active ? 'pinned' : 'database',
    get db() {
      return db.current
    },
    isCurrent: async () => (await readGeneration(db.root)) === prepared.generation,
    isActive: (pluginId) => activeSet.has(pluginId),
    transaction: (fn) => db.transaction(fn),
    applyFilters: (name, value, context) => stores.hooks.applyFilters(name, value, context),
    doAction: (name, payload) => stores.hooks.doAction(name, payload),
    service: (name) => stores.services.get(name) as never,
    registry: (name) => stores.registries.view(APP, name),
    setting: (key) => values[key],
    url: (name, params) => stores.pages.url(name, params),
    async resolvePage(pathname, searchParams = {}, options = {}) {
      /** The site's address for this request: its own when set, else as the request names it. */
      const pageOrigin = (headers: Headers | undefined): string => {
        const site = values['site.url']
        if (site && URL.canParse(site)) return new URL(site).origin
        const first = (value: string | null | undefined) => value?.split(',')[0]?.trim()
        const host =
          (origins.trustProxy ? first(headers?.get('x-forwarded-host')) : undefined) ||
          headers?.get('host')
        const proto = first(headers?.get('x-forwarded-proto')) === 'https' ? 'https' : 'http'
        return host && URL.canParse(`${proto}://${host}`)
          ? new URL(`${proto}://${host}`).origin
          : 'http://localhost'
      }
      const match = stores.pages.match(pathname)
      if (!match) return null
      const { pluginId, route } = match.route.value
      // Looked up on the first call only: most pages never ask, and a session costs a query.
      let lookup: Promise<User | null> | undefined
      const user = () => (lookup ??= options.user?.() ?? Promise.resolve(null))
      const here = `${pathname}${queryString(searchParams)}`
      // The request itself, asked for now that a page matched: other paths never pay for it.
      const asked = await options.request?.()
      const tags = new Set<string>()
      let personal = false
      const context: PageContext = {
        params: match.params,
        searchParams,
        user,
        async requireUser() {
          const signedIn = await user()
          if (!signedIn) throw new PageRedirect(signInUrl(here))
          return signedIn
        },
        cookies: {
          get: (name) => asked?.cookie(name),
          site: (name) =>
            readSiteCookie(
              (each) => asked?.cookie(each),
              name,
              pageOrigin(asked?.headers).startsWith('https:'),
            ),
        },
        tag(...names) {
          for (const name of names) {
            if (typeof name !== 'string' || !name.startsWith(`${pluginId}.`) || name.length > 200) {
              throw new Error(
                `Page "${match.route.key}" tags must be text that starts with "${pluginId}.", not "${String(name)}"`,
              )
            }
            tags.add(name)
          }
        },
        personal() {
          personal = true
        },
        flash: prepared.flash.decode(searchParams.flash),
        origin: pageOrigin(asked?.headers),
        accountMenu: () =>
          accountMenu(stores.accountPages, (each) => stores.pages.url(each), pathname),
      }
      const key = match.route.key
      const span = { 'otw.kind': 'page', 'otw.plugin': pluginId, 'otw.route': key }
      const data = route.load
        ? await traced(`load ${key}`, span, () => route.load!(context))
        : undefined
      if (data === null) return null
      const props: PageProps<unknown> = { params: match.params, searchParams, user, data }
      // Asked for twice in a render, by the page's head and by its body: worked out once.
      let described: Promise<PageMetadata> | undefined
      return {
        key,
        pluginId,
        props,
        Component: route.component,
        metadata: () =>
          (described ??= Promise.resolve(
            route.metadata ? traced(`metadata ${key}`, span, () => route.metadata!(props)) : {},
          )),
        tags: [...tags],
        personal,
      }
    },
    slot: (name) => stores.slots.get(name).map((fill) => fill.component) as never,
    handleApi: (request) =>
      dispatchApi(stores.apis, request, {
        logger,
        origins,
        userForSession: (token) => input.auth.userForSession(token),
        limited: input.limited,
        keyFor: input.keyFor,
        keyLimited: input.keyLimited,
        listedOrigins: input.listedOrigins,
        siteOrigin: input.siteOrigin,
        crossOrigin: input.crossOrigin,
        customerFor: (token, origin) => input.connections.authenticate(token, origin),
      }),

    auth: input.auth,
    signIns: input.signIns,
    content: input.content,
    media: input.media,
    mail: input.mail,
    jobs: input.jobs,
    webhooks: input.webhooks,
    uninstallPlan: async (pluginId) => {
      const plugin = installed.get(pluginId)
      return plugin ? uninstallPlan(db, plugin) : null
    },
    cache: input.cache,
    accounts: input.accounts,
    users: input.users,
    privacy: input.privacy,
    apiKeys: input.apiKeys,
    connections: input.connections,
    resolveAccount: (pathname, searchParams, user, cookies) =>
      input.resolveAccount(pathname, searchParams, user, cookies),
    signInProviders: input.signInProviders,
    maxUploadBytes: input.maxUploadBytes,
    get directUploads() {
      return input.directUploads()
    },
    serveUpload: (request, key) => serveUpload(input.mediaStorage(), key, request),
    sitemap: (request, parts) =>
      parts
        ? sitemapFile(input.sitemap, input.siteOrigin(request), parts)
        : sitemapIndex(input.sitemap, input.siteOrigin(request)),
    robots: (request) => robots(input.siteOrigin(request)),
    can: (user, capability, ...args) => capabilities.can(user, capability, ...args),
    roles: () => capabilities.roles(),
    rolesToGive: (user, target) =>
      capabilities
        .roles()
        .filter((role) => capabilities.can(user, 'core.promote_user', target ?? null, role.id)),
    capabilities: () => capabilities.capabilities(),

    plugins: () =>
      options.plugins.map((plugin): PluginStatus => {
        const on = configured.has(plugin.id)
        const status = activeSet.has(plugin.id) ? 'active' : on ? 'failed' : 'inactive'
        return {
          id: plugin.id,
          name: displayName(plugin, plugin.id),
          version: plugin.version,
          description: plugin.description,
          requires: plugin.requires ?? {},
          status,
          reason:
            status === 'failed'
              ? input.skipped.find((entry) => entry.id === plugin.id)?.reason
              : undefined,
          blockers: on
            ? deactivationBlockers(plugin.id, options.plugins, configured)
            : activationBlockers(plugin, installed, configured, input.coreVersion),
        }
      }),

    settingsPage,

    async resolveAdminPage(pathname, searchParams, user) {
      const match = stores.adminPages.match(pathname)
      if (!match) return { kind: 'not-found' }
      const entry = match.route.value
      if ('settingsPage' in entry) return settingsPage(entry.settingsPage, user)
      if ('content' in entry) return contentScreen(entry.content, match.params, user)
      if ('taxonomy' in entry) return taxonomyScreen(entry.taxonomy, match.params, user)
      if ('media' in entry) return mediaScreen(entry.media, match.params, user)
      if ('user' in entry) {
        if (
          !capabilities.can(user, 'core.access_admin') ||
          !capabilities.can(user, 'core.manage_users')
        ) {
          return { kind: 'forbidden' }
        }
        const target = await input.users.get(match.params.id ?? '')
        if (!target) return { kind: 'not-found' }
        // Someone above the viewer isn't theirs to open, let alone change.
        if (!capabilities.can(user, 'core.edit_user', target)) return { kind: 'forbidden' }
        return { kind: 'user-edit', target }
      }
      const { pluginId, page } = entry
      if (
        !capabilities.can(user, 'core.access_admin') ||
        !capabilities.can(user, page.capability)
      ) {
        return { kind: 'forbidden' }
      }
      const context = { params: match.params, searchParams, user }
      let data: unknown
      try {
        data = page.load
          ? await traced(
              `load ${pluginId}.${page.name}`,
              {
                'otw.kind': 'admin',
                'otw.plugin': pluginId,
                'otw.route': `${pluginId}.${page.name}`,
              },
              () => page.load!(context),
            )
          : undefined
      } catch (error) {
        if (error instanceof ForbiddenError) return { kind: 'forbidden' }
        throw error
      }
      if (data === null) return { kind: 'not-found' }
      const props = { ...context, data }
      return {
        kind: 'page',
        key: match.route.key,
        pluginId,
        title: typeof page.title === 'function' ? page.title(props) : page.title,
        titleAction: page.titleAction?.(props) ?? null,
        props,
        Component: page.component,
      }
    },

    adminMenu: (user) =>
      stores.menu.build(user, (u, capability) => capabilities.can(u, capability)),

    contentScreens: (type) => input.contentScreens.for(type),
    failedSave: input.failedSave,
    resolveContent: (pathname, searchParams, user) =>
      input.resolveContent(pathname, searchParams, user),
    contentTemplate: (view, name) => input.templates.get(view, name),
    adminUrl: (name, params) => stores.adminPages.url(name, params),
    actionUrl: (pluginId, name) => actionPath(pluginId, name),
    readFlash: (value) => prepared.flash.decode(value),
  }
}
