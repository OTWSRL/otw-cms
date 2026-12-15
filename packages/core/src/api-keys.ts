import { createHash, randomBytes } from 'node:crypto'
import { BlockList, isIP } from 'node:net'
import type { ApiKey, ApiScope, ScopeDefinition, User } from '@otwdesign/sdk'
import { sql } from 'drizzle-orm'
import { rangeIsNear } from './near'
import type { DatabaseContext } from './database'

/*
 * API keys: how a script or another server acts on the site. A key belongs to the user who
 * made it and reaches only the routes that take keys, and of those only the ones whose scope
 * it was given. What it may do there is still asked of its owner's role, as it stands at each
 * request: a key never does more than its owner could, and stops with them.
 *
 * The key itself is shown once. The site keeps a hash of it, so a copy of the database opens
 * nothing.
 */

/** A key as issued: `otw_` and 32 random bytes in 43 characters. Compared as written, by its hash. */
const KEY = /^otw_[A-Za-z0-9_-]{43}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SCOPE = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9_.-]*:[a-z][a-z_-]*$/
export const MAX_KEYS_PER_USER = 25
/** What it takes to have keys: asked when one is made, and again each time one is used. */
const MAKE_KEYS = 'core.manage_api_keys'
const MAX_NAME = 100
const MAX_ADDRESSES = 20
/** How stale "last used" may be: a key in use writes once in a while, not on every request. */
const LAST_USED_EVERY_MS = 5 * 60 * 1000

export type ApiKeyErrorCode = 'invalid_input' | 'forbidden' | 'not_found' | 'too_many'

/** Messages are written for the person filling in the form. */
export class ApiKeyError extends Error {
  readonly code: ApiKeyErrorCode

  constructor(code: ApiKeyErrorCode, message: string) {
    super(message)
    this.name = 'ApiKeyError'
    this.code = code
  }
}

/** The scopes plugins define in `setup()`: what a key can be allowed. */
export class ScopeStore {
  readonly #scopes = new Map<string, ApiScope>()
  readonly #assertOpen: (what: string) => void

  constructor(assertOpen: (what: string) => void) {
    this.#assertOpen = assertOpen
  }

  define(pluginId: string, name: string, definition: ScopeDefinition): void {
    this.#assertOpen(`scope "${name}"`)
    const fail = (problem: string): never => {
      throw new Error(`Scope "${name}" from "${pluginId}" ${problem}`)
    }
    if (typeof name !== 'string' || name.length > 80 || !SCOPE.test(name)) {
      fail('needs a name such as "shop.orders:read"')
    }
    if (!name.startsWith(`${pluginId}.`)) fail(`must start with "${pluginId}."`)
    if (this.#scopes.has(name)) fail('is already defined')
    if (!definition || typeof definition.label !== 'string' || definition.label.trim() === '') {
      fail('needs a label')
    }
    if (typeof definition.capability !== 'string' || (definition.capability as string) === '') {
      fail('needs the capability its routes ask of a signed-in user')
    }
    this.#scopes.set(name, {
      name,
      pluginId,
      label: definition.label,
      capability: definition.capability,
    } as ApiScope)
  }

  get(name: string): ApiScope | undefined {
    return this.#scopes.get(name)
  }

  list(): ApiScope[] {
    return [...this.#scopes.values()]
  }
}

interface KeyRow {
  id: string
  user_id: string
  name: string
  prefix: string
  scopes: string[]
  allowed_addresses: string[]
  expires_at: Date | string | null
  last_used_at: Date | string | null
  revoked_at: Date | string | null
  created_at: Date | string
}

const date = (value: Date | string | null): Date | null => (value ? new Date(value) : null)

const fromRow = (row: KeyRow): ApiKey => ({
  id: row.id,
  userId: row.user_id,
  name: row.name,
  prefix: row.prefix,
  scopes: row.scopes,
  allowedAddresses: row.allowed_addresses,
  expiresAt: date(row.expires_at),
  lastUsedAt: date(row.last_used_at),
  revokedAt: date(row.revoked_at),
  createdAt: new Date(row.created_at),
})

