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
    // Across two blocks: multicast and the reserved block beside it, taken whole.
    ['224.0.0.0', 3],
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

describe('where an operator’s own proxy can connect from', () => {
  it('is this machine, the private ranges, a carrier’s shared range and link-local', async () => {
    const { isPrivateNetwork } = await import('../src/public-address')
    for (const address of [
      '127.0.0.1',
      '127.8.9.1',
      '::1',
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.9',
      '100.64.0.1',
      '100.127.255.1',
      '169.254.1.1',
      'fd00::5',
      'fc00::1',
      'fe80::1',
      '::ffff:10.0.0.5',
      '::ffff:127.0.0.1',
    ]) {
      expect(isPrivateNetwork(address), address).toBe(true)
    }
  })

  it('is not 6to4, Teredo or NAT64, which carry visitors of the internet, nor anyone else', async () => {
    // Taken for the proxy's, a caller from one of these wrote who they were (round seven's l2,
    // finding 3).
    const { isPrivateNetwork } = await import('../src/public-address')
    for (const address of [
      '2002:c000:201::1',
      '2001:0:4136:e378:8000:63bf:3fff:fdd2',
      '64:ff9b::808:808',
      '64:ff9b:1::1',
      '192.0.2.1',
      '198.18.0.1',
      '100.128.0.1',
      '172.32.0.1',
      '1.2.3.4',
      '2a01:4f8::1',
      '::ffff:8.8.8.8',
      '::',
      '0.0.0.0',
      'fe80::1%en0',
      'not an address',
    ]) {
      expect(isPrivateNetwork(address), address).toBe(false)
    }
  })
})

describe('a list of a proxy’s ranges', () => {
  it('matches an address by its own family: no IPv6 range takes in an IPv4 caller', async () => {
    // Node's BlockList matched every IPv4 address against `::/0` to `::/96` (round seven's l3,
    // finding 5): a CDN's IPv6 range made every IPv4 caller the proxy.
    const { rangeList } = await import('../src/public-address')
    const v6only = rangeList(['::/96', '::/64', '2400:cb00::/32'])
    for (const caller of ['1.2.3.4', '10.0.0.5', '::ffff:1.2.3.4'])
      expect(v6only(caller), caller).toBe(false)
    expect(v6only('2400:cb00::9')).toBe(true)
    expect(v6only('2400:cb01::9')).toBe(false)
    // IPv4 ranges, written either way, take in IPv4 callers written either way.
    const v4 = rangeList(['173.245.48.0/20', '::ffff:103.21.244.0/118'])
    for (const caller of [
      '173.245.48.9',
      '::ffff:173.245.48.9',
      '103.21.244.7',
      '::ffff:103.21.247.255',
    ]) {
      expect(v4(caller), caller).toBe(true)
    }
    for (const caller of ['173.245.64.1', '103.21.248.1', '2400:cb00::9', 'nonsense']) {
      expect(v4(caller), caller).toBe(false)
    }
  })
})

describe('the answers a proxy trust keeps', () => {
  it('are the same answers past their bound, and an unnoted connection is never trusted', async () => {
    const { proxyTrust } = await import('../src/proxy-trust')
    for (const trusts of [proxyTrust(), proxyTrust(['173.245.48.0/20'])]) {
      expect(trusts(null)).toBe(false)
      expect(trusts('127.0.0.1')).toBe(true)
      expect(trusts('5.6.7.8')).toBe(false)
      for (let n = 0; n < 2000; n++) trusts(`2a01:4f8::${n.toString(16)}`)
      expect(trusts('127.0.0.1')).toBe(true)
      expect(trusts('5.6.7.8')).toBe(false)
      expect(trusts(null)).toBe(false)
    }
    // `1` is this machine only: a private network is listed, never taken whole (round eight's
    // m2, finding 1: an engine's gateway hands every caller of a published port to the site).
    expect(proxyTrust()('10.0.0.5')).toBe(false)
    expect(proxyTrust()('172.17.0.1')).toBe(false)
    expect(proxyTrust()('::ffff:127.0.0.1')).toBe(true)
    expect(proxyTrust(['10.0.0.0/8'])('10.0.0.5')).toBe(true)
    expect(proxyTrust(['173.245.48.0/20'])('10.0.0.5')).toBe(false)
    expect(proxyTrust(['173.245.48.0/20'])('173.245.48.9')).toBe(true)
  })
})

