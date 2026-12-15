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

/** What a tally of one kind of request says: the first one's address, or the last window's. */
export type Tallied =
  | { first: string }
  | { summary: { since: number; requests: number; most: [address: string, requests: number][] } }

/**
 * A notice that names the addresses a kind of request comes from by how many requests each
 * sent: the first request of its kind is said at once, by its address; after that, once a
 * window, how many there were and the addresses that sent the most. A proxy of the
 * operator's carries most of a site's requests, so it is named however many other callers,
 * with whatever addresses, were there first (`noticesByAddress()` gives a window's places to
 * whoever comes first). Bounded: a window counts a few hundred addresses at most, keeping the
 * busiest.
 */
export interface AddressTally {
  see(kind: string, address: string): Tallied | null
}

export function addressTally(
  windowMs: number,
  {
    now = () => Date.now(),
    kept = 256,
    most = 5,
  }: { now?: () => number; kept?: number; most?: number } = {},
): AddressTally {
  const windows = new Map<
    string,
    { since: number; requests: number; counts: Map<string, number> }
  >()
  const start = (kind: string, address: string, at: number) =>
    windows.set(kind, { since: at, requests: 1, counts: new Map([[address, 1]]) })
  return {
    see(kind, address) {
      const at = now()
      const window = windows.get(kind)
      if (!window) {
        start(kind, address, at)
        return { first: address }
      }
      if (at - window.since >= windowMs) {
        start(kind, address, at)
        const busiest = [...window.counts].sort(([, a], [, b]) => b - a).slice(0, most)
        return { summary: { since: window.since, requests: window.requests, most: busiest } }
      }
      window.requests++
      const counted = window.counts.get(address)
      if (counted !== undefined) {
        window.counts.set(address, counted + 1)
        return null
      }
      if (window.counts.size >= kept) {
        // Full: those seen once make room; if none was, a new address goes uncounted by name.
        for (const [each, requests] of window.counts) if (requests === 1) window.counts.delete(each)
        if (window.counts.size >= kept) return null
      }
      window.counts.set(address, 1)
      return null
    },
  }
}
