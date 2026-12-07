import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import { isIP } from 'node:net'
import { cleanAddress } from './tracing'

/*
 * Who a request comes from, for what limits how often one visitor may do something.
 *
 * Behind a proxy the site trusts, that is what the proxy says: the last address in
 * `X-Forwarded-For`, the one the nearest proxy added (the first is whatever the visitor sent),
 * or `X-Real-IP` where there is no such header (a visitor's own `X-Real-IP` is passed on by
 * most proxies, so it never outranks the address the proxy added). Otherwise it is the connection's own address and never a header's: a visitor can write
 * any header, and a limit keyed on what the visitor chooses limits nobody. The rule is the one
 * tracing gives a request's `ip` by.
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

/**
 * The address a request comes from, or `null` when nothing says: with `proxied`, what the
 * proxy's headers say, and the connection's own otherwise or when they say nothing.
 */
export function clientAddress(headers: Headers, proxied: boolean): string | null {
  if (proxied) {
    // The address the proxy added first: an X-Real-IP is passed on by most proxies as the
    // visitor wrote it, and is believed only where the proxy sends nothing else.
    const said =
      cleanAddress(headers.get('x-forwarded-for')?.split(',').at(-1)) ??
      cleanAddress(headers.get('x-real-ip') ?? undefined)
    if (said) return said
  }
  return cleanAddress(connection.getStore())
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
