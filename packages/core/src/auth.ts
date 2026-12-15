import { createHash, randomBytes } from 'node:crypto'
import type { Database, User } from '@otwdesign/sdk'
import { and, asc, count, eq, gt, ilike, inArray, lt, or, sql, type SQL } from 'drizzle-orm'
import { ADMINISTRATOR } from './capabilities'
import { loginFailures, sessions, signIns, users } from './core-schema'
import type { DatabaseContext } from './database'
import { hashPassword, verifyPassword, type HashCost } from './passwords'

export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000
export const MAX_LOGIN_FAILURES = 5
export const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000
export const MIN_PASSWORD_LENGTH = 10
export const MAX_PASSWORD_LENGTH = 200

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const TOKEN = /^[A-Za-z0-9_-]{43}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Serialises first-run setup so two visitors can't both become the first administrator.
const SETUP_LOCK = 727_002

export type AuthErrorCode =
  | 'invalid_input'
  | 'invalid_credentials'
  | 'throttled'
  | 'email_taken'
  | 'unknown_role'
  | 'last_administrator'
  | 'not_found'
  | 'already_set_up'
  | 'invalid_token'
  | 'closed'
  | 'forbidden'
  | 'own_role'
  | 'own_account'

/** Messages are written for the person filling in the form. */
export class AuthError extends Error {
  readonly code: AuthErrorCode

  constructor(code: AuthErrorCode, message: string) {
    super(message)
    this.name = 'AuthError'
    this.code = code
  }
}

export interface NewUser {
  email: string
  name?: string
  role: string
  password: string
}

export interface AuthService {
  createUser(input: NewUser): Promise<User>
  /** First-run setup. Fails once any user exists. */
  createFirstAdministrator(input: Omit<NewUser, 'role'>): Promise<User>
  hasUsers(): Promise<boolean>
  /** Every user by email, or only those with one of `roles`, such as an Author dropdown's. */
  listUsers(options?: { roles?: readonly string[] }): Promise<User[]>
  /**
   * A page of users by email, as users.php lists them: one role's, and those whose email or
   * name has every word of `search`, with how many match.
   */
  findUsers(query?: UserQuery): Promise<{ users: User[]; total: number }>
  /** How many users each role has, in one query: the list's role views. */
  countUsersByRole(): Promise<Record<string, number>>
  /** These users, for showing who wrote a page of entries; ids that aren't users are left out. */
  getUsers(ids: readonly string[]): Promise<User[]>
  /** Whether any of these users is the author of an entry or a file: asked before deleting them. */
  hasContent(userIds: readonly string[]): Promise<boolean>
  /** Refuses to demote the last administrator. */
  setRole(userId: string, role: string): Promise<User>
  /** All or none, like WordPress's "Change role to…"; refuses to leave no administrator. */
  setRoles(userIds: readonly string[], role: string): Promise<User[]>
  /**
   * The user whose email and password these are, throttled per email address, without signing
   * them in: a sign-in step may still stand between them and a session.
   */
  identify(email: string, password: string): Promise<User>
  /** `identify()`, and a new session's token, whatever sign-in step a plugin has added. */
  signIn(email: string, password: string): Promise<{ user: User; token: string }>
  /**
   * Whether `password` is the user's, as a form that changes their email or password asks:
   * counted against the same failed attempts as signing in. Throws `throttled` past them.
   */
  checkPassword(email: string, password: string): Promise<boolean>
  /** Ends every session of the user's but `except`, the one they're using, and held sign-ins. */
  signOutEverywhere(userId: string, except?: string | null): Promise<void>
  createSession(userId: string): Promise<string>
  userForSession(token: string | null | undefined): Promise<User | null>
  signOut(token: string | null | undefined): Promise<void>
  /**
   * The same changes made by a person, held to what their role covers: every screen, action and
   * route that changes users for someone goes through this. The functions above are the system's
   * own (first-run setup, a command, a plugin that has decided for itself) and have no ceiling.
   */
  acting(by: User): ActingAuth
}

/**
 * What one user may do to others. Each call goes by the role the user has in the database at
 * that moment, not the one their page was rendered with, and refuses with `forbidden`.
 */
