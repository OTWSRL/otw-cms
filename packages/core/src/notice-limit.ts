/**
 * How often a notice for the operator is said: each kind once in a window for each address it
 * comes from, so a second proxy isn't hidden behind the first one said, and for a few
 * addresses at most in one window, so callers with many addresses can't flood the log or grow
 * this. A kind with no address is said once in the window. What it costs: a caller with many
 * addresses can take a window's places; the next window says the rest.
 */
export interface NoticesByAddress {
  /** Whether to say `kind` for `address` now; counts it as said when it is. */
  say(kind: string, address?: string | null): boolean
  /** Counts `kind` as said now, as a notice said at start is. */
  mark(kind: string): void
}

export function noticesByAddress(
  windowMs: number,
  { perWindow = 5, now = () => Date.now() }: { perWindow?: number; now?: () => number } = {},
): NoticesByAddress {
  const said = new Map<string, number>()
  const windows = new Map<string, { since: number; count: number }>()
  return {
    say(kind, address = null) {
      const at = now()
      const key = address === null ? kind : `${kind} ${address}`
      if (at - (said.get(key) ?? -Infinity) < windowMs) return false
      const window = windows.get(kind)
      const open = window !== undefined && at - window.since < windowMs
      if (open && window.count >= perWindow) return false
      windows.set(
        kind,
        open ? { since: window.since, count: window.count + 1 } : { since: at, count: 1 },
      )
      // Kept small: what was said longer ago than the window can be said again anyway.
      if (said.size > 64)
        for (const [each, when] of said) if (at - when >= windowMs) said.delete(each)
      said.set(key, at)
      return true
    },
    mark(kind) {
      said.set(kind, now())
    },
  }
}

/** What a counted notice says now: the first of its kind, or how many there were since `since`. */
export interface Counted {
  requests: number
  /** When the counting began: `null` for the first of its kind, said at once. */
  since: number | null
}

/**
 * A notice for the operator that says what happened and how often, never from where: an
 * address a line names is one a stranger can make it name (be first, send most, send from
 * many addresses), and advice beside it would lead to trusting the stranger. The first of a
 * kind is said at once; after that, once a window, how many there were since the last line.
 * Bounded: one counter for each kind.
 */
export interface CountedNotices {
  see(kind: string): Counted | null
}

export function countedNotices(
  windowMs: number,
  {
    now = () => Date.now(),
    flush,
    schedule = (run, ms) => void setTimeout(run, ms).unref(),
  }: {
    now?: () => number
    /**
     * Says a window's count where the window ends with requests not yet said, which the next
     * request would otherwise say, however long after: a burst that stops was never said
     * (round ten's o2, finding 5). Its line can name nothing of any one request.
     */
    flush?: (kind: string, said: Counted) => void
    schedule?: (run: () => void, ms: number) => void
  } = {},
): CountedNotices {
  const kinds = new Map<string, { said: number; requests: number; waiting: boolean }>()
  const counted = (requests: number, since: number): Counted =>
    // One alone since the last line is a first again: "1 requests since" says nothing more.
    requests === 1 ? { requests, since: null } : { requests, since }
  const wait = (kind: string) => {
    const counter = kinds.get(kind)
    if (!flush || !counter || counter.waiting) return
    counter.waiting = true
    schedule(
      () => {
        const at = kinds.get(kind)
        if (!at) return
        at.waiting = false
        if (at.requests === 0) return
        // Said by a request meanwhile, and counting again: wait for this window's end.
        if (now() - at.said < windowMs) return wait(kind)
        const said = counted(at.requests, at.said)
        kinds.set(kind, { said: now(), requests: 0, waiting: false })
        flush(kind, said)
      },
      Math.max(0, counter.said + windowMs - now()),
    )
  }
  return {
    see(kind) {
      const at = now()
      const counter = kinds.get(kind)
      if (!counter) {
        kinds.set(kind, { said: at, requests: 0, waiting: false })
        return { requests: 1, since: null }
      }
      counter.requests++
      if (at - counter.said < windowMs) {
        wait(kind)
        return null
      }
      const said = counted(counter.requests, counter.said)
      kinds.set(kind, { said: at, requests: 0, waiting: counter.waiting })
      return said
    },
  }
}

/**
 * How a counted line begins: "A request", or "412 requests since 2026-12-17 10:20 UTC". With the
 * day: the next line comes with the next request, however long after (round nine's n3, 8b).
 */
export function countedWords({ requests, since }: Counted, one: string, many: string): string {
  if (since === null) return one
  return `${requests} ${many} since ${new Date(since).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}
