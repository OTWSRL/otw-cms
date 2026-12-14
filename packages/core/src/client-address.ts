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

// Where a proxy of the site's own would connect from: this machine, or a private network.
const NEAR = new BlockList()
NEAR.addSubnet('127.0.0.0', 8, 'ipv4')
NEAR.addSubnet('10.0.0.0', 8, 'ipv4')
NEAR.addSubnet('172.16.0.0', 12, 'ipv4')
NEAR.addSubnet('192.168.0.0', 16, 'ipv4')
NEAR.addSubnet('169.254.0.0', 16, 'ipv4')
NEAR.addAddress('::1', 'ipv6')
NEAR.addSubnet('fc00::', 7, 'ipv6')
NEAR.addSubnet('fe80::', 10, 'ipv6')

/**
 * Whether a request looks as one that a proxy nobody told the site of passed on: it arrived
 * with an `X-Forwarded-For`, on a connection from this machine or a private network, at a
 * site that trusts no proxy. The site can't know (a visitor on the same network can write the
 * header too), so it is something to say to the operator, never something to act on.
 */
export function fromUntoldProxy(read: AddressRead, proxied: boolean): boolean {
  if (proxied || read.forwardedFor !== true || read.address === null) return false
  const version = isIP(read.address)
  return version !== 0 && NEAR.check(read.address, version === 4 ? 'ipv4' : 'ipv6')
}
