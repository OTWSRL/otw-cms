import { channel } from 'node:diagnostics_channel'
import type { User } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import {
  addressForList,
  fromConnection,
  fromUntoldProxy,
  proxyWords,
  readAddress,
  watchClientAddresses,
  type AddressRead,
} from '../src/client-address'
import type { Kernel } from '../src/kernel'
import { isNear, rangeIsNear } from '../src/near'
import { bootKernel, memoryLogger, ORIGIN, plugin, signIn } from './helpers'

// Whose word an address is, and what it may be used for. An address of this machine or a
// private network is where a proxy connects from, with every caller behind it, and what a
// visitor writes into a header to seem to be the server. Nothing a site is told tells those
// from a caller that is really there, so such an address lets a request into nothing.

const read = (address: string | null, more: Partial<AddressRead> = {}): AddressRead => ({
  address,
  visitor: address !== null,
  said: false,
  forwardedFor: false,
  ...more,
})

// From IANA's registries of special-purpose addresses, with the forms that carry an IPv4
// address inside an IPv6 one.
const NEAR = [
  '127.0.0.1',
  '127.255.255.254',
  '10.0.0.5',
  '172.16.3.3',
  '172.31.255.255',
  '192.168.1.20',
  '169.254.169.254',
  '100.64.0.9',
  '100.127.255.255',
  '0.0.0.0',
  '0.1.2.3',
  '192.0.0.8',
  '198.18.0.5',
  '198.19.255.255',
  '224.0.0.1',
  '240.0.0.1',
  '255.255.255.255',
  '::',
  '::1',
  '::10.0.0.1',
  '100::1',
  '64:ff9b:1::1',
  'fc00::1',
  'fd00::5',
  'fe80::1',
  'fec0::1',
  'ff02::1',
  // IPv4 written inside IPv6, three ways.
  '::ffff:10.0.0.1',
  '::ffff:a00:1',
  '::ffff:127.0.0.1',
  '64:ff9b::10.0.0.1',
  '64:ff9b::7f00:1',
  '64:ff9b::c0a8:101',
  '2002:a00:1::1',
  '2002:7f00:1::',
  '2002:c0a8:101:5::9',
  '2002:c612:5::1',
  // Not the open internet by the allow-list: translated and tunnelled IPv4 whatever it
  // carries, what lies outside global unicast, documentation, benchmarking and the rest of
  // IANA's not globally reachable ranges.
  '64:ff9b::808:808',
  '2002:808:808::1',
  'fbff::1',
  '192.0.2.10',
  '198.51.100.7',
  '203.0.113.9',
  '192.88.99.1',
  '2001:db8::9',
  '2001:2::5',
  '2001:10::1',
  '100:0:0:1::1',
  '5f00::1',
  '2001::1',
]
const NOT_NEAR = [
  '1.2.3.9',
  '8.8.8.8',
  '1.1.1.1',
  '100.63.255.255',
  '100.128.0.1',
  '172.15.255.255',
  '172.32.0.1',
  '192.0.1.1',
  '192.167.255.255',
  '192.169.0.1',
  '198.17.255.255',
  '198.20.0.1',
  '223.255.255.255',
  '2a01:4f8::9',
  '2606:4700::1111',
  '2001:4860:4860::8888',
  '::ffff:8.8.8.8',
  '2003::1',
  '2c0f:f248::1',
]