export interface ActingAuth {
  /** A new user with a role this one's covers. */
  createUser(input: NewUser): Promise<User>
  /**
   * All or none. Refuses a role this user's doesn't cover, any user whose role it doesn't cover,
   * and their own (`own_role`): nobody changes their own role.
   */
  setRoles(userIds: readonly string[], role: string): Promise<User[]>
  /**
   * Runs `change` on a user whose role this one's covers, in a transaction that holds both
   * users' rows, so neither role moves until it's done. Keep it to the database: what can't be
   * undone waits for the commit.
   */
  change<T>(userId: string, change: (subject: User) => Promise<T>): Promise<T>
  /**
   * Deletes users for good, all or none, up to `MAX_DELETED_AT_ONCE`. Refuses any whose role
   * this user's doesn't cover, their own account (`own_account`), and to leave the site without
   * an administrator. Their sessions and fields go with them; what they wrote and uploaded
   * stays, with no author, or goes to `reassignTo`'s name.
   */
  deleteUsers(userIds: readonly string[], options?: { reassignTo?: string | null }): Promise<User[]>
}

/** As many users as a page of the list selects. */
export const MAX_DELETED_AT_ONCE = 100

export interface UserQuery {
  role?: string
  search?: string
  /** 1 to 100; defaults to 20, as WordPress's users screen shows. */
  limit?: number
  offset?: number
}

const MAX_USER_PAGE = 100
const MAX_SEARCH_WORDS = 10

