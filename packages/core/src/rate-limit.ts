import { createHash } from 'node:crypto'
import type { CountVisitor, RateLimit } from '@otwdesign/sdk'
import { sql } from 'drizzle-orm'
import type { Database } from '@otwdesign/sdk'

/** Whether one more is allowed, and when to come back if it isn't. */
export interface RateLimitAnswer {
  allowed: boolean
  /** How long until the count starts again, in seconds: at least 1. */
  retryAfterSeconds: number
}

/** Counts what a visitor does, and says when it's more than they may. */
export interface RateLimiter {
  /**
   * Counts one more of `what` by `who`, and says whether that is within the limit. Every call
   * counts, the ones turned away too.
   */
  take(what: string, who: string, limit: RateLimit): Promise<RateLimitAnswer>
  /** Takes one off the count of `what` by `who` in this window: never below nothing. */
  giveBack(what: string, who: string, limit: RateLimit): Promise<void>
  /** Deletes the counts whose time is over. For the daily clean-up. */
  sweep(): Promise<void>
}

const MAX_REMEMBERED = 10_000

/** A limit as a route may declare one, or an error naming what's wrong with it. */
export function checkedRateLimit(limit: unknown, what: string): RateLimit {
  const { limit: most, windowSeconds, counted } = (limit ?? {}) as Partial<RateLimit>
  if (
    typeof limit !== 'object' ||
    limit === null ||
    !Number.isSafeInteger(most) ||
    most! < 1 ||
    most! > 1_000_000 ||
    !Number.isSafeInteger(windowSeconds) ||
    windowSeconds! < 1 ||
    windowSeconds! > 86_400
  ) {
    throw new TypeError(
      `${what} needs a rate limit like { limit: 20, windowSeconds: 60 }: whole numbers, a window of a day at most`,
    )
  }
  if (
    counted !== undefined &&
    (typeof counted !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(counted))
  ) {
    throw new TypeError(
      `${what} names what its rate limit counts with something that isn’t a name. Use one like "coupon-guess": lower case, digits, "-", "_" and ".", 64 characters at most`,
    )
  }
  return {
    limit: most!,
    windowSeconds: windowSeconds!,
    ...(counted === undefined ? {} : { counted }),
  }
}

/**
 * What a limit counts under: the plugin's own name for it where it gave one (shared by every
 * door that names it), or else the one route or action.
 */
export function countedUnder(pluginId: string, limit: RateLimit, door: string): string {
  return limit.counted === undefined ? door : `${pluginId} counts ${limit.counted}`
}

/**
 * What a handler counts for itself (`counted()` in its context), by the door's own check:
 * the same count a `rateLimit` of that name keeps.
 */
export function visitorCounter(
  pluginId: string,
  take: (what: string, limit: RateLimit, how?: 'give-back') => Promise<number | null>,
): CountVisitor {
  return async (name, limit, how = 'count') => {
    const checked = checkedRateLimit({ ...limit, counted: name }, `What ${pluginId} counts`)
    if (how !== 'count' && how !== 'give-back') {
      throw new TypeError(`What ${pluginId} counts is counted, or given back with 'give-back'`)
    }
    const wait = await take(
      countedUnder(pluginId, checked, ''),
      checked,
      how === 'give-back' ? how : undefined,
    )
    return { allowed: wait === null, retryAfterSeconds: wait ?? 1 }
  }
}

/**
 * A limiter that counts in the database, so the count is the same on every server and outlasts
 * a restart. One statement a call, which adds one and reads the count in the same step: however
 * many requests arrive at once, each is counted before any is answered.
 *
 * A count is kept by the hash of what it counts, so the table holds no address. Counting is by
 * fixed windows (so many in each minute, say): a visitor may spend one window's allowance at
 * its end and the next one's at its start.
 */
export function createRateLimiter(db: () => Database, now: () => number = Date.now): RateLimiter {
  // Who is over a limit, until when: turning them away again costs no query. Bounded, and only
  // ever a shortcut for an answer the database already gave.
  const over = new Map<string, number>()

  return {
    async take(what, who, limit) {
      const at = now()
      const span = limit.windowSeconds * 1000
      const start = Math.floor(at / span) * span
      const end = start + span
      const retryAfterSeconds = Math.max(1, Math.ceil((end - at) / 1000))
      // The two parts as a list, so no choice of either can pass for another pair.
      const key = createHash('sha256')
        .update(JSON.stringify([what, who]))
        .digest('hex')

      const until = over.get(key)
      if (until !== undefined) {
        if (until > at) return { allowed: false, retryAfterSeconds }
        over.delete(key)
      }
      const result = await db().execute(sql`
        INSERT INTO cms_rate_limits (key, window_start, count, expires_at)
        VALUES (${key}, ${new Date(start).toISOString()}::timestamptz, 1,
                ${new Date(end).toISOString()}::timestamptz)
        ON CONFLICT (key) DO UPDATE SET
          count = CASE WHEN cms_rate_limits.window_start = EXCLUDED.window_start
                       THEN cms_rate_limits.count + 1 ELSE 1 END,
          window_start = EXCLUDED.window_start,
          expires_at = EXCLUDED.expires_at
        RETURNING count
      `)
      const count = Number(
        (result as unknown as { rows: { count: number | string }[] }).rows[0]!.count,
      )
      if (count <= limit.limit) return { allowed: true, retryAfterSeconds }
      if (over.size >= MAX_REMEMBERED) over.delete(over.keys().next().value!)
      over.set(key, end)
      return { allowed: false, retryAfterSeconds }
    },

    async giveBack(what, who, limit) {
      const span = limit.windowSeconds * 1000
      const start = Math.floor(now() / span) * span
      const key = createHash('sha256')
        .update(JSON.stringify([what, who]))
        .digest('hex')
      // Whoever was over may be under again: the database says, not what was remembered.
      over.delete(key)
      await db().execute(sql`
        UPDATE cms_rate_limits SET count = greatest(count - 1, 0)
         WHERE key = ${key} AND window_start = ${new Date(start).toISOString()}::timestamptz
      `)
    },

    async sweep() {
      await db().execute(sql`DELETE FROM cms_rate_limits WHERE expires_at < now()`)
    },
  }
}
