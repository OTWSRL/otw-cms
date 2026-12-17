import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import { isIP } from 'node:net'
import { isNear } from './near'
import { tunnelledIPv4 } from './public-address'
import { isLoopback, proxyTrust, type ProxyTrust } from './proxy-trust'
import {
  addressSaid,
  connectionNote,
  PROXY_HEADERS,
  readConnectionNote,
  socketAddress,
  type StartedSocket,
} from './tracing'

export { isNear, rangeIsNear } from './near'
export { isLoopback, proxyTrust, type ProxyTrust } from './proxy-trust'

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
    const request = (message as { request?: { headers?: object; socket?: StartedSocket } }).request
    const address = socketAddress(request?.socket)
    // With whether it came with an X-Forwarded-For of its own, before the framework fills one in.
    if (address !== undefined) connection.enterWith(connectionNote(address, request?.headers))
  })
}

/**
 * Runs `fn` as a request that arrived from `address`. For the test kernel. `forwardedFor: false`
 * (or `forwardedHost`, `forwardedProto`) is a request that came without that header: whatever
 * its headers hold under that name by then is the framework's fill.
 */
export function fromConnection<T>(
  address: string,
  fn: () => T,
  {
    forwardedFor = true,
    forwardedHost = true,
    forwardedProto = true,
  }: { forwardedFor?: boolean; forwardedHost?: boolean; forwardedProto?: boolean } = {},
): T {
  const arrived = {
    ...(forwardedFor ? { 'x-forwarded-for': '' } : {}),
    ...(forwardedHost ? { 'x-forwarded-host': '' } : {}),
    ...(forwardedProto ? { 'x-forwarded-proto': '' } : {}),
  }
  return connection.run(connectionNote(address, arrived), fn)
}

/**
 * Which of the forwarding headers this request arrived with, as noted when it started: `null`
 * where nothing noted it.
 */
export function arrivedForwarding(): { host: boolean; proto: boolean; for: boolean } | null {
  const note = readConnectionNote(connection.getStore())
  if (note.address === null) return null
  return {
    host: note.forwardedHost === true,
    proto: note.forwardedProto === true,
    for: note.forwardedFor === true,
  }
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
   * The site trusts a proxy, and this connection is not one it takes that proxy's word from
   * (`ProxyTrust`): it came from the internet, past the proxy. Its own address is its caller's.
   */
  pastProxy?: true
  /** Behind a trusted proxy, the connection was noted by nobody, so its visitor is unknown. */
  unnoted?: true
  /**
   * Behind a proxy with a header named, a request from this machine that carried nothing of a
   * proxy's: taken for this machine's own (a script, a health check). A proxy beside the site
   * that writes none of the headers looks the same, so its lines say both.
   */
  local?: true
  /**
   * Whether the request arrived with an `X-Forwarded-For` (before the framework fills one
   * in); `null` where nobody noted. On a site that trusts no proxy it is one sign of a proxy
   * nobody told the site of.
   */
  forwardedFor: boolean | null
}

/**
 * Where a request comes from: with `proxied`, what the proxy says in `header`, the one the
 * operator named; the connection's own otherwise, and when no header is named or the named
 * one holds no address. No platform is known by a name of its own: one that stands in front
 * of a site is a proxy like any other, with a header to name.
 */
export function readAddress(
  headers: Headers,
  proxied: boolean,
  header: string | null = null,
  trusts: ProxyTrust = proxyTrust(),
): AddressRead {
  const note = readConnectionNote(connection.getStore())
  const { address: own, forwardedFor } = note
  if (!proxied) return { address: own, visitor: own !== null, said: false, forwardedFor }
  // Nobody noted where it came from: nothing shows it is the proxy's, so no header is its word.
  if (own === null)
    return { address: null, visitor: false, said: false, forwardedFor, unnoted: true }
  if (!trusts(own))
    return { address: own, visitor: true, said: false, forwardedFor, pastProxy: true }
  const said = addressSaid((name) => headers.get(name) ?? undefined, header, forwardedFor)
  if (said !== undefined) return { address: said, visitor: true, said: true, forwardedFor }
  // From this machine with nothing of a proxy's, a header being named: a script or a health
  // check beside the site, its own caller, as under cms serve (round ten's o2, finding 3), or
  // a proxy here that writes nothing, which no header tells apart. Counted by the same address
  // as before; told apart so that its lines speak to both, never as the proxy's.
  const arrived = { host: note.forwardedHost === true, proto: note.forwardedProto === true }
  if (
    header !== null &&
    isLoopback(own) &&
    proxyWords(headers, forwardedFor, header, arrived).length === 0
  ) {
    return { address: own, visitor: true, said: false, forwardedFor, local: true }
  }
  return { address: own, visitor: false, said: false, forwardedFor }
}

