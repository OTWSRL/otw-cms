import { describe, expect, it } from 'vitest'
import { parseRange, rangeHasNoPublic, rangeIsAllPublic } from '../src/public-address'

// One answer to "is this the open internet's", for the guarded fetch, a key's list and
// cms serve; and the two questions a range asks of it: may a list hold it (every address in
// it public), and does it match anybody any more (any address in it public).

describe('a range of addresses', () => {
  it.each([
    ['8.8.8.0', 24],
    ['1.2.3.9', 32],
    ['2a01:4f8::', 32],
    ['2606:4700::', 32],
    ['::ffff:8.8.8.0', 120],
  ] as const)('%s/%i is all public: a list may hold it', (address, prefix) => {
    expect(rangeIsAllPublic(address, prefix)).toBe(true)
    expect(rangeHasNoPublic(address, prefix)).toBe(false)
  })

  it.each([
    // Wholly outside the internet: matches nobody now.
    ['10.0.0.0', 8],
    ['127.0.0.1', 32],
    ['192.0.2.0', 24],
    ['203.0.113.0', 24],
    ['2001:db8::', 32],
    ['2001:2::', 48],
    ['5f00::', 16],
    ['64:ff9b::', 96],
    ['2002::', 16],
    ['fd00::', 8],
    ['::ffff:10.0.0.0', 104],
    ['4000::', 3],
  ] as const)('%s/%i holds no public address: it matches nobody', (address, prefix) => {
    expect(rangeIsAllPublic(address, prefix)).toBe(false)
    expect(rangeHasNoPublic(address, prefix)).toBe(true)
  })

  it.each([
    // Both: a list may not hold it, and an older key that does still matches its public part.
    ['0.0.0.0', 0],
    ['192.0.0.0', 8],
    ['::', 0],
    ['2000::', 3],
    ['::', 64],
    ['172.0.0.0', 8],
  ] as const)('%s/%i takes in public and other addresses', (address, prefix) => {
    expect(rangeIsAllPublic(address, prefix)).toBe(false)
    expect(rangeHasNoPublic(address, prefix)).toBe(false)
  })

  it('is read as an address and its prefix, and nothing else', () => {
    expect(parseRange('1.2.3.0/24')).toEqual({ address: '1.2.3.0', prefix: 24, family: 'ipv4' })
    expect(parseRange('2a01:4f8::1')).toEqual({
      address: '2a01:4f8::1',
      prefix: 128,
      family: 'ipv6',
    })
    for (const text of ['', '1.2.3.0/33', '1.2.3.0/24/1', 'example.com', '1.2.3.0/-1', '::/129']) {
      expect(parseRange(text), text).toBeNull()
    }
    expect(rangeIsAllPublic('nonsense', 8)).toBe(false)
    expect(rangeHasNoPublic('nonsense', 8)).toBe(true)
  })
})

describe('the answers kept for the addresses asked most', () => {
  it('are the same answers, for an address asked again after many others', async () => {
    const { isNear } = await import('../src/near')
    expect(isNear('10.0.0.5')).toBe(true)
    expect(isNear('1.2.3.7')).toBe(false)
    // More callers than are kept: the memory is emptied, and nothing it said changes.
    for (let n = 0; n < 2000; n++) isNear(`2a01:4f8::${n.toString(16)}`)
    expect(isNear('10.0.0.5')).toBe(true)
    expect(isNear('1.2.3.7')).toBe(false)
    expect(isNear('2a01:4f8::7')).toBe(false)
    expect(isNear('not an address')).toBe(false)
  })
})
