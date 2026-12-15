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

describe('a tally of the addresses one kind of request came from', () => {
  it('says the first at once, then each window the busiest, however many came first', async () => {
    const { addressTally } = await import('../src/notice-limit')
    let clock = 1_000
    const tally = addressTally(600_000, { now: () => clock })
    expect(tally.see('past proxy', '5.6.7.8')).toEqual({ first: '5.6.7.8' })
    // Strangers with many addresses, then the operator's own proxy sending most requests.
    for (let n = 0; n < 50; n++) expect(tally.see('past proxy', `5.6.8.${n}`)).toBeNull()
    for (let n = 0; n < 400; n++) tally.see('past proxy', '173.245.48.9')
    clock += 600_000
    const said = tally.see('past proxy', '5.6.7.8')
    expect(said).toMatchObject({ summary: { since: 1_000, requests: 451 } })
    if (!said || !('summary' in said)) throw new Error('no summary')
    expect(said.summary.most[0]).toEqual(['173.245.48.9', 400])
    expect(said.summary.most).toHaveLength(5)
    // Another kind keeps its own.
    expect(tally.see('past proxy refused', '1.2.3.4')).toEqual({ first: '1.2.3.4' })
  })

  it('keeps a bounded count, making room from those seen once', async () => {
    const { addressTally } = await import('../src/notice-limit')
    let clock = 0
    const tally = addressTally(1_000, { now: () => clock, kept: 8 })
    tally.see('k', 'busy')
    for (let n = 0; n < 5; n++) tally.see('k', 'busy')
    // Thousands of addresses each seen once: the busy one keeps its count.
    for (let n = 0; n < 5_000; n++) tally.see('k', `a${n}`)
    clock += 1_000
    const said = tally.see('k', 'next')
    if (!said || !('summary' in said)) throw new Error('no summary')
    expect(said.summary.most[0]).toEqual(['busy', 6])
    expect(said.summary.most.length).toBeLessThanOrEqual(5)
    expect(said.summary.requests).toBe(5_006)
  })
})
