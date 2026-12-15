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
  { perWindow = 5, now = Date.now }: { perWindow?: number; now?: () => number } = {},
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