const hashOf = (key: string): string => createHash('sha256').update(key).digest('hex')

const rowsOf = <T>(result: unknown): T[] => (result as { rows?: T[] }).rows ?? []

/** An address or a range (`203.0.113.0/24`) as a key's list may hold it, or `null`. */
function parseAddress(
  text: string,
): { address: string; prefix: number; family: 'ipv4' | 'ipv6' } | null {
  const [address = '', bits, ...rest] = text.split('/')
  const version = isIP(address)
  if (version === 0 || rest.length > 0) return null
  const most = version === 4 ? 32 : 128
  if (bits !== undefined && !/^\d{1,3}$/.test(bits)) return null
  const prefix = bits === undefined ? most : Number(bits)
  if (prefix > most) return null
  return { address, prefix, family: version === 4 ? 'ipv4' : 'ipv6' }
}

/** Whether a request's address is one a key may be used from. */
function addressAllowed(allowed: readonly string[], address: string | null): boolean {
  if (allowed.length === 0) return true
  if (address === null || isIP(address) === 0) return false
  const list = new BlockList()
  for (const each of allowed) {
    const parsed = parseAddress(each)
    if (parsed) list.addSubnet(parsed.address, parsed.prefix, parsed.family)
  }
  return list.check(address, isIP(address) === 4 ? 'ipv4' : 'ipv6')
}

export interface NewApiKey {
  name: string
  scopes: readonly string[]
  /** When it stops working; never, when left out. */
  expiresAt?: Date | null
  /** The addresses or ranges it may be used from; anywhere, when empty. */
  allowedAddresses?: readonly string[]
}

/** Why a request's key was turned away. */
export type KeyRefusal = 'invalid' | 'address' | 'scope' | 'capability'

export interface ApiKeyServiceOptions {
  db: DatabaseContext
  scopes: ScopeStore
  can(user: User, capability: string): boolean
  getUser(id: string): Promise<User | null>
  now?: () => Date
  /**
   * Whether a list of allowed addresses can name this machine or a private network, and why
   * not where it can't:
   * - `'yes'`: the site was told nothing stands in front of it (`CMS_DIRECT`), itself or by
   *   `cms serve`, so such an address is a caller's own;
   * - `'untold'`: it was told nothing at all: a connection from such an address may be a
   *   proxy's, with every caller behind it;
   * - `'proxied'`: a proxy says who is asking, in a header, and a header that names such an
   *   address is never believed.
   * Defaults to `'untold'`.
   */
  near?: 'yes' | 'untold' | 'proxied'
}

/** What an owner is told when a list names such an address and the site was told nothing. */
export const NEAR_ADDRESS_HELP =
  'The site wasn’t told what stands in front of it, and behind a proxy every caller would come from such an address. Where callers reach the site directly, with no proxy, load balancer, tunnel or container’s published port in between, say so with CMS_DIRECT=1 (under cms serve, in its environment). Behind a proxy such an address is never taken.'

/** And where a proxy says who is asking. */
export const NEAR_BEHIND_PROXY_HELP =
  'Behind a proxy the site takes no such address from the proxy’s header: a visitor can write it where the proxy passes the header on. List the callers’ public addresses. (Under cms serve with nothing else in front of it, CMS_DIRECT=1 in its environment makes cms serve’s own word for a direct caller good.)'

