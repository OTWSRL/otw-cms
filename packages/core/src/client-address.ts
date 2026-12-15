import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import { BlockList, isIP } from 'node:net'
import { addressSaid, connectionNote, readConnectionNote } from './tracing'

/*
 * Who a request comes from, for what limits how often one visitor may do something.
 *
 * Behind a proxy the site trusts, that is what the proxy says in the one header the operator
 * named (`CMS_ADDRESS_HEADER`); `addressSaid()` in tracing says why no header is believed
 * without a name. Otherwise, and where the named header holds no address, it is the
 * connection's own address and never a header's: a visitor can write any header, and a limit
 * keyed on what the visitor chooses limits nobody. The rule is the one tracing gives a
 * request's `ip` by.
 */

// The address of the connection each request arrived on. Node's http server says when a
// request starts, before anything of the site's runs for it; what is noted then is seen by
// everything that request goes on to do, and by no other request. One for the process: Next.js
// compiles a site's routes separately, and each copy of this file must see the same notes.
const shared = globalThis as typeof globalThis & {
  __otwConnections?: { noted: AsyncLocalStorage<string>; watching: boolean }
}
const state = (shared.__otwConnections ??= {
  noted: new AsyncLocalStorage<string>(),
  watching: false,
})
const connection = state.noted

/**
 * Starts noting each request's connection: one value set as a request starts. A site's
 * instrumentation calls it when the server starts, so the first request is noted too; the
 * kernel calls it again, to no effect then, once a route declares a rate limit.
 */
export function watchClientAddresses(): void {
  if (state.watching) return
  state.watching = true
  subscribe('http.server.request.start', (message) => {
    const request = (
      message as { request?: { headers?: object; socket?: { remoteAddress?: unknown } } }
    ).request
    const address = request?.socket?.remoteAddress
    // With whether it came with an X-Forwarded-For of its own, before the framework fills one in.
    if (typeof address === 'string') connection.enterWith(connectionNote(address, request?.headers))
  })
}

/**
 * Runs `fn` as a request that arrived from `address`. For the test kernel. `forwardedFor: false`
 * is a request that came without an `X-Forwarded-For`: whatever its headers hold under that
 * name by then is the framework's fill.
 */
export function fromConnection<T>(
  address: string,
  fn: () => T,
  { forwardedFor = true }: { forwardedFor?: boolean } = {},
): T {
  return connection.run(connectionNote(address, forwardedFor ? { 'x-forwarded-for': '' } : {}), fn)
}

/** A request's address, and whether it is the visitor's own. */
export interface AddressRead {
  /** What the request is counted by, or `null` when nothing says. */
  address: string | null
  /**
   * Whether that address is the visitor's: the connection's own with no proxy in front, the
   * named header's behind one. `false` behind a proxy whose header isn't named or held no
   * address: `address` is then the proxy's. That is good for counting, where everyone sharing
   * one count is the safe side, and for nothing that lets a request in by its address: a
   * list that names the server or its network would let every visitor in.
   */
  visitor: boolean
  /**
   * Whether the request arrived with an `X-Forwarded-For` (before the framework fills one
   * in); `null` where nobody noted. On a site that trusts no proxy it is the one sign of a
   * proxy nobody told the site of.
   */
  forwardedFor: boolean | null
}

/**
 * Where a request comes from: with `proxied`, what the proxy says in `header`, the one the
 * operator named; the connection's own otherwise, and when no header is named or the named
 * one holds no address.
 */
export function readAddress(
  headers: Headers,
  proxied: boolean,
  header: string | null = null,
): AddressRead {
  const { address: own, forwardedFor } = readConnectionNote(connection.getStore())
  if (!proxied) return { address: own, visitor: own !== null, forwardedFor }
  const said = addressSaid((name) => headers.get(name) ?? undefined, header, forwardedFor)
  return said === undefined
    ? { address: own, visitor: false, forwardedFor }
    : { address: said, visitor: true, forwardedFor }
}

/** The address a request is counted by, or `null` when nothing says: see `readAddress()`. */
export function clientAddress(
  headers: Headers,
  proxied: boolean,
  header: string | null = null,
): string | null {
  return readAddress(headers, proxied, header).address
}

/**
 * What a visitor is counted under. An IPv4 address is one visitor's (or one household's). An
 * IPv6 address is one of the 18 quintillion its holder was given, so it is counted by its
 * network, the first 64 bits: counted whole, anyone could have a fresh address for every request.
 */
export function clientKey(address: string | null): string {
  if (address === null) return 'unknown'
  if (isIP(address) !== 6) return address
  const [head = '', tail] = address.split('::')
  const before = head === '' ? [] : head.split(':')
  const after = tail === undefined || tail === '' ? [] : tail.split(':')
  // A dotted tail (`::ffff:1.2.3.4` is cleaned before it gets here) stands for two groups.
  const dotted = after.at(-1)?.includes('.') ? 1 : 0
  const missing = 8 - before.length - after.length - dotted
  const groups = [...before, ...Array<string>(Math.max(0, missing)).fill('0'), ...after]
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, '').toLowerCase())
    .join(':')}::/64`
}

// Where a proxy of the site's own would connect from: this machine, a private network, the
// addresses a carrier or an overlay network hands out. No visitor from the internet has one.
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

/** An IPv4 address written inside IPv6 (`::ffff:10.0.0.1`), as the IPv4 address it is. */
const plain = (address: string) =>
  /^::ffff:\d{1,3}(\.\d{1,3}){3}$/i.test(address) ? address.slice(7) : address

/** Whether an address is this machine's or a private network's: where a proxy connects from. */
export function isNear(address: string): boolean {
  const text = plain(address)
  const version = isIP(text)
  return version !== 0 && NEAR.check(text, version === 4 ? 'ipv4' : 'ipv6')
}

/**
 * Whether a range of addresses (`10.0.0.0/8`, or one address) holds any that is near: it
 * starts inside a near range, or a near range starts inside it.
 */
export function rangeIsNear(address: string, prefix: number): boolean {
  const mapped = plain(address) !== address
  const text = plain(address)
  const version = isIP(text)
  if (version === 0) return false
  if (isNear(text)) return true
  const family = version === 4 ? 'ipv4' : 'ipv6'
  const range = new BlockList()
  range.addSubnet(text, mapped ? Math.max(0, prefix - 96) : prefix, family)
  return NEAR_RANGES.some(([start, , its]) => its === family && range.check(start, family))
}

/**
 * Whether a request looks as one that a proxy nobody told the site of passed on: it arrived
 * with an `X-Forwarded-For`, on a connection from this machine or a private network, at a
 * site that trusts no proxy. The site can't know (a visitor on the same network can write the
 * header too), so it is something to say to the operator, never something to act on.
 */
export function fromUntoldProxy(read: AddressRead, proxied: boolean): boolean {
  if (proxied || read.forwardedFor !== true || read.address === null) return false
  return isNear(read.address)
}