describe('an address no visitor from the internet has', () => {
  it.each(NEAR)('is %s', (address) => {
    expect(isNear(address)).toBe(true)
    expect(rangeIsNear(address, address.includes(':') ? 128 : 32)).toBe(true)
  })
  it.each(NOT_NEAR)('is not %s', (address) => {
    expect(isNear(address)).toBe(false)
    expect(rangeIsNear(address, address.includes(':') ? 128 : 32)).toBe(false)
  })

  it('is not what is no address at all', () => {
    for (const text of ['', 'localhost', '10.0.0', '10.0.0.5/8', '127.1', '1.2.3.4:80']) {
      expect(isNear(text), text).toBe(false)
    }
    // With the interface it came by, a link-local address is still one.
    expect(isNear('fe80::1%en0')).toBe(true)
  })

  it.each([
    ['0.0.0.0', 0],
    ['8.0.0.0', 5],
    ['128.0.0.0', 1],
    ['192.0.0.0', 8],
    ['198.0.0.0', 8],
    ['::', 0],
    ['::ffff:0:0', 96],
    ['::ffff:a00:0', 104],
    ['64:ff9b::', 96],
    ['64:ff9b::', 32],
    ['2002::', 16],
    ['2002:a00::', 24],
    ['2000::', 3],
    ['f000::', 4],
  ] as const)('is somewhere in the range %s/%i', (address, prefix) => {
    expect(rangeIsNear(address, prefix)).toBe(true)
  })

  it.each([
    ['1.2.3.0', 24],
    ['8.8.8.0', 24],
    ['11.0.0.0', 8],
    ['2a01:4f8::', 32],
    ['2606:4700::', 32],
  ] as const)('is nowhere in the range %s/%i', (address, prefix) => {
    expect(rangeIsNear(address, prefix)).toBe(false)
  })
})

describe('the address a list of allowed addresses is asked about', () => {
  it('is an address of the internet’s that is the visitor’s, by the connection or a proxy’s word', () => {
    expect(addressForList(read('1.2.3.9'))).toEqual({ address: '1.2.3.9' })
    expect(addressForList(read('1.2.3.9', { said: true }))).toEqual({ address: '1.2.3.9' })
    expect(addressForList(read('2a01:4f8::9', { forwardedFor: true }))).toEqual({
      address: '2a01:4f8::9',
    })
  })

  it('is nobody’s where only the proxy’s address is known, or none', () => {
    expect(addressForList(read('10.0.0.5', { visitor: false }))).toEqual({ refused: 'unknown' })
    expect(addressForList(read('1.2.3.9', { visitor: false }))).toEqual({ refused: 'unknown' })
    expect(addressForList(read(null))).toEqual({ refused: 'unknown' })
    expect(addressForList(read(null, { visitor: true }))).toEqual({ refused: 'unknown' })
  })

  it.each(NEAR)('is never %s, whoever said it', (near) => {
    expect(addressForList(read(near))).toEqual({ refused: 'near' })
    expect(addressForList(read(near, { said: true }))).toEqual({ refused: 'near' })
    expect(addressForList(read(near, { forwardedFor: true }))).toEqual({ refused: 'near' })
    expect(addressForList(read(near, { forwardedFor: null }))).toEqual({ refused: 'near' })
  })
})

describe('a request that looks passed on by a proxy nobody named', () => {
  it('is one from this machine or a private network that carries a proxy’s headers', () => {
    const words = (headers: Record<string, string>, forwardedFor: boolean | null = false) =>
      proxyWords(new Headers(headers), forwardedFor, 'x-client')
    expect(words({ 'x-real-ip': '1.1.1.1', via: '1.1 nginx', 'x-client': '1.1.1.1' })).toEqual([
      'x-real-ip',
      'via',
      'x-client',
    ])
    // The framework fills X-Forwarded-For in itself: it counts only where the request came with it.
    expect(words({ 'x-forwarded-for': '10.0.0.5' }, false)).toEqual([])
    expect(words({ 'x-forwarded-for': '10.0.0.5' }, true)).toEqual(['x-forwarded-for'])
    expect(words({ 'x-forwarded-for': '10.0.0.5' }, null)).toEqual(['x-forwarded-for'])
    expect(words({ accept: '*/*' })).toEqual([])

    expect(fromUntoldProxy(read('10.0.0.5'), ['via'])).toBe(true)
    expect(fromUntoldProxy(read('127.0.0.1'), ['x-real-ip'])).toBe(true)
    expect(fromUntoldProxy(read('10.0.0.5'), [])).toBe(false)
    expect(fromUntoldProxy(read('1.2.3.9'), ['via'])).toBe(false)
    expect(fromUntoldProxy(read('10.0.0.5', { said: true }), ['via'])).toBe(false)
    expect(fromUntoldProxy(read(null), ['via'])).toBe(false)
  })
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
    const forwarded = arrive('::ffff:10.0.0.5', { 'x-forwarded-for': '6.6.6.6, 1.2.3.7' })
    expect(forwarded.untold).toMatchObject({ address: '10.0.0.5', forwardedFor: true })
    expect(forwarded.proxied).toEqual({
      address: '1.2.3.7',
      visitor: true,
      said: true,
      forwardedFor: true,
    })
    // A link-local caller's address comes with the interface it came by: the system's word,
    // and the address without it is the caller's.
    expect(arrive('fe80::1%en0', {}).untold).toMatchObject({ address: 'fe80::1', visitor: true })
    // A request with no address to note (a socket that isn't one) leaves the last note as it
    // was for nobody else: each request's note is its own.
    expect(fromConnection('5.6.7.1', () => readAddress(new Headers(), false).address)).toBe(
      '5.6.7.1',
    )
  })
})

