import { isIP, isIPv4, isIPv6 } from 'node:net'

/*
 * Which addresses are the open internet's: the one answer to that question, for the guarded
 * fetch (where a request may go), for an API key's list (which callers it may name and be
 * asked about) and for `cms serve` (who is a visitor from the internet). IPv6 is judged by
 * what is known to be public (global unicast, 2000::/3) rather than by a list of what isn't,
 * so a range nobody listed counts as not public; IPv4 by IANA's ranges that are not globally
 * reachable, documentation ranges included: no visitor has one.
 */

type Bytes = readonly number[]

function ipv4Bytes(text: string): Bytes | null {
  if (!isIPv4(text)) return null
  const bytes = text.split('.').map(Number)
  return bytes.length === 4 && bytes.every((byte) => byte >= 0 && byte <= 255) ? bytes : null
}

/** The sixteen bytes of an IPv6 address in any of its spellings, a dotted tail included. */
function ipv6Bytes(text: string): Bytes | null {
  if (!isIPv6(text) || text.includes('%')) return null
  let address = text
  const dotted = /(^|:)(\d+\.\d+\.\d+\.\d+)$/.exec(address)
  if (dotted) {
    const tail = ipv4Bytes(dotted[2]!)
    if (!tail) return null
    const group = (high: number, low: number) => ((high << 8) | low).toString(16)
    address = `${address.slice(0, -dotted[2]!.length)}${group(tail[0]!, tail[1]!)}:${group(tail[2]!, tail[3]!)}`
  }
  const [head = '', tail] = address.split('::')
  const groups = (part: string) => (part === '' ? [] : part.split(':'))
  const before = groups(head)
  const after = tail === undefined ? [] : groups(tail)
  const missing = 8 - before.length - after.length
  if (tail === undefined ? missing !== 0 : missing < 0) return null
  const all = [...before, ...Array<string>(tail === undefined ? 0 : missing).fill('0'), ...after]
  const bytes: number[] = []
  for (const group of all) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null
    const value = Number.parseInt(group, 16)
    bytes.push(value >> 8, value & 0xff)
  }
  return bytes.length === 16 ? bytes : null
}

/** Whether `bytes` starts with the first `bits` bits of `prefix`. */
function within(bytes: Bytes, prefix: Bytes, bits: number): boolean {
  for (let bit = 0; bit < bits; bit += 8) {
    const width = Math.min(8, bits - bit)
    const mask = (0xff << (8 - width)) & 0xff
    const index = bit / 8
    if (((bytes[index] ?? 0) & mask) !== ((prefix[index] ?? 0) & mask)) return false
  }
  return true
}

/**
 * IPv4 ranges that aren't the open internet: this machine and "this network", private networks,
 * carrier-grade NAT, link-local (a cloud's metadata service lives there), protocol assignments,
 * documentation, the old 6to4 relay, benchmarking, multicast, and the reserved top of the space.
 */
const NOT_PUBLIC_V4: readonly (readonly [Bytes, number])[] = [
  [[0, 0, 0, 0], 8],
  [[10, 0, 0, 0], 8],
  [[100, 64, 0, 0], 10],
  [[127, 0, 0, 0], 8],
  [[169, 254, 0, 0], 16],
  [[172, 16, 0, 0], 12],
  [[192, 0, 0, 0], 24],
  [[192, 0, 2, 0], 24],
  [[192, 88, 99, 0], 24],
  [[192, 168, 0, 0], 16],
  [[198, 18, 0, 0], 15],
  [[198, 51, 100, 0], 24],
  [[203, 0, 113, 0], 24],
  [[224, 0, 0, 0], 4],
  [[240, 0, 0, 0], 4],
]

const V4_MAPPED: Bytes = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff]
/** The only IPv6 space that is the open internet: global unicast, 2000::/3. */
const GLOBAL_V6: Bytes = [0x20]
/**
 * Inside it, what still isn't: protocol assignments (Teredo among them, which carries an IPv4
 * address), 6to4 (which carries one too), and the two documentation ranges.
 */
const NOT_PUBLIC_V6: readonly (readonly [Bytes, number])[] = [
  [[0x20, 0x01, 0x00, 0x00], 23],
  [[0x20, 0x01, 0x0d, 0xb8], 32],
  [[0x20, 0x02], 16],
  [[0x3f, 0xff, 0x00, 0x00], 20],
]

