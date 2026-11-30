import { lookup as dnsLookup } from 'node:dns/promises'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP, isIPv4, isIPv6 } from 'node:net'
import { Readable } from 'node:stream'
import type { SafeFetch, SafeFetchInit } from '@otwdesign/sdk'

/** How long an address has to answer when the caller sets no signal. */
const TIMEOUT_MS = 10_000
/** How much of an answer is read when the caller sets no limit. */
const MAX_BYTES = 1024 * 1024

/** The address leads to this machine or a private network, where a guarded fetch doesn't go. */
export class PrivateAddressError extends Error {
  override name = 'PrivateAddressError'

  constructor(host: string) {
    super(`${host} is on a private network`)
  }
}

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

/** Sends the request to `addresses`, which were checked, and to nowhere else. */
export type SafeFetchTransport = (
  url: URL,
  addresses: readonly string[],
  init: SafeFetchInit,
) => Promise<Response>

export interface SafeFetchOptions {
  /** Reach private networks too: development and intranets, set per deploy. */
  allowPrivate?: boolean
  /** Every address a name leads to. Defaults to the system's resolver; tests give their own. */
  lookup?: (host: string) => Promise<readonly string[]>
  /** Sends the request. Defaults to a connection pinned to the checked addresses. */
  transport?: SafeFetchTransport
}

/** A guarded fetch, and its check alone for a form that saves an address. */
export interface GuardedFetch extends SafeFetch {
  /** Throws as the fetch would for an address it won't go to, without sending anything. */
  check(input: string | URL): Promise<void>
}

const systemLookup = async (host: string) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((entry) => entry.address)

function limited(body: ReadableStream<Uint8Array>, maxBytes: number): ReadableStream<Uint8Array> {
  let read = 0
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        read += chunk.byteLength
        if (read > maxBytes) {
          controller.error(new Error(`The answer is larger than ${maxBytes} bytes`))
          return
        }
        controller.enqueue(chunk)
      },
    }),
  )
}

function asResponse(message: IncomingMessage, maxBytes: number): Response {
  const headers = new Headers()
  for (const [name, value] of Object.entries(message.headers)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) headers.append(name, item)
    }
  }
  const status = message.statusCode ?? 502
  if (status === 204 || status === 205 || status === 304 || status < 200) {
    message.destroy()
    return new Response(null, { status: status < 200 ? 502 : status, headers })
  }
  const body = Readable.toWeb(message) as ReadableStream<Uint8Array>
  return new Response(limited(body, maxBytes), { status, headers })
}

/**
 * One request over a connection that can only go to `addresses`: the name is not asked again,
 * so it can't answer differently between the check and the connection. No redirect is followed
 * (Node's client never does), and no connection is kept for a later request.
 */
const pinned: SafeFetchTransport = (url, addresses, init) =>
  new Promise((resolve, reject) => {
    const entries = addresses.map((address) => ({ address, family: isIP(address) }))
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    const request = send(url, {
      method: init.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init.headers)),
      signal: init.signal ?? AbortSignal.timeout(TIMEOUT_MS),
      agent: false,
      lookup: (_host, options, callback) => {
        if (options.all) callback(null, entries)
        else callback(null, entries[0]!.address, entries[0]!.family)
      },
    })
    request.on('response', (message) => resolve(asResponse(message, init.maxBytes ?? MAX_BYTES)))
    request.on('error', reject)
    request.end(init.body)
  })

/**
 * `fetch` for an address someone typed or sent: a webhook's, a callback's, a feed's. It refuses
 * anything that leads to this machine or a private network, at the moment of connecting.
 */
export function createSafeFetch(options: SafeFetchOptions = {}): GuardedFetch {
  const lookup = options.lookup ?? systemLookup
  const transport = options.transport ?? pinned

  /** The address parsed as the connection reads it, and where it leads, checked. */
  const resolve = async (input: string | URL) => {
    let url: URL
    try {
      url = new URL(String(input))
    } catch {
      throw new TypeError('Use an http or https address.')
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new TypeError('Use an http or https address.')
    }
    if (url.username || url.password) {
      throw new TypeError('Leave the user name and password out of the address.')
    }
    // A URL writes 127.1, 0x7f.0.0.1 and 2130706433 as 127.0.0.1, and an IPv6 address in brackets.
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const addresses = isIP(host) ? [host] : await lookup(host)
    if (addresses.length === 0) throw new Error(`${host} has no address`)
    if (!options.allowPrivate && !addresses.every(isPublicAddress)) {
      throw new PrivateAddressError(host)
    }
    return { url, addresses }
  }

  const safeFetch = async (input: string | URL, init: SafeFetchInit = {}) => {
    const { url, addresses } = await resolve(input)
    return transport(url, addresses, init)
  }
  return Object.assign(safeFetch, {
    async check(input: string | URL) {
      await resolve(input)
    },
  })
}