describe('how wide a proxy’s range may be', () => {
  it('is judged on what the matcher builds, in any spelling, and only where it holds a public address', async () => {
    const { rangeTooWide, rangeEntry } = await import('../src/public-address')
    const { readTrustSetting } = await import('../src/proxy-trust')
    // Every IPv4 caller, written as IPv6 in any spelling, is too wide (round eight's m2,
    // finding 2: the old check read the text `::ffff:`).
    for (const wide of [
      '::ffff:0:0/96',
      '0:0:0:0:0:ffff:0:0/96',
      '::0:ffff:0:0/96',
      '0:0:0:0:0:FFFF:0:0/96',
      '::ffff:0.0.0.0/97',
      '::ffff:0:0/103',
      '0.0.0.0/0',
      '0.0.0.0/7',
      '::/0',
      '2000::/3',
      '2400::/15',
    ]) {
      expect(rangeTooWide(wide), wide).toBe(true)
      expect(readTrustSetting(wide).trusted, wide).toBe(false)
    }
    // 6to4, Teredo and NAT64 carry the IPv4 internet's callers inside them: judged by the IPv4
    // width they carry, not as "no public address" (round nine's n2).
    for (const tunnel of [
      '2002::/16',
      '2002::/20',
      '2001::/32',
      '2001:0:4136:e378::/64',
      '64:ff9b::/96',
      '64:ff9b::/100',
      '64:ff9b:1::/48',
      '2000::/3',
    ]) {
      expect(rangeTooWide(tunnel), tunnel).toBe(true)
      expect(readTrustSetting(tunnel).trusted, tunnel).toBe(false)
    }
    // A narrow one is a proxy's own (an IPv4 proxy reaching an IPv6-only site through NAT64).
    for (const narrow of ['64:ff9b::c000:200/120', '2002:c000:200::/40', '64:ff9b::a00:0/104']) {
      expect(rangeTooWide(narrow), narrow).toBe(false)
    }
    // Ranges kept for other uses are judged by width like the internet's: only a private
    // network is exempt.
    expect(rangeTooWide('240.0.0.0/4')).toBe(true)
    expect(rangeTooWide('198.18.0.0/15')).toBe(false)
    // A wholly private range is never much of the internet (round eight's m3, finding 6).
    for (const own of [
      'fc00::/7',
      'fd00::/8',
      'fe80::/10',
      '10.0.0.0/8',
      '::ffff:10.0.0.0/104',
      '172.16.0.0/12',
    ]) {
      expect(rangeTooWide(own), own).toBe(false)
      expect(readTrustSetting(own).ranges, own).toEqual([own])
    }
    // A CDN's ranges, and a /8 or a /16 of the internet's, are read.
    for (const cdn of ['173.245.48.0/20', '1.0.0.0/8', '2400:cb00::/32', '2400::/16']) {
      expect(rangeTooWide(cdn), cdn).toBe(false)
    }
    // The matcher takes a mapped range in any spelling as the IPv4 range it is.
    expect(rangeEntry('0:0:0:0:0:ffff:ad00:0/108')).toEqual({
      v4: true,
      bytes: [173, 0, 0, 0],
      prefix: 12,
    })
    // An entry naming an interface matches no noted connection: not read, and said.
    expect(rangeEntry('fe80::1%eth0')).toBeNull()
    expect(readTrustSetting('173.245.48.0/20 fe80::1%eth0')).toMatchObject({
      trusted: true,
      ranges: ['173.245.48.0/20'],
      unread: ['fe80::1%eth0'],
    })
  })
})
