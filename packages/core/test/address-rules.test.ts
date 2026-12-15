import { channel } from 'node:diagnostics_channel'
import type { User } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import {
  addressForList,
  fromConnection,
  readAddress,
  watchClientAddresses,
  type AddressRead,
  type Front,
} from '../src/client-address'
import type { Kernel } from '../src/kernel'
import { bootKernel, createDb, memoryLogger, ORIGIN, plugin, signIn } from './helpers'

// Whose word an address is, and what it may be used for. An address of this machine or a
// private network is where a proxy connects from, with every caller behind it, and what a
// visitor writes into a header to seem to be the server. So it lets a request in only where
// the site knows it for the caller's own.

const read = (address: string | null, more: Partial<AddressRead> = {}): AddressRead => ({
  address,
  visitor: address !== null,
  said: false,
  forwardedFor: false,
  ...more,
})
const NOTHING_TOLD: Front = { proxied: false, vouched: false, direct: false }
const DIRECT: Front = { proxied: false, vouched: false, direct: true }
const PROXIED: Front = { proxied: true, vouched: false, direct: false }
const UNDER_SERVE: Front = { proxied: true, vouched: true, direct: false }

describe('the address a list of allowed addresses is asked about', () => {
  it('is an address of the internet’s as it was read, whatever the site was told', () => {
    for (const front of [NOTHING_TOLD, DIRECT, PROXIED, UNDER_SERVE]) {
      expect(addressForList(read('203.0.113.9'), front, [])).toEqual({ address: '203.0.113.9' })
      expect(addressForList(read('203.0.113.9', { said: true }), front, [])).toEqual({
        address: '203.0.113.9',
      })
      // What it carries says nothing of an address nobody's proxy connects from.
      expect(addressForList(read('2001:db8::9'), front, ['via', 'x-forwarded-for'])).toEqual({
        address: '2001:db8::9',
      })
    }
  })

  it('is nobody’s where only the proxy’s address is known, or none', () => {
    for (const front of [NOTHING_TOLD, DIRECT, PROXIED, UNDER_SERVE]) {
      expect(addressForList(read('10.0.0.5', { visitor: false }), front, [])).toEqual({
        refused: 'unknown',
      })
      expect(addressForList(read('203.0.113.9', { visitor: false }), front, [])).toEqual({
        refused: 'unknown',
      })
      expect(addressForList(read(null), front, [])).toEqual({ refused: 'unknown' })
    }
  })

  it.each(['127.0.0.1', '::1', '10.0.0.5', '192.168.1.20', '172.16.3.3', 'fd00::5', '100.64.0.9'])(
    'takes %s only from where the site knows it for the caller’s own',
    (near) => {
      const own = read(near)
      const header = read(near, { said: true })
      // Told nothing: such a connection may be a proxy's.
      expect(addressForList(own, NOTHING_TOLD, [])).toEqual({ refused: 'untold' })
      // Told nothing stands in front: the caller's own, unless it carries a proxy's headers.
      expect(addressForList(own, DIRECT, [])).toEqual({ address: near })
      expect(addressForList(own, DIRECT, ['x-real-ip'])).toEqual({ refused: 'contradicted' })
      // A proxy's header: a visitor writes it where the proxy passes it on.
      expect(addressForList(header, PROXIED, [])).toEqual({ refused: 'header' })
      // The CMS's own proxy, told nothing stands in front of it, wrote it from its connection.
      expect(addressForList(header, UNDER_SERVE, [])).toEqual({ address: near })
      // No other mix makes a header's word good, or a word nobody gave.
      expect(addressForList(header, NOTHING_TOLD, [])).toEqual({ refused: 'header' })
      expect(addressForList(header, DIRECT, [])).toEqual({ refused: 'header' })
      expect(addressForList(own, PROXIED, [])).toEqual({ refused: 'untold' })
      expect(addressForList(own, UNDER_SERVE, [])).toEqual({ refused: 'untold' })
    },
  )
})

describe('noting how a request arrived', () => {
  it('is done as Node says a request starts: its connection, and whether it came with an X-Forwarded-For', () => {
    watchClientAddresses()
    const started = channel('http.server.request.start')
    const arrive = (remoteAddress: unknown, headers: Record<string, string>) => {
      started.publish({ request: { headers, socket: { remoteAddress } } })
      // As the framework does to a request that came without one, before the site reads it.
      const filled = new Headers({ 'x-forwarded-for': String(remoteAddress), ...headers })
      return {
        untold: readAddress(filled, false),
        proxied: readAddress(filled, true, 'x-forwarded-for'),
      }
    }
    // Came without: the header by now is the framework's fill, and no proxy's word.
    const bare = arrive('10.0.0.5', {})
    expect(bare.untold).toEqual({
      address: '10.0.0.5',
      visitor: true,
      said: false,
      forwardedFor: false,
    })
    expect(bare.proxied).toEqual({
      address: '10.0.0.5',
      visitor: false,
      said: false,
      forwardedFor: false,
    })
    // Came with one: the proxy's word is at its end.
    const forwarded = arrive('::ffff:10.0.0.5', { 'x-forwarded-for': '6.6.6.6, 203.0.113.7' })
    expect(forwarded.untold).toMatchObject({ address: '10.0.0.5', forwardedFor: true })
    expect(forwarded.proxied).toEqual({
      address: '203.0.113.7',
      visitor: true,
      said: true,
      forwardedFor: true,
    })
    // A request with no address to note (a socket that isn't one) leaves the last note as it
    // was for nobody else: each request's note is its own.
    expect(fromConnection('198.51.100.1', () => readAddress(new Headers(), false).address)).toBe(
      '198.51.100.1',
    )
  })
})