describe('a site that knows no platform by its name', () => {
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

  it('reads no header it was not told to, with VERCEL=1 in its environment as without', async () => {
    // Until 1.26.0 that variable switched X-Forwarded-For on. It travels in environment
    // files to servers that are not Vercel, where the header is a visitor's to write.
    for (const env of [{}, { VERCEL: '1' }, { VERCEL: '1', VERCEL_ENV: 'production' }]) {
      const kernel = await bootKernel({ plugins: [shop], env })
      const admin = await signIn(kernel)
      const { key } = await kernel.apiKeys.create(admin.user, {
        name: 'Office',
        scopes: ['shop.orders:read'],
        allowedAddresses: ['1.2.3.9'],
      })
      // On the route without a limit of its own: this is about the key, not about counting.
      const stranger = (headers: Record<string, string>) =>
        fromConnection('5.6.7.20', () => get(kernel, key, headers, '/stock'))
      expect((await stranger({ 'x-forwarded-for': '1.2.3.9' })).status).toBe(403)
      expect((await stranger({ 'x-real-ip': '1.2.3.9' })).status).toBe(403)
      expect((await stranger({ 'x-vercel-forwarded-for': '1.2.3.9' })).status).toBe(403)
      // Unnoted, as a runtime that doesn't say when a request starts leaves it: nobody.
      expect((await get(kernel, key, { 'x-forwarded-for': '1.2.3.9' }, '/stock')).status).toBe(403)
      // The office itself, connecting straight, is its own connection's address.
      expect(
        (
          await fromConnection('1.2.3.9', () =>
            get(kernel, key, { 'x-forwarded-for': '6.6.6.6' }, '/stock'),
          )
        ).status,
      ).toBe(200)
    }
  })

  it('counts by the connection, so a new header in each request is the same visitor', async () => {
    const kernel = await bootKernel({ plugins: [shop] })
    const guest = (n: number) =>
      fromConnection('5.6.7.30', () =>
        get(kernel, null, { 'x-forwarded-for': `4.3.2.${n}`, 'x-real-ip': `4.3.2.${n}` }),
      )
    await guest(1)
    await guest(2)
    expect((await guest(3)).status).toBe(429)
  })

  it('counts wrong keys by the connection too, whatever header each one writes', async () => {
    // Twenty wrong keys from one address, then none: guessing is slow, and a new
    // X-Forwarded-For in each request doesn't make a new guesser.
    const kernel = await bootKernel({ plugins: [shop] })
    const guess = (n: number) =>
      fromConnection('5.6.7.40', () =>
        get(
          kernel,
          `otw_wrong${n}`,
          { 'x-forwarded-for': `4.3.2.${n}`, 'x-real-ip': `4.3.2.${n}` },
          '/stock',
        ),
      ).then((response) => response.status)
    const answers: number[] = []
    for (let n = 0; n < 21; n++) answers.push(await guess(n))
    expect(answers.slice(0, 20).every((status) => status === 401)).toBe(true)
    expect(answers[20]).toBe(429)
  })

  it('says, where it shows, that requests seem to come through a proxy nobody named', async () => {
    const logger = memoryLogger()
    const kernel = await bootKernel({ plugins: [shop], logger })
    const through = (headers: Record<string, string>) =>
      fromConnection('10.0.0.5', () => get(kernel, null, headers))
    await through({})
    expect(logger.entries.filter((entry) => entry.message.includes('trusts no proxy'))).toEqual([])
    await through({ 'x-real-ip': '1.2.3.7' })
    await through({ 'x-real-ip': '1.2.3.8' })
    const said = logger.entries.filter((entry) => entry.message.includes('trusts no proxy'))
    expect(said).toHaveLength(1)
    expect(said[0]!.message).toContain(
      'A request arrived from 10.0.0.5, this machine or a private network, carrying a proxy’s headers (x-real-ip)',
    )
    expect(said[0]!.message).toContain('set CMS_TRUST_PROXY=1 and name the header it writes')
    expect(said[0]!.message).toContain('If nothing of yours is in front, nothing needs doing.')
  })
})

