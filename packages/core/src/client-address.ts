import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import { isIP } from 'node:net'
import { addressSaid, cleanAddress } from './tracing'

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
    const address = (message as { request?: { socket?: { remoteAddress?: unknown } } }).request
      ?.socket?.remoteAddress
    if (typeof address === 'string') connection.enterWith(address)
  })
}

/** Runs `fn` as a request that arrived from `address`. For the test kernel. */
export function fromConnection<T>(address: string, fn: () => T): T {
  return connection.run(address, fn)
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
  const own = cleanAddress(connection.getStore())
  if (!proxied) return { address: own, visitor: own !== null }
  const said = addressSaid((name) => headers.get(name) ?? undefined, header)
  return said === undefined ? { address: own, visitor: false } : { address: said, visitor: true }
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
