import { createHash, randomBytes } from 'node:crypto'
import type { User } from '@otwdesign/sdk'
import { sql } from 'drizzle-orm'
import { isBareOrigin } from './origins'
import type { DatabaseContext } from './database'

/*
 * Connected sites: how a customer lets a shop front kept on another address see their
 * account. The front never sees a password. It sends the customer to this site, where they
 * sign in and say yes; this site sends them back with a code that is good once and for a
 * minute; and the front's page trades the code for a token (OAuth's authorization code with
 * PKCE, for a client that can keep no secret).
 *
 * A token is for one site (the one that asked) and one customer, opens only the routes that
 * say they take one, works only from that site's pages, and ends when the customer says so,
 * signs out everywhere, changes their password or loses their account. Only hashes of codes
 * and tokens are kept.
 */

/** A code, as issued: good once, for a minute. */
const CODE = /^occ_[A-Za-z0-9_-]{43}$/
/** A token, as issued. Compared as written, by its hash. */
const TOKEN = /^otc_[A-Za-z0-9_-]{43}$/
/** PKCE: what the front made up (43 to 128 unreserved characters), and its SHA-256. */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/
const STATE = /^[A-Za-z0-9._~-]{0,200}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const CODE_SECONDS = 60
export const TOKEN_DAYS = 30
/** How many sites one customer keeps connected: the oldest goes when another is added. */
export const MAX_CONNECTIONS = 20
const MAX_REDIRECT = 2000
const LAST_USED_EVERY_MS = 5 * 60 * 1000

export type ConnectErrorCode =
  /** Nothing can be sent back to the site that asked: it isn't one this site knows. */
  | 'unknown_site'
  /** The request is wrong in a way the site that asked can be told. */
  | 'invalid_request'
  /** A code that isn't good: wrong, used, too old, or not this site's. */
  | 'invalid_grant'

export class ConnectError extends Error {
  readonly code: ConnectErrorCode

  constructor(code: ConnectErrorCode, message: string) {
    super(message)
    this.name = 'ConnectError'
    this.code = code
  }
}

/** What a site asks for, checked: who it is and where the customer goes back to. */
export interface ConnectRequest {
  /** The site's address, as a browser names it: `https://front.example`. */
  client: string
  /** A page of that site's, which the code is sent to. */
  redirectUri: string
  /** The SHA-256 of a secret the site's page keeps until it trades the code. */
  challenge: string
  /** Sent back as it came, for the site to know its own request by. */
  state: string
}

/** A site a customer let into their account. */
export interface Connection {
  id: string
  userId: string
  client: string
  createdAt: Date
  lastUsedAt: Date | null
  expiresAt: Date
}

interface ConnectionRow {
  id: string
  user_id: string
  client: string
  created_at: Date | string
  last_used_at: Date | string | null
  expires_at: Date | string
}

const hashOf = (value: string): string => createHash('sha256').update(value).digest('hex')
const challengeOf = (verifier: string): string =>
  createHash('sha256').update(verifier).digest('base64url')
const rowsOf = <T>(result: unknown): T[] => (result as { rows?: T[] }).rows ?? []
const fromRow = (row: ConnectionRow): Connection => ({
  id: row.id,
  userId: row.user_id,
  client: row.client,
  createdAt: new Date(row.created_at),
  lastUsedAt: row.last_used_at ? new Date(row.last_used_at) : null,
  expiresAt: new Date(row.expires_at),
})

export interface ConnectionServiceOptions {
  db: DatabaseContext
  /** The other sites listed in Settings: the only ones a customer can connect. */
  listedOrigins(): readonly string[]
  getUser(id: string): Promise<User | null>
  now?: () => Date
}