describe('a site told it runs on a platform that stands in front of every request', () => {
  const shop = plugin('shop', {
    setup(cms) {
      cms.auth.capability('shop.view_orders', { label: 'View orders' })
      cms.auth.scope('shop.orders:read', { label: 'Read orders', capability: 'shop.view_orders' })
      cms.routes.api({
        method: 'GET',
        path: '/orders',
        scope: 'shop.orders:read',
        rateLimit: { limit: 2, windowSeconds: 3600 },
        handler: async (_request, context) =>
          Response.json({ user: ((await context.user()) as User | null)?.email ?? null }),
      })
      // A route with no limit of its own: only wrong keys are counted there.
      cms.routes.api({
        method: 'GET',
        path: '/stock',
        scope: 'shop.orders:read',
        handler: () => Response.json({ ok: true }),
      })
    },
  })
  const VERCEL = {
    addressFromProxy: true,
    addressFromPlatform: true,
    addressHeader: 'x-forwarded-for',
  }
  const get = (
    kernel: Kernel,
    key: string | null,
    headers: Record<string, string>,
    path = '/orders',
  ) =>
    kernel.handleApi(
      new Request(`${ORIGIN}/api/p/shop${path}`, {
        headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers },
      }),
    )

  it('reads the platform’s header where requests come as a platform hands them over', async () => {
    const kernel = await bootKernel({ plugins: [shop], ...VERCEL })
    const admin = await signIn(kernel)
    const { key } = await kernel.apiKeys.create(admin.user, {
      name: 'Office',
      scopes: ['shop.orders:read'],
      allowedAddresses: ['203.0.113.9'],
    })
    // Unnoted (no server of Node's), and from the platform's own machinery beside the site.
    expect((await get(kernel, key, { 'x-forwarded-for': '203.0.113.9' })).status).toBe(200)
    expect(
      (
        await fromConnection('127.0.0.1', () =>
          get(kernel, key, { 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }),
        )
      ).status,
    ).toBe(200)
    expect((await get(kernel, key, { 'x-forwarded-for': '198.51.100.1' })).status).toBe(403)
  })

  it('reads no header from a request that arrives straight from the internet, and says the site isn’t there', async () => {
    // VERCEL=1 exported on a server of one's own, with VERCEL_ENV=production or nothing: every
    // visitor could otherwise write the address they are counted and let in by.
    const logger = memoryLogger()
    const kernel = await bootKernel({ plugins: [shop], logger, db: createDb(), ...VERCEL })
    const admin = await signIn(kernel)
    const { key } = await kernel.apiKeys.create(admin.user, {
      name: 'Office',
      scopes: ['shop.orders:read'],
      allowedAddresses: ['203.0.113.9'],
    })
    const stranger = (written: string) =>
      fromConnection('198.51.100.20', () => get(kernel, key, { 'x-forwarded-for': written }))
    expect((await stranger('203.0.113.9')).status).toBe(403)
    // The office itself, connecting straight, is its own connection's address.
    expect(
      (
        await fromConnection('203.0.113.9', () =>
          get(kernel, key, { 'x-forwarded-for': '6.6.6.6' }),
        )
      ).status,
    ).toBe(200)
    // Counted by the connection: a new header in each request is the same visitor.
    const guest = (n: number) =>
      fromConnection('198.51.100.30', () =>
        get(kernel, null, { 'x-forwarded-for': `192.0.2.${n}` }),
      )
    await guest(1)
    await guest(2)
    expect((await guest(3)).status).toBe(429)
    const said = logger.entries.filter((entry) => entry.message.includes('VERCEL=1 says'))
    expect(said).toHaveLength(1)
    expect(said[0]!.level).toBe('error')
    expect(said[0]!.message).toContain(
      'VERCEL=1 says this site runs on Vercel, and a request arrived straight from 198.51.100.20: on Vercel none does.',
    )
    expect(said[0]!.message).toContain('take VERCEL out of its environment')
  })

  it('counts wrong keys by the connection there too, whatever header each one writes', async () => {
    // Twenty wrong keys from one address, then none: guessing is slow, and a new
    // X-Forwarded-For in each request doesn't make a new guesser.
    const kernel = await bootKernel({ plugins: [shop], ...VERCEL })
    const guess = (n: number) =>
      fromConnection('198.51.100.40', () =>
        get(kernel, `otw_wrong${n}`, { 'x-forwarded-for': `192.0.2.${n}` }, '/stock'),
      ).then((response) => response.status)
    const answers: number[] = []
    for (let n = 0; n < 21; n++) answers.push(await guess(n))
    expect(answers.slice(0, 20).every((status) => status === 401)).toBe(true)
    expect(answers[20]).toBe(429)
  })

  it('names the platform’s header, not one the operator never named, where it held no address', async () => {
    const logger = memoryLogger()
    const kernel = await bootKernel({ plugins: [shop], logger, ...VERCEL })
    await fromConnection('127.0.0.1', () => get(kernel, null, { 'x-forwarded-for': 'nonsense' }))
    const said = logger.entries.filter((entry) => entry.level === 'error').map((e) => e.message)
    expect(said.join('\n')).toContain('Vercel’s X-Forwarded-For held no address')
    expect(said.join('\n')).not.toContain('the header CMS_ADDRESS_HEADER names')
  })
})