/** The address a request is counted by, or `null` when nothing says: see `readAddress()`. */
export function clientAddress(
  headers: Headers,
  proxied: boolean,
  header: string | null = null,
  trusts: ProxyTrust = proxyTrust(),
): string | null {
  return readAddress(headers, proxied, header, trusts).address
}

/** The address of the connection the current request arrived on; `null` where nobody noted. */
export function currentConnection(): string | null {
  return readConnectionNote(connection.getStore()).address
}

/** How a tunnel's address begins, in any spelling: 6to4, Teredo, NAT64 (`tunnelledIPv4()`). */
const TUNNEL_START = /^(2002:|2001:(0{1,4})?:|0{0,2}64:ff9b:)/i

/**
 * What a visitor is counted under. An IPv4 address is one visitor's (or one household's). An
 * IPv6 address is one of the 18 quintillion its holder was given, so it is counted by its
 * network, the first 64 bits: counted whole, anyone could have a fresh address for every request.
 * A tunnel's address (NAT64, 6to4, Teredo) is counted by the IPv4 caller it carries, named with
 * its tunnel so that it never shares a direct caller's count: by its network, every IPv4
 * visitor behind one NAT64 front would be one (round ten's o2).
 */
export function clientKey(address: string | null): string {
  if (address === null) return 'unknown'
  if (isIP(address) !== 6) return address
  // Read whole only where it can be a tunnel's: the read costs a request half a microsecond.
  const carried = TUNNEL_START.test(address) ? tunnelledIPv4(address) : null
  if (carried) return `${carried.address} by ${carried.tunnel}`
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
 * asking (`PROXY_HEADERS`), the one the operator named, `X-Forwarded-For` where the request
 * arrived with one, and `X-Forwarded-Host` and `-Proto` where `arrived` says it came with them.
 * The framework fills those three in itself, so only the note taken as the request arrived
 * says whether it came with them; where nobody noted, an X-Forwarded-For can't be told and is
 * taken for carried, and the other two are taken for the framework's. Every line that speaks
 * of a proxy's word reads this one list (round ten's o2, finding 4).
 */
export function proxyWords(
  headers: Headers,
  forwardedFor: boolean | null,
  named: string | null = null,
  arrived: { host: boolean; proto: boolean } | null = null,
): string[] {
  const names = PROXY_HEADERS.filter((name) => headers.has(name))
  if (named && named !== 'x-forwarded-for' && !names.includes(named) && headers.has(named)) {
    names.push(named)
  }
  if (forwardedFor !== false && headers.has('x-forwarded-for')) names.unshift('x-forwarded-for')
  if (arrived?.host && headers.has('x-forwarded-host')) names.push('x-forwarded-host')
  if (arrived?.proto && headers.has('x-forwarded-proto')) names.push('x-forwarded-proto')
  return names
}

/** Why a request is let into nothing by its address. */
export type AddressRefusal =
  /** The visitor's address isn't known: only the proxy's is, or none at all. */
  | 'unknown'
  /** The address is this machine's or a private network's, whoever said it. */
  | 'near'

/**
 * The address a list of allowed addresses is asked about, or why none is.
 *
 * Only an address of the internet's, known to be the visitor's. One of this machine or a
 * private network is where a proxy connects from, with every caller behind it, and what a
 * visitor writes into a header to seem to be the server; nothing a site is told tells those
 * from a caller that really is there. Settings that tried to (the operator's word that
 * nothing stands in front, a proxy of the CMS's own vouching for its header) each let a
 * stranger in by a key that was good "only from the server". So no list is asked about such
 * an address, by any setting: a caller on the server itself uses a key without a list.
 */
export function addressForList(
  read: AddressRead,
): { address: string } | { refused: AddressRefusal } {
  if (!read.visitor || read.address === null) return { refused: 'unknown' }
  return isNear(read.address) ? { refused: 'near' } : { address: read.address }
}

/**
 * Whether a request looks as one that a proxy nobody told the site of passed on: it carries
 * a proxy's headers (`words`), on a connection from this machine or a private network, at a
 * site that trusts no proxy. The site can't know (a caller on the same network can write the
 * headers too), so it is something to say to the operator, and nothing acts on it: every
 * visitor behind such a proxy is counted as the proxy, and no list lets its address in.
 */
export function fromUntoldProxy(read: AddressRead, words: readonly string[]): boolean {
  return !read.said && read.address !== null && words.length > 0 && isNear(read.address)
}
