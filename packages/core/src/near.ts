import { BlockList, isIP } from 'node:net'

/*
 * The addresses no visitor from the internet has: this machine, a private network, what a
 * carrier or an overlay network hands out, and what is set aside and routed nowhere. Where a
 * proxy of the site's own connects from, and what nothing is ever let in by.
 *
 * From IANA's registries of special-purpose addresses. Left out on purpose: the ranges kept
 * for documentation (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 2001:db8::/32), which
 * nothing routes and every example uses.
 */

type Range = readonly [address: string, prefix: number, family: 'ipv4' | 'ipv6']

const IPV4: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // shared by a carrier's customers
  ['127.0.0.0', 8], // this machine
  ['169.254.0.0', 16], // link-local
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // protocol assignments
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking, and what some container networks are given
  ['224.0.0.0', 3], // multicast, reserved, broadcast: nobody's own address
]

const IPV6: readonly (readonly [string, number])[] = [
  ['::', 96], // unspecified, this machine (::1), and IPv4 written the retired way (::10.0.0.1)
  ['64:ff9b:1::', 48], // local-use translation
  ['100::', 64], // discard-only: where "nobody was named" is written
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local, retired
  ['ff00::', 8], // multicast
]

const hex = (a: number, b: number) => ((a << 8) | b).toString(16)

/**
 * An IPv4 range as the ranges of IPv6 that stand for it: translated (64:ff9b::/96, as an
 * IPv6-only host sees IPv4 callers) and tunnelled (2002::/16, 6to4). Written inside IPv6 the
 * plain way (`::ffff:10.0.0.1`), Node's own lists read an address as the IPv4 one it is.
 */
function wrapped([address, prefix]: readonly [string, number]): Range[] {
  const [a = 0, b = 0, c = 0, d = 0] = address.split('.').map(Number)
  return [
    [`64:ff9b::${address}`, 96 + prefix, 'ipv6'],
    [`2002:${hex(a, b)}:${hex(c, d)}::`, 16 + prefix, 'ipv6'],
  ]
}

const NEAR_RANGES: readonly Range[] = [
  ...IPV4.map(([address, prefix]): Range => [address, prefix, 'ipv4']),
  ...IPV6.map(([address, prefix]): Range => [address, prefix, 'ipv6']),
  ...IPV4.flatMap(wrapped),
]
const NEAR = new BlockList()
for (const [address, prefix, family] of NEAR_RANGES) NEAR.addSubnet(address, prefix, family)

/** Whether an address is one no visitor from the internet has (see the top of this file). */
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