describe('a site that trusts a proxy', () => {
  const shop = plugin('shop', {
    setup(cms) {
      cms.auth.capability('shop.view_orders', { label: 'View orders' })
      cms.auth.scope('shop.orders:read', { label: 'Read orders', capability: 'shop.view_orders' })
      cms.routes.api({
        method: 'GET',
        path: '/stock',
        scope: 'shop.orders:read',
        handler: () => Response.json({ ok: true }),
      })
      cms.routes.api({
        method: 'GET',
        path: '/limited',
        rateLimit: { limit: 2, windowSeconds: 3600 },
        handler: () => Response.json({ ok: true }),
      })
    },
  })
  const get = (
    kernel: Kernel,
    connection: string,
    headers: Record<string, string>,
    path = '/stock',
  ) =>
    fromConnection(connection, () =>
      kernel.handleApi(new Request(`${ORIGIN}/api/p/shop${path}`, { headers })),
    )

  it('takes its word from this machine and private networks, and a caller from the internet as itself', async () => {
    // A port reached past the proxy (a Docker port published to everyone, an environment
    // file carried to a server of one's own): the header is the caller's to write there
    // (round six's K2-2 and K2-3).
    const logger = memoryLogger()
    const kernel = await bootKernel({
      plugins: [shop],
      trustProxy: true,
      addressHeader: 'x-real-ip',
      logger,
    })
    const admin = await signIn(kernel)
    const { key } = await kernel.apiKeys.create(admin.user, {
      name: 'Office',
      scopes: ['shop.orders:read'],
      allowedAddresses: ['1.2.3.9'],
    })
    const keyed = { authorization: `Bearer ${key}` }
    // Through the proxy, beside the site or on the network: the visitor it names.
    expect((await get(kernel, '127.0.0.1', { ...keyed, 'x-real-ip': '1.2.3.9' })).status).toBe(200)
    expect((await get(kernel, '10.0.0.5', { ...keyed, 'x-real-ip': '1.2.3.9' })).status).toBe(200)
    // Straight from the internet, naming the office: the caller's own address, refused.
    expect((await get(kernel, '5.6.7.8', { ...keyed, 'x-real-ip': '1.2.3.9' })).status).toBe(403)
    // The office itself, straight: its own address, let in.
    expect((await get(kernel, '1.2.3.9', keyed)).status).toBe(200)
    // Counted as itself, whatever it writes each time.
    const stranger = (n: number) =>
      get(kernel, '5.6.7.8', { 'x-real-ip': `1.2.3.${n}` }, '/limited')
    expect([await stranger(1), await stranger(2), await stranger(3)].map((r) => r.status)).toEqual([
      200, 200, 429,
    ])
    // And said, naming the connection, which no request chooses.
    const said = logger.entries.filter((entry) =>
      entry.message.includes('takes only from its proxy’s connections'),
    )
    expect(said).toHaveLength(1)
    expect(said[0]!.message).toContain('A request from 5.6.7.8 carried x-real-ip')
    expect(said[0]!.message).toContain('list its ranges in CMS_TRUST_PROXY')
    // A second caller is named too, not hidden behind the first for ten minutes: a CDN's
    // unlisted range is said even after a stranger was (round six's K3-12, the kernel's half).
    await get(kernel, '173.245.48.9', { 'x-real-ip': '1.2.3.4' }, '/limited')
    const named = logger.entries
      .filter((entry) => entry.message.includes('takes only from its proxy’s connections'))
      .map((entry) => /A request from (\S+) carried/.exec(entry.message)?.[1])
    expect(named).toEqual(['5.6.7.8', '173.245.48.9'])
  })

  it('counts wrong keys from past the proxy by the connection, whatever each request writes', async () => {
    const kernel = await bootKernel({
      plugins: [shop],
      trustProxy: true,
      addressHeader: 'x-real-ip',
    })
    const statuses: number[] = []
    for (let n = 1; n <= 22; n++) {
      const response = await get(kernel, '5.6.7.8', {
        authorization: `Bearer otw_wrong${n}`,
        'x-real-ip': `4.3.2.${n}`,
      })
      statuses.push(response.status)
    }
    expect(statuses.slice(0, 20)).toEqual(Array(20).fill(401))
    expect(statuses.slice(20)).toEqual([429, 429])
  })

  it('takes a CDN’s word from the ranges it is told, and from this machine, and from nothing else', async () => {
    const kernel = await bootKernel({
      plugins: [shop],
      trustProxy: true,
      trustedProxies: ['173.245.48.0/20', '2400:cb00::/32'],
      addressHeader: 'cf-connecting-ip',
    })
    const admin = await signIn(kernel)
    const { key } = await kernel.apiKeys.create(admin.user, {
      name: 'Office',
      scopes: ['shop.orders:read'],
      allowedAddresses: ['1.2.3.9'],
    })
    const asOffice = { authorization: `Bearer ${key}`, 'cf-connecting-ip': '1.2.3.9' }
    expect((await get(kernel, '173.245.48.9', asOffice)).status).toBe(200)
    expect((await get(kernel, '2400:cb00::9', asOffice)).status).toBe(200)
    expect((await get(kernel, '127.0.0.1', asOffice)).status).toBe(200)
    // A private network is not the CDN once ranges are named.
    expect((await get(kernel, '10.0.0.5', asOffice)).status).toBe(403)
    expect((await get(kernel, '5.6.7.8', asOffice)).status).toBe(403)
  })

  it('takes the site’s own address from the proxy’s connections only', async () => {
    // X-Forwarded-Host decides where a page says it lives (its sitemap, its robots.txt): a
    // caller past the proxy doesn't name it.
    const kernel = await bootKernel({ plugins: [], trustProxy: true, addressHeader: 'x-real-ip' })
    const robots = (connection: string) =>
      fromConnection(connection, () =>
        kernel.robots(
          new Request(`${ORIGIN}/robots.txt`, {
            headers: { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' },
          }),
        ),
      )
    expect(await (await robots('127.0.0.1')).text()).toContain('https://evil.example')
    expect(await (await robots('5.6.7.8')).text()).not.toContain('evil.example')
  })

  it('notes a request through a unix socket as this machine’s', () => {
    watchClientAddresses()
    const started = channel('http.server.request.start')
    started.publish({
      request: {
        headers: {},
        socket: { remoteAddress: undefined, server: { address: () => '/run/site.sock' } },
      },
    })
    expect(readAddress(new Headers(), false).address).toBe('::1')
  })
})