function likeTerm(term: string): string {
  return `%${term.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
}

export interface AuthServiceOptions {
  roleExists(role: string): boolean
  /** Whether everything `role` allows, the role `by` allows too. See `CapabilityStore.covers`. */
  roleCovers(by: string, role: string): boolean
  hashCost?: HashCost
  now?: () => Date
  /**
   * Called for each user about to be deleted, in the delete's transaction with the account
   * still there, and again once it's gone.
   */
  deleting?(user: User, reassignTo: User | null): Promise<void>
  deleted?(user: User, reassignTo: User | null): Promise<void>
}

const userColumns = { id: users.id, email: users.email, name: users.name, role: users.role }

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function createAuthService(db: DatabaseContext, options: AuthServiceOptions): AuthService {
  const now = options.now ?? (() => new Date())
  // Unknown emails still pay for a hash, so response time doesn't reveal which accounts exist.
  let decoy: Promise<string> | undefined
  const decoyHash = () =>
    (decoy ??= hashPassword(randomBytes(16).toString('hex'), options.hashCost))

  const validated = async (input: NewUser) => {
    const email = normalizeEmail(input.email)
    const name = (input.name ?? '').trim()
    if (!EMAIL.test(email) || email.length > 254) {
      throw new AuthError('invalid_input', 'Enter a valid email address.')
    }
    if (name.length > 100) {
      throw new AuthError('invalid_input', 'Names are limited to 100 characters.')
    }
    if (
      input.password.length < MIN_PASSWORD_LENGTH ||
      input.password.length > MAX_PASSWORD_LENGTH
    ) {
      throw new AuthError(
        'invalid_input',
        `Passwords need ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters.`,
      )
    }
    if (!options.roleExists(input.role)) {
      throw new AuthError('unknown_role', `There is no "${input.role}" role.`)
    }
    return {
      email,
      name,
      role: input.role,
      passwordHash: await hashPassword(input.password, options.hashCost),
    }
  }

  const insertUser = async (values: Awaited<ReturnType<typeof validated>>): Promise<User> => {
    const [row] = await db.current
      .insert(users)
      .values(values)
      .onConflictDoNothing({ target: users.email })
      .returning(userColumns)
    if (!row) throw new AuthError('email_taken', 'A user with that email address already exists.')
    return row
  }

  const createSession = async (userId: string): Promise<string> => {
    const token = randomBytes(32).toString('base64url')
    const at = now()
    await db.current
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, at)))
    await db.current.insert(sessions).values({
      tokenHash: hashToken(token),
      userId,
      expiresAt: new Date(at.getTime() + SESSION_TTL_MS),
    })
    return token
  }

  /**
   * The user whose password this is, or `null`: throttled per email address (never by the
   * visitor's network address), and as slow for an email with no account, or no password yet,
   * as for a real one.
   */
  const verified = async (rawEmail: string, password: string) => {
    const email = normalizeEmail(rawEmail)
    const windowStart = new Date(now().getTime() - LOGIN_FAILURE_WINDOW_MS)
    const [{ failures } = { failures: 0 }] = await db.current
      .select({ failures: count() })
      .from(loginFailures)
      .where(and(eq(loginFailures.email, email), gt(loginFailures.failedAt, windowStart)))
    if (failures >= MAX_LOGIN_FAILURES) {
      throw new AuthError('throttled', 'Too many failed attempts. Try again in 15 minutes.')
    }
    const [row] = await db.current.select().from(users).where(eq(users.email, email)).limit(1)
    const valid =
      password.length <= MAX_PASSWORD_LENGTH &&
      (await verifyPassword(password, row?.passwordHash || (await decoyHash())))
    if (!row || !valid) {
      await db.current.insert(loginFailures).values({ email, failedAt: now() })
      await db.current.delete(loginFailures).where(lt(loginFailures.failedAt, windowStart))
      return null
    }
    await db.current.delete(loginFailures).where(eq(loginFailures.email, email))
    return row
  }

  /** How many match, for a page past the last: its window count has no row to ride on. */
  const countWhere = async (where: SQL | undefined) => {
    const [row] = await db.current.select({ total: count() }).from(users).where(where)
    return row?.total ?? 0
  }

  const FORBIDDEN_ROLE = 'You can’t give a role that allows more than your own.'
  const FORBIDDEN_USER = 'You can’t change a user whose role allows more than your own.'
  const FORBIDDEN_DELETE = 'You can’t delete a user whose role allows more than your own.'

  /**
   * Locks these users' rows, in id order so two changes can't wait on each other, and returns
   * them as they are now. Their roles can't move until the transaction ends.
   */
  const lockUsers = async (tx: Database, ids: readonly string[]) =>
    tx
      .select(userColumns)
      .from(users)
      .where(inArray(users.id, [...ids]))
      .orderBy(asc(users.id))
      .for('update')

  /** All or none; `by` is the person changing them, or null for the system. */
  const changeRoles = (userIds: readonly string[], role: string, by: User | null) => {
    const ids = [...new Set(userIds)]
    if (!options.roleExists(role)) {
      return Promise.reject(new AuthError('unknown_role', `There is no "${role}" role.`))
    }
    if (ids.length === 0 || !ids.every((id) => UUID.test(id))) {
      return Promise.reject(new AuthError('not_found', 'That user no longer exists.'))
    }
    return db.transaction(async (tx) => {
      // Locking every administrator serialises concurrent demotions of different admins. One
      // statement locks them, the users changed and the one changing them, in id order.
      const wanted = by && UUID.test(by.id) ? [...ids, by.id] : ids
      const locked = await tx
        .select(userColumns)
        .from(users)
        .where(or(eq(users.role, ADMINISTRATOR), inArray(users.id, wanted)))
        .orderBy(asc(users.id))
        .for('update')
      const admins = locked.filter((user) => user.role === ADMINISTRATOR)
      const targets = locked.filter((user) => ids.includes(user.id))
      if (targets.length !== ids.length) {
        throw new AuthError('not_found', 'That user no longer exists.')
      }
      if (by) {
        const actor = locked.find((user) => user.id === by.id)
        if (!actor) throw new AuthError('forbidden', FORBIDDEN_USER)
        if (targets.some((user) => user.id === actor.id)) {
          throw new AuthError('own_role', 'You can’t change your own role.')
        }
        if (!options.roleCovers(actor.role, role)) throw new AuthError('forbidden', FORBIDDEN_ROLE)
        if (!targets.every((user) => options.roleCovers(actor.role, user.role))) {
          throw new AuthError('forbidden', FORBIDDEN_USER)
        }
      }
      const demoted =
        role === ADMINISTRATOR ? 0 : targets.filter((user) => user.role === ADMINISTRATOR).length
      if (demoted > 0 && admins.length - demoted < 1) {
        throw new AuthError('last_administrator', 'The site needs at least one administrator.')
      }
      return tx.update(users).set({ role }).where(inArray(users.id, ids)).returning(userColumns)
    })
  }

  const acting = (by: User): ActingAuth => ({
    async createUser(input) {
      const values = await validated(input)
      return db.transaction(async (tx) => {
        const [actor] = await lockUsers(tx, UUID.test(by.id) ? [by.id] : [])
        if (!actor || !options.roleCovers(actor.role, values.role)) {
          throw new AuthError('forbidden', FORBIDDEN_ROLE)
        }
        return insertUser(values)
      })
    },

    setRoles: (userIds, role) => changeRoles(userIds, role, by),

    change(userId, change) {
      if (!UUID.test(userId) || !UUID.test(by.id)) {
        return Promise.reject(new AuthError('not_found', 'That user no longer exists.'))
      }
      return db.transaction(async (tx) => {
        const locked = await lockUsers(tx, [userId, by.id])
        const subject = locked.find((user) => user.id === userId)
        if (!subject) throw new AuthError('not_found', 'That user no longer exists.')
        const actor = locked.find((user) => user.id === by.id)
        if (!actor || !options.roleCovers(actor.role, subject.role)) {
          throw new AuthError('forbidden', FORBIDDEN_USER)
        }
        return change(subject)
      })
    },

    deleteUsers(userIds, { reassignTo = null } = {}) {
      const ids = [...new Set(userIds)]
      const gone = new AuthError('not_found', 'That user no longer exists.')
      if (ids.length === 0 || !ids.every((id) => UUID.test(id)) || !UUID.test(by.id)) {
        return Promise.reject(gone)
      }
      if (ids.length > MAX_DELETED_AT_ONCE) {
        return Promise.reject(
          new AuthError('invalid_input', `Delete up to ${MAX_DELETED_AT_ONCE} users at a time.`),
        )
      }
      const noHeir = new AuthError(
        'invalid_input',
        'Choose someone who is staying to attribute the content to.',
      )
      if (reassignTo !== null && (!UUID.test(reassignTo) || ids.includes(reassignTo))) {
        return Promise.reject(noHeir)
      }
      return db.transaction(async (tx) => {
        // Every administrator is locked, as for a change of roles: two people deleting the last
        // two administrators at once wait on each other, and the second is refused.
        const wanted = [...ids, by.id, ...(reassignTo ? [reassignTo] : [])]
        const locked = await tx
          .select(userColumns)
          .from(users)
          .where(or(eq(users.role, ADMINISTRATOR), inArray(users.id, wanted)))
          .orderBy(asc(users.id))
          .for('update')
        const targets = locked.filter((user) => ids.includes(user.id))
        if (targets.length !== ids.length) throw gone
        const actor = locked.find((user) => user.id === by.id)
        if (!actor) throw new AuthError('forbidden', FORBIDDEN_DELETE)
        if (targets.some((user) => user.id === actor.id)) {
          throw new AuthError('own_account', 'You can’t delete your own account.')
        }
        if (!targets.every((user) => options.roleCovers(actor.role, user.role))) {
          throw new AuthError('forbidden', FORBIDDEN_DELETE)
        }
        const heir = reassignTo ? (locked.find((user) => user.id === reassignTo) ?? null) : null
        if (reassignTo && !heir) throw noHeir
        const admins = locked.filter((user) => user.role === ADMINISTRATOR)
        const leaving = targets.filter((user) => user.role === ADMINISTRATOR).length
        if (leaving > 0 && admins.length - leaving < 1) {
          throw new AuthError('last_administrator', 'The site needs at least one administrator.')
        }
        for (const user of targets) await options.deleting?.(user, heir)
        if (heir) {
          // Entries and files only: a revision keeps no author rather than someone who didn't
          // write it. Without an heir, the tables' own rule leaves all three with none.
          const theirs = sql`author_id IN (${sql.join(
            ids.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`
          await tx.execute(sql`UPDATE cms_entries SET author_id = ${heir.id}::uuid WHERE ${theirs}`)
          await tx.execute(sql`UPDATE cms_media SET author_id = ${heir.id}::uuid WHERE ${theirs}`)
        }
        await tx.delete(users).where(inArray(users.id, ids))
        for (const user of targets) await options.deleted?.(user, heir)
        return targets
      })
    },
  })

  const service: AuthService = {
    acting,

    async createUser(input) {
      return insertUser(await validated(input))
    },

    async createFirstAdministrator(input) {
      const values = await validated({ ...input, role: ADMINISTRATOR })
      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${SETUP_LOCK})`)
        const [existing] = await tx.select({ id: users.id }).from(users).limit(1)
        if (existing) {
          throw new AuthError('already_set_up', 'This site already has an administrator.')
        }
        return insertUser(values)
      })
    },

    async hasUsers() {
      const [row] = await db.current.select({ id: users.id }).from(users).limit(1)
      return row !== undefined
    },

    async listUsers({ roles } = {}) {
      if (roles?.length === 0) return []
      return db.current
        .select(userColumns)
        .from(users)
        .where(roles ? inArray(users.role, [...roles]) : undefined)
        .orderBy(asc(users.email))
    },

    async findUsers({ role, search = '', limit = 20, offset = 0 } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_USER_PAGE) {
        throw new AuthError('invalid_input', `Show 1 to ${MAX_USER_PAGE} users at a time.`)
      }
      if (!Number.isSafeInteger(offset) || offset < 0) {
        throw new AuthError('invalid_input', 'The offset must be 0 or more.')
      }
      const words = search.trim().split(/\s+/).filter(Boolean).slice(0, MAX_SEARCH_WORDS)
      const where = and(
        role === undefined ? undefined : eq(users.role, role),
        ...words.map((word) =>
          or(ilike(users.email, likeTerm(word)), ilike(users.name, likeTerm(word))),
        ),
      )
      const rows = await db.current
        .select({ ...userColumns, total: sql<number>`count(*) over ()`.mapWith(Number) })
        .from(users)
        .where(where)
        .orderBy(asc(users.email))
        .limit(limit)
        .offset(offset)
      return {
        users: rows.map(({ total: _total, ...user }) => user),
        total: rows[0]?.total ?? (offset > 0 ? await countWhere(where) : 0),
      }
    },

    async countUsersByRole() {
      const rows = await db.current
        .select({ role: users.role, total: count() })
        .from(users)
        .groupBy(users.role)
      return Object.fromEntries(rows.map((row) => [row.role, row.total]))
    },

    async hasContent(userIds) {
      const ids = [...new Set(userIds)].filter((id) => UUID.test(id))
      if (ids.length === 0) return false
      const theirs = sql`author_id IN (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`
      const result = (await db.current.execute(sql`
        SELECT EXISTS (SELECT 1 FROM cms_entries WHERE ${theirs})
            OR EXISTS (SELECT 1 FROM cms_media WHERE ${theirs}) AS found
      `)) as { rows?: { found: boolean }[] }
      return result.rows?.[0]?.found === true
    },

    async getUsers(ids) {
      const valid = [...new Set(ids)].filter((id) => UUID.test(id))
      if (valid.length === 0) return []
      return db.current.select(userColumns).from(users).where(inArray(users.id, valid))
    },

    async setRole(userId, role) {
      const [updated] = await service.setRoles([userId], role)
      return updated!
    },

    setRoles: (userIds, role) => changeRoles(userIds, role, null),

    async identify(rawEmail, password) {
      const row = await verified(rawEmail, password)
      if (!row) throw new AuthError('invalid_credentials', 'Incorrect email or password.')
      const { id, email, name, role } = row
      return { id, email, name, role }
    },

    async signIn(email, password) {
      const user = await service.identify(email, password)
      return { user, token: await createSession(user.id) }
    },

    async checkPassword(email, password) {
      return (await verified(email, password)) !== null
    },

    async signOutEverywhere(userId, except) {
      if (!UUID.test(userId)) return
      const keep = except && TOKEN.test(except) ? hashToken(except) : null
      await db.current
        .delete(sessions)
        .where(
          and(
            eq(sessions.userId, userId),
            keep ? sql`${sessions.tokenHash} <> ${keep}` : undefined,
          ),
        )
      // A sign-in waiting for its code was begun with what has just changed.
      await db.current.delete(signIns).where(eq(signIns.userId, userId))
      // The sites they let into their account are other places they're signed in: those end
      // too, with any code still on its way to one.
      await db.current.execute(sql`
        UPDATE cms_connections SET revoked_at = now()
         WHERE user_id = ${userId}::uuid AND revoked_at IS NULL
      `)
      await db.current.execute(sql`DELETE FROM cms_connect_codes WHERE user_id = ${userId}::uuid`)
    },

    createSession,

    async userForSession(token) {
      if (!token || !TOKEN.test(token)) return null
      const [row] = await db.current
        .select(userColumns)
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, now())))
        .limit(1)
      return row ?? null
    },

    async signOut(token) {
      if (!token || !TOKEN.test(token)) return
      await db.current.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)))
    },
  }
  return service
}