export function createApiKeyService(options: ApiKeyServiceOptions) {
  const { db, scopes } = options
  const now = options.now ?? (() => new Date())

  /** The scopes a user may give a key: those whose capability they hold themselves. */
  const givable = (user: User): ApiScope[] =>
    scopes.list().filter((scope) => options.can(user, scope.capability))

  return {
    scopes: () => scopes.list(),
    givable,

    /**
     * A new key for `by`, with scopes `by` could use themselves. The answer's `key` is the only
     * time it exists in the clear: show it, and keep nothing of it.
     */
    async create(by: User, input: NewApiKey): Promise<{ key: string; record: ApiKey }> {
      const invalid = (message: string): never => {
        throw new ApiKeyError('invalid_input', message)
      }
      const name = typeof input.name === 'string' ? input.name.trim() : ''
      if (name === '' || name.length > MAX_NAME) {
        invalid(`Give the key a name of up to ${MAX_NAME} characters, to know it by.`)
      }
      const wanted = [...new Set<unknown>((input.scopes as readonly unknown[] | undefined) ?? [])]
      if (wanted.length === 0) invalid('Choose what the key may do.')
      const mine = new Set<string>(givable(by).map((scope) => scope.name))
      const chosen: string[] = []
      for (const scope of wanted) {
        if (typeof scope !== 'string' || !scopes.get(scope)) {
          throw new ApiKeyError('invalid_input', 'That isn’t a scope a key can have.')
        }
        if (!mine.has(scope)) {
          throw new ApiKeyError('forbidden', 'A key can’t do what you can’t do yourself.')
        }
        chosen.push(scope)
      }
      const expiresAt = input.expiresAt ?? null
      if (expiresAt !== null) {
        if (!(expiresAt instanceof Date) || Number.isNaN(expiresAt.getTime())) {
          invalid('That isn’t a date.')
        }
        if (expiresAt.getTime() <= now().getTime()) invalid('Choose a day in the future.')
      }
      const addresses = [
        ...new Set((input.allowedAddresses ?? []).map((each) => String(each).trim())),
      ].filter(Boolean)
      if (addresses.length > MAX_ADDRESSES) invalid(`List up to ${MAX_ADDRESSES} addresses.`)
      for (const each of addresses) {
        const parsed = parseAddress(each)
        if (!parsed) {
          invalid(`“${each.slice(0, 60)}” isn’t an address or a range such as 203.0.113.0/24.`)
        } else if (options.near !== 'yes' && rangeIsNear(parsed.address, parsed.prefix)) {
          invalid(
            `“${each.slice(0, 60)}” is, or takes in, this server or a private network. ${options.near === 'proxied' ? NEAR_BEHIND_PROXY_HELP : NEAR_ADDRESS_HELP}`,
          )
        }
      }

      const key = `otw_${randomBytes(32).toString('base64url')}`
      return db.transaction(async (tx) => {
        // The user's row is held, so two forms sent at once can't both be the last one allowed.
        await tx.execute(sql`SELECT id FROM cms_users WHERE id = ${by.id}::uuid FOR UPDATE`)
        const [{ n } = { n: 0 }] = rowsOf<{ n: number }>(
          await tx.execute(sql`
            SELECT count(*)::int AS n FROM cms_api_keys
             WHERE user_id = ${by.id}::uuid AND revoked_at IS NULL
          `),
        )
        if (n >= MAX_KEYS_PER_USER) {
          throw new ApiKeyError(
            'too_many',
            `You have ${MAX_KEYS_PER_USER} keys. Revoke one you no longer use first.`,
          )
        }
        const [row] = rowsOf<KeyRow>(
          await tx.execute(sql`
            INSERT INTO cms_api_keys (user_id, name, prefix, key_hash, scopes, allowed_addresses, expires_at)
            VALUES (${by.id}::uuid, ${name}, ${key.slice(0, 12)}, ${hashOf(key)},
                    string_to_array(${chosen.join(',')}, ','),
                    string_to_array(NULLIF(${addresses.join(',')}, ''), ','),
                    ${expiresAt ? expiresAt.toISOString() : null}::timestamptz)
            RETURNING id, user_id, name, prefix, scopes, coalesce(allowed_addresses, '{}') AS allowed_addresses,
                      expires_at, last_used_at, revoked_at, created_at
          `),
        )
        return { key, record: fromRow(row!) }
      })
    },

    /** A user's keys, newest first, revoked ones included. */
    async list(userId: string): Promise<ApiKey[]> {
      if (!UUID.test(userId)) return []
      return rowsOf<KeyRow>(
        await db.current.execute(sql`
          SELECT id, user_id, name, prefix, scopes, coalesce(allowed_addresses, '{}') AS allowed_addresses,
                 expires_at, last_used_at, revoked_at, created_at
            FROM cms_api_keys WHERE user_id = ${userId}::uuid
           ORDER BY created_at DESC, id LIMIT 200
        `),
      ).map(fromRow)
    },

    /** Everyone else's working keys, newest first, with whose each is: for those who manage users. */
    async others(exceptUserId: string): Promise<ApiKey[]> {
      if (!UUID.test(exceptUserId)) return []
      return rowsOf<KeyRow>(
        await db.current.execute(sql`
          SELECT id, user_id, name, prefix, scopes, coalesce(allowed_addresses, '{}') AS allowed_addresses,
                 expires_at, last_used_at, revoked_at, created_at
            FROM cms_api_keys WHERE user_id <> ${exceptUserId}::uuid AND revoked_at IS NULL
           ORDER BY created_at DESC, id LIMIT 100
        `),
      ).map(fromRow)
    },

    /** Ends a key of the user's own, at once and for good. `false` when there was none to end. */
    async revoke(userId: string, keyId: string): Promise<boolean> {
      if (!UUID.test(userId) || !UUID.test(keyId)) return false
      const ended = rowsOf<{ id: string }>(
        await db.current.execute(sql`
          UPDATE cms_api_keys SET revoked_at = now()
           WHERE id = ${keyId}::uuid AND user_id = ${userId}::uuid AND revoked_at IS NULL
          RETURNING id
        `),
      )
      return ended.length > 0
    },

    /**
     * Who a request's key speaks for, on a route that asks for `scope`: the key's owner as they
     * are now, or why the key is turned away. `address` is where the request came from.
     */
    async authenticate(
      presented: string,
      scope: string,
      address: string | null,
    ): Promise<{ user: User; key: ApiKey } | { refused: KeyRefusal }> {
      // As issued, to the character: anything else is no key of ours, and is never looked up.
      if (typeof presented !== 'string' || !KEY.test(presented)) return { refused: 'invalid' }
      const [row] = rowsOf<KeyRow>(
        await db.current.execute(sql`
          SELECT id, user_id, name, prefix, scopes, coalesce(allowed_addresses, '{}') AS allowed_addresses,
                 expires_at, last_used_at, revoked_at, created_at
            FROM cms_api_keys WHERE key_hash = ${hashOf(presented)}
        `),
      )
      if (!row) return { refused: 'invalid' }
      const key = fromRow(row)
      const at = now().getTime()
      if (key.revokedAt || (key.expiresAt && key.expiresAt.getTime() <= at)) {
        return { refused: 'invalid' }
      }
      if (!addressAllowed(key.allowedAddresses, address)) return { refused: 'address' }
      const defined = scopes.get(scope)
      // A scope whose plugin is gone is no longer anything a key can do.
      if (!defined || !key.scopes.includes(scope)) return { refused: 'scope' }
      const user = await options.getUser(key.userId)
      if (!user) return { refused: 'invalid' }
      // The owner's role as it is today: a demotion reaches their keys at once. Someone who
      // may no longer have keys at all has none that work.
      if (!options.can(user, MAKE_KEYS) || !options.can(user, defined.capability)) {
        return { refused: 'capability' }
      }
      if (!key.lastUsedAt || at - key.lastUsedAt.getTime() > LAST_USED_EVERY_MS) {
        await db.current.execute(
          sql`UPDATE cms_api_keys SET last_used_at = ${new Date(at).toISOString()}::timestamptz WHERE id = ${key.id}::uuid`,
        )
      }
      return { user, key }
    },
  }
}

export type ApiKeyService = ReturnType<typeof createApiKeyService>

/** The key in a request's `Authorization: Bearer` header, or `null`. Never read from the address. */
export function bearerKey(request: Request): string | null {
  const header = request.headers.get('authorization')
  if (!header || header.length > 200) return null
  const match = /^Bearer (otw_[^\s]+)$/.exec(header)
  return match ? match[1]! : null
}