/**
 * Whether an IP address is on the open internet. IPv6 is judged by what is known to be public
 * (global unicast) rather than by a list of what isn't, so a range nobody listed is refused; an
 * IPv4 address carried in an IPv6 one is judged as that IPv4 address or refused. Anything that
 * isn't an IP address is not public.
 */
export function isPublicAddress(address: string): boolean {
  const v4 = ipv4Bytes(address)
  if (v4) return !NOT_PUBLIC_V4.some(([prefix, bits]) => within(v4, prefix, bits))
  const v6 = ipv6Bytes(address)
  if (!v6) return false
  if (within(v6, V4_MAPPED, 96)) return isPublicAddress(v6.slice(12).join('.'))
  if (!within(v6, GLOBAL_V6, 3)) return false
  return !NOT_PUBLIC_V6.some(([prefix, bits]) => within(v6, prefix, bits))
}

/** An address, or the start of a range, as its bytes and family; `null` for no address. */
function bytesOf(address: string): { bytes: Bytes; v4: boolean } | null {
  const v4 = ipv4Bytes(address)
  if (v4) return { bytes: v4, v4: true }
  const v6 = ipv6Bytes(address)
  return v6 ? { bytes: v6, v4: false } : null
}

/** Whether two ranges share an address: they agree on the shorter of their two prefixes. */
const overlaps = (start: Bytes, bits: number, prefix: Bytes, prefixBits: number) =>
  within(start, prefix, Math.min(bits, prefixBits))
/** Whether the range `start`/`bits` lies wholly inside `prefix`/`prefixBits`. */
const inside = (start: Bytes, bits: number, prefix: Bytes, prefixBits: number) =>
  bits >= prefixBits && within(start, prefix, prefixBits)

/**
 * Whether every address of a range (`1.2.3.0`, 24) is public, as `isPublicAddress` judges
 * one. A list of allowed callers may hold only such ranges: one that takes in an address of
 * this machine, a private network or anything else that isn't the internet's would let in
 * whoever comes from there. A range of IPv6 that holds IPv4 addresses written inside it is
 * judged as those IPv4 addresses.
 */
export function rangeIsAllPublic(address: string, prefix: number): boolean {
  const parsed = bytesOf(address)
  if (!parsed) return false
  const { bytes, v4 } = parsed
  if (v4) return !NOT_PUBLIC_V4.some(([block, bits]) => overlaps(bytes, prefix, block, bits))
  if (inside(bytes, prefix, V4_MAPPED, 96)) {
    return rangeIsAllPublic(bytes.slice(12).join('.'), prefix - 96)
  }
  if (!inside(bytes, prefix, GLOBAL_V6, 3)) return false
  return !NOT_PUBLIC_V6.some(([block, bits]) => overlaps(bytes, prefix, block, bits))
}

/**
 * Whether no address of a range is public: every caller it could match is one no list is
 * asked about. A key made before 1.26.0 whose entries are all such ranges matches nobody now.
 */
export function rangeHasNoPublic(address: string, prefix: number): boolean {
  const parsed = bytesOf(address)
  if (!parsed) return true
  const { bytes, v4 } = parsed
  if (v4) return covered(bytes, prefix, NOT_PUBLIC_V4, 32)
  if (inside(bytes, prefix, V4_MAPPED, 96)) {
    return rangeHasNoPublic(bytes.slice(12).join('.'), prefix - 96)
  }
  // A wider range around the IPv4 addresses written in IPv6 takes the public ones in too.
  if (overlaps(bytes, prefix, V4_MAPPED, 96)) return false
  return covered(bytes, prefix, NOT_PUBLIC_V6_ANYWHERE, 128)
}

/** Every IPv6 range that isn't public: the special ones, and all outside 2000::/3. */
const NOT_PUBLIC_V6_ANYWHERE: readonly (readonly [Bytes, number])[] = [
  ...NOT_PUBLIC_V6,
  [[0x00], 3],
  [[0x40], 2],
  [[0x80], 1],
]

