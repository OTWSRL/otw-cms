import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import { isIP } from 'node:net'
import { isNear } from './near'
import { addressSaid, connectionNote, PROXY_HEADERS, readConnectionNote } from './tracing'

export { isNear, rangeIsNear } from './near'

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
  /** Whether the address is a header's word (the proxy's), and not the connection's own. */
  said: boolean
  /**
   * Whether the request arrived with an `X-Forwarded-For` (before the framework fills one
   * in); `null` where nobody noted. On a site that trusts no proxy it is one sign of a proxy
   * nobody told the site of.
   */
  forwardedFor: boolean | null
  /**
   * The site was told it runs on a platform that stands in front of every request, and this
   * one arrived straight from an address of the internet's: it isn't on that platform.
   */
  offPlatform?: true
}

/**
 * Where a request comes from: with `proxied`, what the proxy says in `header`, the one the
 * operator named; the connection's own otherwise, and when no header is named or the named
 * one holds no address.
 *
 * `platform` is a proxy that is the hosting platform itself (Vercel): it writes the header
 * on every request, and no request reaches the site but through it. So its header is
 * believed where nobody noted how a request arrived, and a request noted as arriving
 * straight from an address of the internet's shows the site isn't on that platform at all
 * (`VERCEL=1` brought to a server of one's own): its header is then the visitor's to write,
 * and the connection's address is the visitor's.
 */
export function readAddress(
  headers: Headers,
  proxied: boolean,
  header: string | null = null,
  platform = false,
): AddressRead {
  const { address: own, forwardedFor } = readConnectionNote(connection.getStore())
  if (!proxied) return { address: own, visitor: own !== null, said: false, forwardedFor }
  if (platform && own !== null && !isNear(own)) {
    return { address: own, visitor: true, said: false, forwardedFor, offPlatform: true }
  }
  const said = addressSaid((name) => headers.get(name) ?? undefined, header, forwardedFor, platform)
  return said === undefined
    ? { address: own, visitor: false, said: false, forwardedFor }
    : { address: said, visitor: true, said: true, forwardedFor }
}

/** The address a request is counted by, or `null` when nothing says: see `readAddress()`. */
export function clientAddress(
  headers: Headers,
  proxied: boolean,
  header: string | null = null,
  platform = false,
): string | null {
  return readAddress(headers, proxied, header, platform).address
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

/**
 * The headers of a proxy that a request carries, by name: what a proxy writes to say who is
 * asking (`PROXY_HEADERS`), the one the operator named, and `X-Forwarded-For` where the
 * request arrived with one. The framework fills that one in itself, so only the note taken
 * as the request arrived says whether it came with it; where nobody noted, it can't be told
 * and is taken for carried.
 */
export function proxyWords(
  headers: Headers,
  forwardedFor: boolean | null,
  named: string | null = null,
): string[] {
  const names = PROXY_HEADERS.filter((name) => headers.has(name))
  if (named && named !== 'x-forwarded-for' && !names.includes(named) && headers.has(named)) {
    names.push(named)
  }
  if (forwardedFor !== false && headers.has('x-forwarded-for')) names.unshift('x-forwarded-for')
  return names
}

/** What stands in front of a site, as the site was told. */
export interface Front {
  /** A proxy the site trusts says who is asking, in the header the operator named. */
  proxied: boolean
  /**
   * That proxy is the CMS's own (`cms serve`), told that nothing stands in front of it. It
   * writes the header on every request, from the connection it accepted: an address of this
   * machine or a private network in it is a caller's own, and no visitor's word.
   */
  vouched: boolean
  /** No proxy, and the operator's word that nothing stands in front (`CMS_DIRECT`). */
  direct: boolean
}

/** Why a request is let into nothing by its address. */
export type AddressRefusal =
  /** Only the proxy's address is known, not the visitor's. */
  | 'unknown'
  /** A header named this machine or a private network: a visitor can write that. */
  | 'header'
  /** It came from such an address, and the site was told nothing of what stands in front. */
  | 'untold'
  /** It came from such an address carrying a proxy's headers, at a site told nothing is in front. */
  | 'contradicted'

/**
 * The address a list of allowed addresses is asked about, or why none is.
 *
 * An address of the internet's is asked about as it was read. One of this machine or a
 * private network is where a proxy connects from, with every caller behind it, and what a
 * visitor writes into a header to seem to be the server. So it is taken only:
 * - from the connection itself, at a site told that nothing stands in front of it, when the
 *   request carries nothing of a proxy's (`words`, from `proxyWords()`);
 * - from the header of the CMS's own proxy, which was told the same (`vouched`).
 * Never from another proxy's header: nothing tells a header the proxy set from one it passed on.
 */
export function addressForList(
  read: AddressRead,
  front: Front,
  words: readonly string[],
): { address: string } | { refused: AddressRefusal } {
  if (!read.visitor || read.address === null) return { refused: 'unknown' }
  if (!isNear(read.address)) return { address: read.address }
  if (read.said) return front.vouched ? { address: read.address } : { refused: 'header' }
  if (!front.direct) return { refused: 'untold' }
  return words.length > 0 ? { refused: 'contradicted' } : { address: read.address }
}

/**
 * Whether a request looks as one that a proxy nobody told the site of passed on: it carries
 * a proxy's headers (`words`), on a connection from this machine or a private network, at a
 * site that trusts no proxy. The site can't know (a caller on the same network can write the
 * headers too), so it is something to say to the operator; only a list of addresses acts on
 * it, by letting such a request in nowhere.
 */
export function fromUntoldProxy(read: AddressRead, words: readonly string[]): boolean {
  return !read.said && read.address !== null && words.length > 0 && isNear(read.address)
}
