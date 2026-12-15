import { lookup as dnsLookup } from 'node:dns/promises'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import type { SafeFetch, SafeFetchInit } from '@otwdesign/sdk'
import { isPublicAddress } from './public-address'

export { isPublicAddress } from './public-address'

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