/** `start` with the bit at `index` set to `value`, as long as `width` bits. */
function withBit(start: Bytes, index: number, value: 0 | 1, width: number): Bytes {
  const bytes = Array.from({ length: width / 8 }, (_, i) => start[i] ?? 0)
  const mask = 0x80 >> (index % 8)
  bytes[index >> 3] = value ? bytes[index >> 3]! | mask : bytes[index >> 3]! & ~mask
  return bytes
}

/**
 * Whether the blocks together hold the whole range `start`/`bits`: one holds it, or each of
 * its halves is held (`224.0.0.0/3` is multicast and the reserved block beside it, two
 * blocks). Halves are looked at only where a block holds part of them, so it stays small.
 */
function covered(
  start: Bytes,
  bits: number,
  blocks: readonly (readonly [Bytes, number])[],
  width: number,
): boolean {
  if (blocks.some(([block, blockBits]) => inside(start, bits, block, blockBits))) return true
  if (bits >= width) return false
  if (!blocks.some(([block, blockBits]) => overlaps(start, bits, block, blockBits))) return false
  return (
    covered(withBit(start, bits, 0, width), bits + 1, blocks, width) &&
    covered(withBit(start, bits, 1, width), bits + 1, blocks, width)
  )
}

/*
 * Where an operator's own proxy can connect from: this machine, the private ranges (RFC 1918,
 * unique local IPv6), a carrier's shared range (100.64.0.0/10, which some container and
 * cloud networks use), and link-local; IPv4 among them also as IPv6 writes it (`::ffff:`).
 * Not everything that isn't public: 6to4, Teredo and NAT64 carry visitors of the internet,
 * and documentation and benchmarking ranges carry nobody's proxy.
 */
const PRIVATE_V4: readonly [Bytes, number][] = [
  [[127], 8],
  [[10], 8],
  [[172, 16], 12],
  [[192, 168], 16],
  [[100, 64], 10],
  [[169, 254], 16],
]
const PRIVATE_V6: readonly [Bytes, number][] = [
  [[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], 128],
  [[0xfc], 7],
  [[0xfe, 0x80], 10],
]

/** Whether an address is one an operator's own proxy can connect from: see above. */
export function isPrivateNetwork(address: string): boolean {
  const v4 = ipv4Bytes(address)
  if (v4) return PRIVATE_V4.some(([block, bits]) => within(v4, block, bits))
  const v6 = ipv6Bytes(address)
  if (!v6) return false
  if (within(v6, V4_MAPPED, 96)) return isPrivateNetwork(v6.slice(12).join('.'))
  return PRIVATE_V6.some(([block, bits]) => within(v6, block, bits))
}

/** An address or a range (`1.2.3.0/24`), as a key's list or `CMS_TRUST_PROXY` holds it, or `null`. */
export function parseRange(
  text: string,
): { address: string; prefix: number; family: 'ipv4' | 'ipv6' } | null {
  const [address = '', bits, ...rest] = text.split('/')
  const version = isIP(address)
  if (version === 0 || rest.length > 0) return null
  const most = version === 4 ? 32 : 128
  if (bits !== undefined && !/^\d{1,3}$/.test(bits)) return null
  const prefix = bits === undefined ? most : Number(bits)
  if (prefix > most) return null
  return { address, prefix, family: version === 4 ? 'ipv4' : 'ipv6' }
}

/**
 * A range as the matcher takes it: IPv4, or IPv6, with a range written as IPv4 inside IPv6
 * (`::ffff:10.0.0.0/104`, `0:0:0:0:0:ffff:a00:0/104`, any spelling) taken as the IPv4 range it
 * is. `null` for what isn't a range, or names an interface (`fe80::1%eth0`), which no
 * connection's noted address carries.
 */
export function rangeEntry(entry: string): { v4: boolean; bytes: Bytes; prefix: number } | null {
  const parsed = parseRange(entry)
  const bytes = parsed && bytesOf(parsed.address)
  if (!parsed || !bytes) return null
  if (bytes.v4) return { v4: true, bytes: bytes.bytes, prefix: parsed.prefix }
  if (parsed.prefix >= 96 && within(bytes.bytes, V4_MAPPED, 96)) {
    return { v4: true, bytes: bytes.bytes.slice(12), prefix: parsed.prefix - 96 }
  }
  return { v4: false, bytes: bytes.bytes, prefix: parsed.prefix }
}

