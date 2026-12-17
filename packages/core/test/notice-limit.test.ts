import { describe, expect, it } from 'vitest'
import { noticesByAddress } from '../src/notice-limit'

describe('how often a notice for the operator is said', () => {
  it('is once a window for each address, and for a few addresses at a time', () => {
    let clock = 1_000
    const notices = noticesByAddress(600_000, { now: () => clock })
    expect(notices.say('past proxy', '5.6.7.8')).toBe(true)
    expect(notices.say('past proxy', '5.6.7.8')).toBe(false)
    expect(notices.say('past proxy', '173.245.48.9')).toBe(true)
    // Another kind has places of its own.
    expect(notices.say('untold', '10.0.0.5')).toBe(true)
    // Many addresses: five in the window, then none until it ends.
    const more = ['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4'].map((address) =>
      notices.say('past proxy', address),
    )
    expect(more).toEqual([true, true, true, false])
    clock += 600_000
    expect(notices.say('past proxy', '4.4.4.4')).toBe(true)
    expect(notices.say('past proxy', '5.6.7.8')).toBe(true)
  })

  it('says a kind with no address once a window, and counts one said at start', () => {
    let clock = 1_000
    const notices = noticesByAddress(60_000, { now: () => clock })
    notices.mark('unnamed')
    expect(notices.say('unnamed')).toBe(false)
    clock += 60_000
    expect(notices.say('unnamed')).toBe(true)
    expect(notices.say('unnamed')).toBe(false)
  })

  it('still says each new window’s first address after many callers', () => {
    let clock = 0
    const notices = noticesByAddress(1_000, { now: () => clock })
    for (let n = 0; n < 10_000; n++) {
      clock += 1_000
      notices.say('past proxy', `2a01:4f8::${n.toString(16)}`)
    }
    // Each window said its first address, and the next one does too.
    clock += 1_000
    expect(notices.say('past proxy', '2a01:4f8::ffff')).toBe(true)
  })
})

describe('a counted notice', () => {
  it('says the first of a kind at once, then once a window how many there were', async () => {
    const { countedNotices, countedWords } = await import('../src/notice-limit')
    let clock = Date.UTC(2026, 11, 17, 10, 20)
    const notices = countedNotices(600_000, { now: () => clock })
    const first = notices.see('past proxy')
    expect(first).toEqual({ requests: 1, since: null })
    expect(countedWords(first!, 'A request', 'requests')).toBe('A request')
    // However many, and from however many addresses: counted, never named.
    for (let n = 0; n < 411; n++) expect(notices.see('past proxy')).toBeNull()
    // Another kind has a counter of its own.
    expect(notices.see('untold')).toEqual({ requests: 1, since: null })
    clock += 600_000
    const later = notices.see('past proxy')
    expect(later).toEqual({ requests: 412, since: Date.UTC(2026, 11, 17, 10, 20) })
    expect(countedWords(later!, 'A request', 'requests')).toBe(
      '412 requests since 2026-12-17 10:20 UTC',
    )
    // And it begins counting again.
    expect(notices.see('past proxy')).toBeNull()
    clock += 600_000
    expect(notices.see('past proxy')).toMatchObject({ requests: 2 })
    // Said when the next one comes, however long after: the line gives the day it counts
    // from, never "the ten minutes" (round nine's n3, finding 8b).
    expect(notices.see('past proxy')).toBeNull()
    clock += 3 * 24 * 3_600_000
    expect(countedWords(notices.see('past proxy')!, 'A request', 'requests')).toBe(
      '2 requests since 2026-12-17 10:40 UTC',
    )
    // One alone since the last line is said as a first.
    clock += 600_000
    expect(notices.see('past proxy')).toEqual({ requests: 1, since: null })
  })

  it('says a burst that stops when its window ends, not only with the next request', async () => {
    // 500 requests in 499 seconds were said three days later, with the next one (round nine's
    // n3, 8b; round ten's o2, finding 5).
    const { countedNotices } = await import('../src/notice-limit')
    let clock = Date.UTC(2026, 11, 17, 10, 0)
    const timers: { run: () => void; at: number }[] = []
    const flushed: [string, unknown][] = []
    const notices = countedNotices(600_000, {
      now: () => clock,
      flush: (kind, said) => void flushed.push([kind, said]),
      schedule: (run, ms) => void timers.push({ run, at: clock + ms }),
    })
    expect(notices.see('past proxy')).toEqual({ requests: 1, since: null })
    // The first is said at once: nothing is waiting, so nothing is scheduled.
    expect(timers).toEqual([])
    for (let n = 0; n < 499; n++) {
      clock += 1_000
      expect(notices.see('past proxy')).toBeNull()
    }
    // One timer for the window, however many requests it holds.
    expect(timers).toHaveLength(1)
    expect(timers[0]!.at).toBe(Date.UTC(2026, 11, 17, 10, 10))
    clock = timers[0]!.at
    timers[0]!.run()
    expect(flushed).toEqual([
      ['past proxy', { requests: 499, since: Date.UTC(2026, 11, 17, 10, 0) }],
    ])
    // Said: the next request begins a new window, counted from the flush.
    clock += 3 * 24 * 3_600_000
    expect(notices.see('past proxy')).toEqual({ requests: 1, since: null })
    // A window with nothing waiting at its end says nothing.
    timers.length = 0
    flushed.length = 0
    clock += 1_000
    expect(notices.see('past proxy')).toBeNull()
    expect(timers).toHaveLength(1)
    clock += 600_000
    // The next request said it first; the timer then finds nothing to say.
    expect(notices.see('past proxy')).toMatchObject({ requests: 2 })
    timers[0]!.run()
    expect(flushed).toEqual([])
  })
})