export function createConnectionService(options: ConnectionServiceOptions) {
  const { db } = options
  const now = options.now ?? (() => new Date())
  const text = (value: unknown): string => (typeof value === 'string' ? value : '')

  return {
    /**
     * What a site asks for, as its address's query gives it, checked. Throws `unknown_site`
     * when there's nowhere safe to send an answer (the site isn't listed, or the page to go
     * back to isn't its own): the customer is told here, never sent on. Throws
     * `invalid_request` for the rest.
     */
    check(asked: {
      client?: unknown
      redirectUri?: unknown
      challenge?: unknown
      method?: unknown
      state?: unknown
    }): ConnectRequest {
      const client = text(asked.client)
      if (!isBareOrigin(client) || !options.listedOrigins().includes(client)) {
        throw new ConnectError('unknown_site', 'This site doesn’t know the site that sent you.')
      }
      const redirectUri = text(asked.redirectUri)
      const back =
        redirectUri.length <= MAX_REDIRECT && URL.canParse(redirectUri)
          ? new URL(redirectUri)
          : null
      // The same site, exactly: a look-alike, another port or a part after # is somewhere else.
      if (!back || back.origin !== client || back.hash !== '' || back.username || back.password) {
        throw new ConnectError(
          'unknown_site',
          'The page to go back to isn’t one of the site that sent you.',
        )
      }
      if (text(asked.method) !== 'S256' || !CHALLENGE.test(text(asked.challenge))) {
        throw new ConnectError('invalid_request', 'A code challenge (S256) is needed.')
      }
      const state = text(asked.state)
      if (!STATE.test(state)) throw new ConnectError('invalid_request', 'That state is too long.')
      return { client, redirectUri: back.href, challenge: text(asked.challenge), state }
    },

    /**
     * The customer said yes: a code for the site, and the address to send their browser to
     * with it. The code is good once, for a minute, and only with the secret whose hash came
     * with the request.
     */
    async grant(user: User, request: ConnectRequest): Promise<{ code: string; redirect: string }> {
      const code = `occ_${randomBytes(32).toString('base64url')}`
      const expires = new Date(now().getTime() + CODE_SECONDS * 1000)
      await db.current.execute(sql`
        INSERT INTO cms_connect_codes (code_hash, user_id, client, redirect_uri, challenge, expires_at)
        VALUES (${hashOf(code)}, ${user.id}::uuid, ${request.client}, ${request.redirectUri},
                ${request.challenge}, ${expires.toISOString()}::timestamptz)
      `)
      const back = new URL(request.redirectUri)
      back.searchParams.set('code', code)
      if (request.state !== '') back.searchParams.set('state', request.state)
      return { code, redirect: back.href }
    },

    /** Where to send a customer who said no, or a request that was wrong: back, with why. */
    refusal(request: Pick<ConnectRequest, 'redirectUri' | 'state'>, error: string): string {
      const back = new URL(request.redirectUri)
      back.searchParams.set('error', error)
      if (request.state !== '') back.searchParams.set('state', request.state)
      return back.href
    },

    /**
     * Trades a code for a token, for the site the code was made for. `origin` is where the
     * request came from, as its browser said. Throws `invalid_grant` for a code that isn't
     * good; a code tried a second time also ends the token its first use made, since two
     * holders of one code means one of them stole it.
     */
    async exchange(given: {
      code?: unknown
      verifier?: unknown
      redirectUri?: unknown
      origin: string | null
    }): Promise<{ token: string; expiresAt: Date }> {
      const refused = new ConnectError('invalid_grant', 'That code isn’t good.')
      const code = text(given.code)
      const verifier = text(given.verifier)
      // A code that isn't one can't be looked for. Anything else wrong is found below, after
      // the code is marked used: one try is all a code gets.
      if (!CODE.test(code)) throw refused
      const token = `otc_${randomBytes(32).toString('base64url')}`
      return db
        .transaction(async (tx) => {
          const at = now()
          // Taken in one statement: of two requests with one code, one finds it unused.
          const [row] = rowsOf<{
            user_id: string
            client: string
            redirect_uri: string
            challenge: string
            was_used: boolean
            connection_id: string | null
            expires_at: Date | string
          }>(
            await tx.execute(sql`
            UPDATE cms_connect_codes c SET used_at = coalesce(c.used_at, ${at.toISOString()}::timestamptz)
              FROM (SELECT code_hash, used_at IS NOT NULL AS was_used FROM cms_connect_codes
                     WHERE code_hash = ${hashOf(code)} FOR UPDATE) before
             WHERE c.code_hash = before.code_hash
            RETURNING c.user_id, c.client, c.redirect_uri, c.challenge, before.was_used,
                      c.connection_id, c.expires_at
          `),
          )
          if (!row) throw refused
          if (row.was_used) {
            if (row.connection_id) {
              await tx.execute(sql`
              UPDATE cms_connections SET revoked_at = ${at.toISOString()}::timestamptz
               WHERE id = ${row.connection_id}::uuid AND revoked_at IS NULL
            `)
            }
            // Kept: this transaction ends in an error the caller sees, after the token is ended.
            return { refused: true as const }
          }
          if (
            new Date(row.expires_at).getTime() <= at.getTime() ||
            !VERIFIER.test(verifier) ||
            given.origin !== row.client ||
            text(given.redirectUri) !== row.redirect_uri ||
            challengeOf(verifier) !== row.challenge ||
            !options.listedOrigins().includes(row.client) ||
            !(await options.getUser(row.user_id))
          ) {
            return { refused: true as const }
          }
          const expiresAt = new Date(at.getTime() + TOKEN_DAYS * 86_400_000)
          const [made] = rowsOf<{ id: string }>(
            await tx.execute(sql`
            INSERT INTO cms_connections (user_id, client, token_hash, expires_at)
            VALUES (${row.user_id}::uuid, ${row.client}, ${hashOf(token)},
                    ${expiresAt.toISOString()}::timestamptz)
            RETURNING id
          `),
          )
          await tx.execute(sql`
          UPDATE cms_connect_codes SET connection_id = ${made!.id}::uuid
           WHERE code_hash = ${hashOf(code)}
        `)
          // A customer keeps so many sites connected: the oldest give way.
          await tx.execute(sql`
          UPDATE cms_connections SET revoked_at = ${at.toISOString()}::timestamptz
           WHERE user_id = ${row.user_id}::uuid AND revoked_at IS NULL AND id IN (
             SELECT id FROM cms_connections
              WHERE user_id = ${row.user_id}::uuid AND revoked_at IS NULL
              ORDER BY created_at DESC, id OFFSET ${MAX_CONNECTIONS})
        `)
          return { token, expiresAt }
        })
        .then((result) => {
          if ('refused' in result) throw refused
          return result
        })
    },

    /**
     * Whose token this is, for a request from `origin`, or `null`: the token must be good, of
     * the site the request came from, and that site still one this site lists.
     */
    async authenticate(presented: string, origin: string | null): Promise<User | null> {
      if (typeof presented !== 'string' || !TOKEN.test(presented) || origin === null) return null
      const [row] = rowsOf<ConnectionRow & { revoked_at: Date | string | null }>(
        await db.current.execute(sql`
          SELECT id, user_id, client, created_at, last_used_at, expires_at, revoked_at
            FROM cms_connections WHERE token_hash = ${hashOf(presented)}
        `),
      )
      if (!row || row.revoked_at) return null
      const at = now().getTime()
      if (new Date(row.expires_at).getTime() <= at) return null
      if (row.client !== origin || !options.listedOrigins().includes(row.client)) return null
      const user = await options.getUser(row.user_id)
      if (!user) return null
      if (!row.last_used_at || at - new Date(row.last_used_at).getTime() > LAST_USED_EVERY_MS) {
        await db.current.execute(sql`
          UPDATE cms_connections SET last_used_at = ${new Date(at).toISOString()}::timestamptz
           WHERE id = ${row.id}::uuid
        `)
      }
      return user
    },

    /** Ends the connection a token is, when it's presented from its own site: its "sign out". */
    async end(presented: string, origin: string | null): Promise<void> {
      if (typeof presented !== 'string' || !TOKEN.test(presented) || origin === null) return
      await db.current.execute(sql`
        UPDATE cms_connections SET revoked_at = ${now().toISOString()}::timestamptz
         WHERE token_hash = ${hashOf(presented)} AND client = ${origin} AND revoked_at IS NULL
      `)
    },

    /** The sites a customer has let in and that still work, newest first. */
    async list(userId: string): Promise<Connection[]> {
      if (!UUID.test(userId)) return []
      return rowsOf<ConnectionRow>(
        await db.current.execute(sql`
          SELECT id, user_id, client, created_at, last_used_at, expires_at FROM cms_connections
           WHERE user_id = ${userId}::uuid AND revoked_at IS NULL
             AND expires_at > ${now().toISOString()}::timestamptz
           ORDER BY created_at DESC, id
        `),
      ).map(fromRow)
    },

    /** Ends one site's way in, at once. `false` when there was none to end. */
    async revoke(userId: string, connectionId: string): Promise<boolean> {
      if (!UUID.test(userId) || !UUID.test(connectionId)) return false
      const ended = rowsOf<{ id: string }>(
        await db.current.execute(sql`
          UPDATE cms_connections SET revoked_at = ${now().toISOString()}::timestamptz
           WHERE id = ${connectionId}::uuid AND user_id = ${userId}::uuid AND revoked_at IS NULL
          RETURNING id
        `),
      )
      return ended.length > 0
    },

    /** Ends every site's way into an account: with its sessions, when they are all ended. */
    async revokeAll(userId: string): Promise<void> {
      if (!UUID.test(userId)) return
      await db.current.execute(sql`
        UPDATE cms_connections SET revoked_at = ${now().toISOString()}::timestamptz
         WHERE user_id = ${userId}::uuid AND revoked_at IS NULL
      `)
      await db.current.execute(sql`DELETE FROM cms_connect_codes WHERE user_id = ${userId}::uuid`)
    },

    /** Deletes codes and tokens long past use. For the daily clean-up. */
    async sweep(): Promise<void> {
      const at = now()
      const day = new Date(at.getTime() - 86_400_000).toISOString()
      const month = new Date(at.getTime() - 30 * 86_400_000).toISOString()
      await db.current.execute(
        sql`DELETE FROM cms_connect_codes WHERE expires_at < ${day}::timestamptz`,
      )
      await db.current.execute(sql`
        DELETE FROM cms_connections
         WHERE expires_at < ${month}::timestamptz OR revoked_at < ${month}::timestamptz
      `)
    },
  }
}

export type ConnectionService = ReturnType<typeof createConnectionService>

/** The customer token in a request's `Authorization: Bearer` header, or `null`. */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization')
  if (!header || header.length > 200) return null
  const match = /^Bearer (otc_[^\s]+)$/.exec(header)
  return match ? match[1]! : null
}