type Tunnel = '6to4' | 'teredo' | 'nat64'

/**
 * The IPv6 blocks that carry IPv4 addresses inside them, with where the IPv4 address starts:
 * 6to4 (2002::/16, bits 16 on), Teredo (2001::/32, its client in the last 32 bits, each bit
 * inverted) and NAT64 (64:ff9b::/96 and the local 64:ff9b:1::/48, the last 32 bits). None is a
 * public address, and each carries the internet's callers.
 */
const TUNNELS: readonly [block: Bytes, bits: number, carriedFrom: number, name: Tunnel][] = [
  [[0x20, 0x02], 16, 16, '6to4'],
  [[0x20, 0x01, 0, 0], 32, 96, 'teredo'],
  [[0, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0], 96, 96, 'nat64'],
  [[0, 0x64, 0xff, 0x9b, 0, 1], 48, 96, 'nat64'],
]

/**
 * The IPv4 caller an IPv6 address of a tunnel carries (`64:ff9b::2d4d:5066` is 45.77.80.102
 * by NAT64), so that callers are told apart by it: behind one NAT64 front, every IPv4 visitor
 * shares one IPv6 network. `null` for any other address.
 */
export function tunnelledIPv4(address: string): { address: string; tunnel: Tunnel } | null {
  const bytes = ipv6Bytes(address)
  if (!bytes) return null
  for (const [block, bits, carriedFrom, tunnel] of TUNNELS) {
    if (!within(bytes, block, bits)) continue
    const carried = bytes.slice(carriedFrom / 8, carriedFrom / 8 + 4)
    const v4 = tunnel === 'teredo' ? carried.map((byte) => byte ^ 0xff) : carried
    return { address: v4.join('.'), tunnel }
  }
  return null
}

/**
 * Whether a range takes in much of the internet, as the matcher reads it: one wider than an
 * IPv4 /8 or an IPv6 /16, or a tunnel's range that carries more of the IPv4 internet than a
 * /8 (`2002::/16` is all of it). Only a range wholly within a private network is read
 * whatever its width (`fc00::/7`, `10.0.0.0/8`); "holds no public address" is not enough, since
 * the tunnels hold none and carry everyone (round nine's n2).
 */
export function rangeTooWide(entry: string): boolean {
  const range = rangeEntry(entry)
  if (!range) return false
  if (!range.v4) {
    for (const [block, bits, carriedFrom] of TUNNELS) {
      const overlaps =
        range.prefix <= bits
          ? within(block, range.bytes, range.prefix)
          : within(range.bytes, block, bits)
      if (overlaps) return range.prefix - carriedFrom < 8
    }
  }
  const privateBlocks = range.v4 ? PRIVATE_V4 : PRIVATE_V6
  if (
    privateBlocks.some(([block, bits]) => range.prefix >= bits && within(range.bytes, block, bits))
  ) {
    return false
  }
  return range.v4 ? range.prefix < 8 : range.prefix < 16
}

/**
 * A list of addresses and ranges (each as `rangeEntry()` takes it) as one test of an address,
 * family by family: an IPv4 caller is matched by IPv4 ranges, in whichever spelling they were
 * written; an IPv6 caller by IPv6 ranges only. (Node's own BlockList matches every IPv4
 * address against an IPv6 range as wide as `::/96`: a CDN's `::/96`, or a typing slip, would
 * have made every IPv4 caller the proxy.)
 */
export function rangeList(entries: readonly string[]): (address: string) => boolean {
  const v4: [Bytes, number][] = []
  const v6: [Bytes, number][] = []
  for (const entry of entries) {
    const range = rangeEntry(entry)
    if (range) (range.v4 ? v4 : v6).push([range.bytes, range.prefix])
  }
  return (address) => {
    const parsed = bytesOf(address)
    if (!parsed) return false
    if (parsed.v4) return v4.some(([block, bits]) => within(parsed.bytes, block, bits))
    if (within(parsed.bytes, V4_MAPPED, 96)) {
      const inner = parsed.bytes.slice(12)
      return v4.some(([block, bits]) => within(inner, block, bits))
    }
    return v6.some(([block, bits]) => within(parsed.bytes, block, bits))
  }
}
