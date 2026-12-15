import { BlockList, isIP } from 'node:net'

/*
 * The addresses no visitor from the internet has: this machine, a private network, what a
 * carrier or an overlay network hands out. Where a proxy of the site's own connects from, and
 * what a header must never be believed about.
 */

const NEAR_RANGES: readonly (readonly [string, number, 'ipv4' | 'ipv6'])[] = [
  ['127.0.0.0', 8, 'ipv4'],
  ['10.0.0.0', 8, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'],
  ['169.254.0.0', 16, 'ipv4'],
  ['100.64.0.0', 10, 'ipv4'],
  ['::1', 128, 'ipv6'],
  ['fc00::', 7, 'ipv6'],
  ['fe80::', 10, 'ipv6'],
]
const NEAR = new BlockList()
for (const [address, prefix, family] of NEAR_RANGES) NEAR.addSubnet(address, prefix, family)

/**
 * Whether an address is this machine's or a private network's. An IPv4 address written
 * inside IPv6 (`::ffff:10.0.0.1`, `::ffff:a00:1`) is the IPv4 address it stands for: Node's
 * own lists read it so.
 */
export function isNear(address: string): boolean {
  const version = isIP(address)
  return version !== 0 && NEAR.check(address, version === 4 ? 'ipv4' : 'ipv6')
}

/**
 * Whether a range of addresses (`10.0.0.0/8`, or one address) holds any that is near: it
 * starts inside a near range, or a near range starts inside it. A range of IPv6 can take in
 * IPv4's addresses too, written inside it (`::ffff:0:0/96` is every one of them, and a list
 * asked about an IPv4 caller lets them in by it).
 */
export function rangeIsNear(address: string, prefix: number): boolean {
  const version = isIP(address)
  if (version === 0) return false
  if (isNear(address)) return true
  const family = version === 4 ? 'ipv4' : 'ipv6'
  const range = new BlockList()
  range.addSubnet(address, prefix, family)
  return NEAR_RANGES.some(([start, , its]) =>
    its === family
      ? range.check(start, family)
      : family === 'ipv6' && range.check(`::ffff:${start}`, 'ipv6'),
  )
}
