import { channel } from 'node:diagnostics_channel'
import type { User } from '@otwdesign/sdk'
import { describe, expect, it, vi } from 'vitest'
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
    // (Through a proxy beside the site: `CMS_TRUST_PROXY=1` takes this machine's word only.)
    const bare = arrive('127.0.0.1', {})
    expect(bare.untold).toEqual({
      address: '127.0.0.1',
      visitor: true,
      said: false,
      forwardedFor: false,
    })
    // Nothing of a proxy's on it: this machine's own, a script or a health check (round ten's
    // o2, finding 3).
    expect(bare.proxied).toEqual({
      address: '127.0.0.1',
      visitor: true,
      local: true,
      said: false,
      forwardedFor: false,
    })
    // Came with one: the proxy's word is at its end.
    const forwarded = arrive('::ffff:127.0.0.1', { 'x-forwarded-for': '6.6.6.6, 1.2.3.7' })
    expect(forwarded.untold).toMatchObject({ address: '127.0.0.1', forwardedFor: true })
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
    // What happened, never from where (round eight's m1, m2, m3).
    expect(said[0]!.message).toContain(
      'A request came from this machine or a private network carrying a proxy’s headers (x-real-ip)',
    )
    expect(said[0]!.message).not.toContain('10.0.0.5')
    expect(said[0]!.message).toContain(
      'set CMS_TRUST_PROXY=1 for one on this machine (nginx or Caddy beside the site), or to the addresses it connects from for one elsewhere',
    )
    expect(said[0]!.message).toContain('If nothing of yours is in front, nothing needs doing.')
    // A caller of the internet through 6to4 or Teredo, or from a range kept for another use,
    // is neither this machine nor a private network: nothing to say (round eight's m3,
    // finding 5, the site's twin).
    const far = memoryLogger()
    const elsewhere = await bootKernel({ plugins: [shop], logger: far })
    for (const caller of [
      '2002:c000:201::1',
      '2001:0:4136:e378:8000:63bf:3fff:fdd2',
      '198.18.0.1',
    ]) {
      await fromConnection(caller, () => get(elsewhere, null, { 'x-real-ip': '1.2.3.7' }))
    }
    expect(far.entries.filter((entry) => entry.message.includes('trusts no proxy'))).toEqual([])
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
        method: 'POST',
        path: '/note',
        handler: () => new Response(null, { status: 201 }),
      })
      cms.routes.action({ name: 'join', handler: () => ({ redirect: '/' }) })
      cms.routes.api({
        method: 'GET',
        path: '/limited',
        rateLimit: { limit: 2, windowSeconds: 3600 },
        handler: () => Response.json({ ok: true }),
      })
      // Asked twice for each request: a key's list, then a limit.
      cms.routes.api({
        method: 'GET',
        path: '/keyed-limited',
        scope: 'shop.orders:read',
        rateLimit: { limit: 20, windowSeconds: 3600 },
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

  it('takes its word from this machine only, and every other caller as itself', async () => {
    // A port reached past the proxy (a Docker port published to everyone, an environment
    // file carried to a server of one's own): the header is the caller's to write there
    // (round six's K2-2 and K2-3). A private network is no exception: a container engine
    // hands every caller of a published port to the site from its gateway (round eight's m2,
    // finding 1).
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
    // Through the proxy beside the site: the visitor it names.
    expect((await get(kernel, '127.0.0.1', { ...keyed, 'x-real-ip': '1.2.3.9' })).status).toBe(200)
    expect((await get(kernel, '::1', { ...keyed, 'x-real-ip': '1.2.3.9' })).status).toBe(200)
    // From anywhere else, naming the office: the caller's own address, refused. A private
    // network, an engine's gateway, 6to4 and Teredo included (round seven's l2, finding 3).
    for (const caller of [
      '10.0.0.5',
      '172.17.0.1',
      'fd00::5',
      '5.6.7.8',
      '2002:c000:201::1',
      '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    ]) {
      expect((await get(kernel, caller, { ...keyed, 'x-real-ip': '1.2.3.9' })).status, caller).toBe(
        403,
      )
    }
    // The office itself, straight: its own address, let in.
    expect((await get(kernel, '1.2.3.9', keyed)).status).toBe(200)
    // Counted as itself, whatever it writes each time.
    const stranger = (n: number) =>
      get(kernel, '5.6.7.8', { 'x-real-ip': `1.2.3.${n}` }, '/limited')
    expect([await stranger(1), await stranger(2), await stranger(3)].map((r) => r.status)).toEqual([
      200, 200, 429,
    ])
    // And said at once, from where never: an address a line names is one a stranger can make
    // it name, and its advice would lead to trusting the stranger (round eight's m1, m2, m3).
    const said = logger.entries.filter((entry) =>
      entry.message.includes(
        'from a connection the site takes no proxy’s word from carried x-real-ip',
      ),
    )
    expect(said).toHaveLength(1)
    expect(said[0]!.message).toMatch(/^A request from a connection/)
    expect(said[0]!.message).toContain('the site takes it from this machine only')
    expect(said[0]!.message).toContain('never an address read from a log')
    // Ten minutes on: how many, never from where, however many addresses sent them.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    try {
      for (let n = 0; n < 12; n++) {
        await get(kernel, '173.245.48.9', { 'x-real-ip': '1.2.3.4' }, '/limited')
      }
      vi.setSystemTime(Date.now() + 600_000)
      await get(kernel, '5.6.7.13', { 'x-real-ip': '1.2.3.4' }, '/limited')
    } finally {
      vi.useRealTimers()
    }
    const later = logger.entries.filter((entry) =>
      /^\d+ requests since \d{4}-\d\d-\d\d \d\d:\d\d UTC/.test(entry.message),
    )
    expect(later).toHaveLength(1)
    for (const entry of logger.entries.filter((each) => each.message.includes('no proxy’s word'))) {
      expect(entry.message).not.toMatch(/\b(5\.6\.7|173\.245|10\.0\.0|172\.17)\./)
    }
  })

  it('says a caller past the proxy where a key’s list is asked, with no limit anywhere', async () => {
    // A key route answers before any rate limit: the line was said only where one was asked
    // (round seven's l2, finding 2).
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
    await get(kernel, '5.6.7.8', { authorization: `Bearer ${key}`, 'x-real-ip': '1.2.3.9' })
    const said = logger.entries.filter((entry) =>
      entry.message.includes('takes no proxy’s word from'),
    )
    expect(said.map((entry) => entry.message)).toEqual([
      expect.stringContaining(
        'A request from a connection the site takes no proxy’s word from carried x-real-ip',
      ),
    ])
    expect(said[0]!.message).not.toContain('5.6.7.8')
    expect(said[0]!.message).toContain('this machine only')
  })

  it('takes no word from a connection nobody noted: its visitor is unknown', async () => {
    // A reset connection Node still hands over, Bun, a site whose instrumentation doesn't
    // call register(): nothing shows such a connection is the proxy's (round seven's l2,
    // finding 1). Named by its header it opened a key, filled others' limits and wrote the
    // request log.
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
    const unnoted = (headers: Record<string, string>, path = '/stock') =>
      kernel.handleApi(new Request(`${ORIGIN}/api/p/shop${path}`, { headers }))
    expect((await unnoted({ authorization: `Bearer ${key}`, 'x-real-ip': '1.2.3.9' })).status).toBe(
      403,
    )
    // Every such request is the one unknown visitor: one count, whatever each writes.
    const statuses = [] as number[]
    for (let n = 1; n <= 3; n++)
      statuses.push((await unnoted({ 'x-real-ip': `1.2.3.${n}` }, '/limited')).status)
    expect(statuses).toEqual([200, 200, 429])
    // And the log says why, with the way out that works: no header does.
    const said = logger.entries.map((entry) => entry.message).join('\n')
    expect(said).toContain('the connection’s own address isn’t known here')
    expect(said).toContain('Run the site on Node.js’s own server')
    // The office itself, through the proxy: let in.
    expect(
      (await get(kernel, '127.0.0.1', { authorization: `Bearer ${key}`, 'x-real-ip': '1.2.3.9' }))
        .status,
    ).toBe(200)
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

  it('takes a request from this machine that carries nothing of a proxy’s for this machine’s own', async () => {
    // A health check or a cron beside the site, under =1 with a header named: counted as "the
    // proxy", it was told to set CMS_ADDRESS_HEADER, which was set (round ten's o2, finding 3;
    // cms serve's twin rule is round nine's n3, finding 9).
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
    const nothing = { forwardedFor: false, forwardedHost: false, forwardedProto: false }
    const local = (headers: Record<string, string>, path: string) =>
      fromConnection(
        '127.0.0.1',
        () => kernel.handleApi(new Request(`${ORIGIN}/api/p/shop${path}`, { headers })),
        nothing,
      )
    expect((await local({}, '/limited')).status).toBe(200)
    expect((await local({ authorization: `Bearer ${key}` }, '/stock')).status).toBe(403)
    const lines = logger.entries.map((entry) => entry.message)
    expect(lines.filter((line) => line.includes('as the proxy'))).toEqual([])
    expect(lines.filter((line) => line.includes('CMS_ADDRESS_HEADER'))).toEqual([])
    expect(lines.join('\n')).toContain(
      'came from this machine carrying none of a proxy’s headers, taken for this machine’s own (a script or a health check), and a key’s list takes addresses of the internet only: such a caller uses a key without a list.',
    )
    expect(lines.join('\n')).toContain(
      'from this machine that carried none of a proxy’s headers was counted as this machine’s own',
    )
    // One that arrived with a proxy's word, though not the header named, is the proxy's: the
    // header it writes is another, and that is said.
    await fromConnection(
      '127.0.0.1',
      () =>
        kernel.handleApi(
          new Request(`${ORIGIN}/api/p/shop/limited`, {
            headers: { 'x-forwarded-for': '1.2.3.4' },
          }),
        ),
      { ...nothing, forwardedFor: true },
    )
    expect(
      logger.entries.filter((entry) => entry.message.includes('counted a request as the proxy')),
    ).toHaveLength(1)
  })

  /** A post to the site's own route, as a browser on `origin` sends it, from `connection`. */
  const postFrom = (
    kernel: Kernel,
    connection: string,
    headers: Record<string, string>,
    arrived: { forwardedFor?: boolean; forwardedHost?: boolean; forwardedProto?: boolean },
    url = 'http://shop.example/api/p/shop/note',
  ) =>
    fromConnection(
      connection,
      () => kernel.handleApi(new Request(url, { method: 'POST', headers })),
      { forwardedFor: false, forwardedHost: false, forwardedProto: false, ...arrived },
    )
  const refusedLines = (logger: ReturnType<typeof memoryLogger>) =>
    logger.entries
      .map((entry) => entry.message)
      .filter((line) => line.includes('refused as not from one of the site’s own pages'))

  it('speaks of a refused post only where an honest page behind an untold proxy would be refused', async () => {
    // Said of every refused post, the line's remedies were untrue for a stranger's page, a
    // script's post and a site with a Site address (round ten's o1, finding 1); it said
    // nothing for nginx's two-line block (o2, finding 4). Now: the post's Origin is the address
    // its forwarding headers describe, and the site, with no Site address, took another.
    const logger = memoryLogger()
    const kernel = await bootKernel({ plugins: [shop], logger })
    // nginx terminating TLS, writing X-Forwarded-Proto: the browser's page is https.
    const honest = { origin: 'https://shop.example', 'x-forwarded-proto': 'https' }
    expect((await postFrom(kernel, '127.0.0.1', honest, { forwardedProto: true })).status).toBe(403)
    expect(refusedLines(logger)).toEqual([
      'A post from the site’s own address, as the forwarding headers it came with describe it, was refused as not from one of the site’s own pages: the site has no Site address (SITE_URL), so it took its own from the connection, and it trusts no proxy, whose word would have said that address. If a proxy of yours is in front, every form posted through it is refused until you do one of two things: set CMS_TRUST_PROXY=1 for one on this machine (nginx or Caddy beside the site), or to the addresses it connects from for one elsewhere, and name the header it writes with CMS_ADDRESS_HEADER (see Hosting › Reverse proxy); or set SITE_URL to the site’s address.',
    ])
    // Counted after, naming no header of any one post (o1, finding 2).
    await postFrom(kernel, '127.0.0.1', { ...honest, via: '1.1 nginx' }, { forwardedProto: true })
    expect(refusedLines(logger)).toHaveLength(1)

    // Said nothing: a stranger's page, a script's post, the framework's own fill, a site
    // that knows its address, a caller from the internet.
    const quiet = memoryLogger()
    const other = await bootKernel({ plugins: [shop], logger: quiet })
    const cases: [Record<string, string>, Parameters<typeof postFrom>[3], string?][] = [
      [{ origin: 'https://evil.example', 'x-forwarded-proto': 'https' }, { forwardedProto: true }],
      [{ 'x-forwarded-proto': 'https', 'x-real-ip': '1.2.3.9' }, { forwardedProto: true }],
      [honest, {}],
      [{ origin: 'https://evil.example', 'x-forwarded-host': 'evil.example' }, {}],
    ]
    for (const [headers, arrived] of cases) await postFrom(other, '127.0.0.1', headers, arrived)
    expect((await postFrom(other, '5.6.7.8', honest, { forwardedProto: true })).status).toBe(403)
    expect(refusedLines(quiet)).toEqual([])
    const known = memoryLogger()
    const addressed = await bootKernel({
      plugins: [shop],
      logger: known,
      env: { SITE_URL: 'https://www.shop.example' },
    })
    expect((await postFrom(addressed, '127.0.0.1', honest, { forwardedProto: true })).status).toBe(
      403,
    )
    expect(refusedLines(known)).toEqual([])
  })

  it('counts a limit’s untold-proxy line and a refused post’s apart, and a count names no header', async () => {
    // One kind for both kept the second out for ten minutes (round ten's o1, N02); a count named
    // the headers of whichever request came last (o1, finding 2: N08).
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 17, 10, 0) })
    try {
      const logger = memoryLogger()
      const kernel = await bootKernel({ plugins: [shop], logger })
      const limited = (headers: Record<string, string>) =>
        fromConnection(
          '127.0.0.1',
          () => kernel.handleApi(new Request(`${ORIGIN}/api/p/shop/limited`, { headers })),
          { forwardedFor: false, forwardedHost: false, forwardedProto: false },
        )
      await limited({ 'x-real-ip': '1.2.3.9' })
      const honest = { origin: 'https://shop.example', 'x-forwarded-proto': 'https' }
      await postFrom(kernel, '127.0.0.1', honest, { forwardedProto: true })
      const lines = () => logger.entries.map((entry) => entry.message)
      expect(lines().filter((line) => line.includes('the site trusts no proxy'))).toHaveLength(1)
      expect(refusedLines(logger)).toHaveLength(1)
      expect(lines().find((line) => line.includes('the site trusts no proxy'))).toContain(
        'carrying a proxy’s headers (x-real-ip)',
      )
      await limited({ via: '1.1 nginx' })
      await limited({ 'cf-connecting-ip': '1.2.3.9' })
      vi.setSystemTime(Date.UTC(2026, 11, 17, 10, 10))
      await limited({ forwarded: 'for=1.2.3.9' })
      const counted = lines().filter((line) => line.startsWith('3 requests since'))
      expect(counted).toHaveLength(1)
      expect(counted[0]).toContain('carrying a proxy’s headers, and the site trusts no proxy')
      expect(counted[0]).not.toMatch(/via|cf-connecting-ip|forwarded\)/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes an X-Forwarded-Host or -Proto that arrived for a proxy’s word, and never the framework’s fill', async () => {
    // nginx's common two-line block writes Host and X-Forwarded-Proto and nothing else: the
    // limit's untold-proxy line saw no proxy, and under =1 such a request was this machine's
    // own (round ten's o2, finding 4; removals W1 and W2).
    for (const [arrived, header] of [
      [{ forwardedHost: true }, 'x-forwarded-host'],
      [{ forwardedProto: true }, 'x-forwarded-proto'],
    ] as const) {
      const untold = memoryLogger()
      const plain = await bootKernel({ plugins: [shop], logger: untold })
      const proxied = memoryLogger()
      const told = await bootKernel({
        plugins: [shop],
        trustProxy: true,
        addressHeader: 'x-real-ip',
        logger: proxied,
      })
      const headers = { 'x-forwarded-host': 'shop.example', 'x-forwarded-proto': 'https' }
      const nothing = { forwardedFor: false, forwardedHost: false, forwardedProto: false }
      for (const [kernel, note] of [
        [plain, { ...nothing, ...arrived }],
        [told, { ...nothing, ...arrived }],
      ] as const) {
        await fromConnection(
          '127.0.0.1',
          () => kernel.handleApi(new Request(`${ORIGIN}/api/p/shop/limited`, { headers })),
          note,
        )
      }
      expect(untold.entries.map((entry) => entry.message).join('\n'), header).toContain(
        `carrying a proxy’s headers (${header})`,
      )
      expect(proxied.entries.map((entry) => entry.message).join('\n'), header).toContain(
        'counted a request as the proxy',
      )
      // The framework's fill alone: nothing of a proxy's.
      const filled = memoryLogger()
      const again = await bootKernel({ plugins: [shop], logger: filled })
      await fromConnection(
        '127.0.0.1',
        () => again.handleApi(new Request(`${ORIGIN}/api/p/shop/limited`, { headers })),
        nothing,
      )
      expect(filled.entries.filter((entry) => entry.message.includes('trusts no proxy'))).toEqual(
        [],
      )
    }
  })

  it('speaks of a refused post past the proxy only for the address its headers describe', async () => {
    // A proxy of the operator's that connects from elsewhere and isn't listed: its word for the
    // site's address isn't taken, so the site's own page is refused.
    const logger = memoryLogger()
    const kernel = await bootKernel({
      plugins: [shop],
      trustProxy: true,
      addressHeader: 'x-real-ip',
      logger,
    })
    const headers = {
      origin: 'https://shop.example',
      'x-forwarded-host': 'shop.example',
      'x-forwarded-proto': 'https',
      'x-real-ip': '1.2.3.9',
    }
    // X-Forwarded-For alone describes no address: nothing to say of it.
    expect(
      (
        await postFrom(
          kernel,
          '5.6.7.8',
          { origin: 'https://shop.example', 'x-forwarded-for': '1.2.3.4' },
          { forwardedFor: true },
          'http://10.0.0.9:3000/api/p/shop/note',
        )
      ).status,
    ).toBe(403)
    expect(refusedLines(logger)).toEqual([])
    const arrived = { forwardedHost: true, forwardedProto: true }
    const url = 'http://10.0.0.9:3000/api/p/shop/note'
    expect((await postFrom(kernel, '5.6.7.8', headers, arrived, url)).status).toBe(403)
    expect(refusedLines(logger)).toEqual([
      expect.stringContaining(
        'and it came from a connection it takes no proxy’s word from (it takes it from this machine only). Set SITE_URL to the site’s address, which needs no proxy’s word.',
      ),
    ])
    expect(refusedLines(logger)[0]).not.toMatch(/x-forwarded|x-real-ip|5\.6\.7\.8/)
    // The framework's fill of the same headers is no proxy's word.
    const quiet = memoryLogger()
    const other = await bootKernel({
      plugins: [shop],
      trustProxy: true,
      addressHeader: 'x-real-ip',
      logger: quiet,
    })
    expect((await postFrom(other, '5.6.7.8', headers, {}, url)).status).toBe(403)
    // An X-Forwarded-Host the framework filled in that names the page's own host: still no
    // proxy's word (round eleven's removal R4).
    const plainPage = { origin: 'http://shop.example', 'x-forwarded-host': 'shop.example' }
    expect((await postFrom(other, '5.6.7.8', plainPage, {}, url)).status).toBe(403)
    expect(refusedLines(quiet)).toEqual([])
  })

  it('says a window’s count of refused posts when the window ends, naming none of them', async () => {
    // A burst that stopped was said only with the next post, however long after (round nine's
    // n3, 8b; round ten's o2, finding 5).
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'], now: Date.UTC(2026, 11, 17, 10, 0) })
    try {
      const logger = memoryLogger()
      const kernel = await bootKernel({ plugins: [shop], logger })
      const honest = { origin: 'https://shop.example', 'x-forwarded-proto': 'https' }
      for (let n = 0; n < 5; n++) {
        await postFrom(kernel, '127.0.0.1', honest, { forwardedProto: true })
      }
      expect(refusedLines(logger)).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(600_000)
      expect(refusedLines(logger)).toHaveLength(2)
      expect(refusedLines(logger)[1]).toMatch(
        /^4 posts since 2026-12-17 10:00 UTC from the site’s own address, as the forwarding headers they came with describe it, were refused as not from one of the site’s own pages/,
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('says why a post from a connection nobody noted is refused, and what puts it right', async () => {
    // A runtime that notes no connection (Bun's), or a site whose instrumentation doesn't
    // call register(): no proxy's word is taken for the site's own address, and every form
    // fails. Core's forms have no rate limit, so this line is the only one (round eight's m3).
    const logger = memoryLogger()
    const kernel = await bootKernel({
      plugins: [shop],
      trustProxy: true,
      addressHeader: 'x-real-ip',
      logger,
    })
    const post = () =>
      kernel.handleApi(
        new Request('http://10.0.0.9:3000/api/p/shop/note', {
          method: 'POST',
          headers: {
            origin: 'https://shop.example',
            'x-forwarded-host': 'shop.example',
            'x-forwarded-proto': 'https',
            'x-real-ip': '1.2.3.9',
          },
        }),
      )
    expect((await post()).status).toBe(403)
    expect((await post()).status).toBe(403)
    const said = logger.entries.filter((entry) =>
      entry.message.includes('refused as not from one of the site’s own pages'),
    )
    expect(said).toHaveLength(1)
    expect(said[0]!.message).toContain('the connection’s own address isn’t known here')
    expect(said[0]!.message).toContain('as Bun’s doesn’t')
    expect(said[0]!.message).toContain(
      'Set SITE_URL to the site’s address, or run the site on Node.js’s own server',
    )
    // Not said as a request counted with the proxy: it was counted as nobody.
    expect(
      logger.entries.filter((entry) => entry.message.includes('counted a request as the proxy')),
    ).toEqual([])
    // Asked by a limit, the same: counted as nobody, never "as the proxy" (the limit's line
    // is for a request from the proxy that came without the header).
    await kernel.handleApi(new Request(`${ORIGIN}/api/p/shop/limited`, { headers: {} }))
    expect(logger.entries.filter((entry) => entry.message.includes('as the proxy'))).toEqual([])
  })

  it('counts a request past the proxy once, though a key’s list and a limit both ask of it', async () => {
    // Counted twice, one request a window was said as two (round nine's n1, finding 5: S01,
    // round eight's C08, the survivor named the round before).
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    try {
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
      const ask = (from: string) =>
        get(
          kernel,
          from,
          { authorization: `Bearer ${key}`, 'x-real-ip': '1.2.3.9' },
          '/keyed-limited',
        )
      await ask('5.6.7.8')
      vi.setSystemTime(Date.now() + 600_000)
      await ask('5.6.7.9')
      const lines = logger.entries
        .filter((entry) => entry.message.includes('takes no proxy’s word from carried'))
        .map((entry) => entry.message)
      expect(lines).toHaveLength(2)
      // One request since the first line: said as a first, not as two.
      expect(lines[1]).toMatch(/^A request from a connection/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('says a caller past the proxy by X-Forwarded-For only where the request arrived with one', async () => {
    // The framework fills X-Forwarded-For in on every request that came without one: that
    // is no caller's word, and nothing to say (round eight's m3, finding 7).
    const logger = memoryLogger()
    const kernel = await bootKernel({
      plugins: [shop],
      trustProxy: true,
      addressHeader: 'x-forwarded-for',
      logger,
    })
    const arrive = (forwardedFor: boolean, sent: string) =>
      fromConnection(
        '5.6.7.8',
        () =>
          kernel.handleApi(
            new Request(`${ORIGIN}/api/p/shop/limited`, { headers: { 'x-forwarded-for': sent } }),
          ),
        { forwardedFor },
      )
    const pastProxy = () =>
      logger.entries.filter((entry) => entry.message.includes('takes no proxy’s word from carried'))
    // Came without: the header is the framework's fill, the connection's own address.
    await arrive(false, '5.6.7.8')
    expect(pastProxy()).toEqual([])
    // Came with one: a caller's word, past the proxy.
    await arrive(true, '1.2.3.9')
    expect(pastProxy()).toHaveLength(1)
    expect(pastProxy()[0]!.message).toContain('carried x-forwarded-for')
  })

  it('says why a post from an unlisted proxy on the internet is refused as another site’s', async () => {
    // A CDN in front with nothing of the operator's between, CMS_TRUST_PROXY=1 and no Site
    // address: its word for the site's address isn't taken, so the page is another site's.
    // Core's forms have no rate limit: the line is said where the post is refused (round
    // seven's l1 F2).
    const post = (kernel: Kernel, connection: string) =>
      fromConnection(connection, () =>
        kernel.handleApi(
          new Request('http://10.0.0.9:3000/api/p/shop/note', {
            method: 'POST',
            headers: {
              origin: 'https://shop.example',
              'x-forwarded-host': 'shop.example',
              'x-forwarded-proto': 'https',
              'x-real-ip': '1.2.3.9',
            },
          }),
        ),
      )
    const logger = memoryLogger()
    const told = await bootKernel({
      plugins: [shop],
      trustProxy: true,
      addressHeader: 'x-real-ip',
      logger,
    })
    expect((await post(told, '127.0.0.1')).status).toBe(201)
    // Refused for what it is, from the proxy whose word is taken: another site's page, and
    // nothing to say of the proxy (round eight's m1, finding 4: C03).
    const foreign = await fromConnection('127.0.0.1', () =>
      told.handleApi(
        new Request('http://10.0.0.9:3000/api/p/shop/note', {
          method: 'POST',
          headers: {
            origin: 'https://evil.example',
            'x-forwarded-host': 'shop.example',
            'x-forwarded-proto': 'https',
          },
        }),
      ),
    )
    expect(foreign.status).toBe(403)
    // From past the proxy, carrying no proxy's word: a page of another site, posted straight
    // to the port. Nothing a proxy could put right (C04).
    const straight = await fromConnection('5.6.7.8', () =>
      told.handleApi(
        new Request('http://10.0.0.9:3000/api/p/shop/note', {
          method: 'POST',
          headers: { origin: 'https://evil.example' },
        }),
      ),
    )
    expect(straight.status).toBe(403)
    expect(
      logger.entries.filter((entry) =>
        entry.message.includes('refused as not from one of the site’s own pages'),
      ),
    ).toEqual([])
    expect((await post(told, '173.245.48.9')).status).toBe(403)
    const said = logger.entries.filter((entry) =>
      entry.message.includes('refused as not from one of the site’s own pages'),
    )
    expect(said).toHaveLength(1)
    expect(said[0]!.message).toContain(
      'A post from the site’s own address, as the forwarding headers it came with describe it, was refused as not from one of the site’s own pages',
    )
    expect(said[0]!.message).toContain('Set SITE_URL to the site’s address')
    expect(said[0]!.message).toContain(
      'list the addresses and ranges it connects from in CMS_TRUST_PROXY',
    )
    // From where, never: the CDN's address is the operator's to take from its provider.
    expect(said[0]!.message).not.toContain('173.245.48.9')
    // A form, as core's are: said for it too (a site of its own, so it is the first).
    const formLogger = memoryLogger()
    const formSite = await bootKernel({
      plugins: [shop],
      trustProxy: true,
      addressHeader: 'x-real-ip',
      logger: formLogger,
    })
    const form = await fromConnection('2400:cb00::9', () =>
      formSite.handleApi(
        new Request('http://10.0.0.9:3000/api/p/shop/actions/join', {
          method: 'POST',
          headers: {
            origin: 'https://shop.example',
            'content-type': 'application/x-www-form-urlencoded',
            'sec-fetch-dest': 'document',
            'x-forwarded-host': 'shop.example',
            'x-forwarded-proto': 'https',
          },
          body: '',
        }),
      ),
    )
    expect(form.status).toBe(403)
    expect(
      formLogger.entries.filter((entry) =>
        entry.message.includes('refused as not from one of the site’s own pages'),
      ),
    ).toHaveLength(1)
    // A form posted with no Origin at all passes the door and is refused by the action's own
    // handler: nothing tells whose page it was, so nothing is said of a proxy (round ten's o1,
    // finding 1: the line's remedies can't help a post that names no page).
    const bare = await bootKernel({
      plugins: [shop],
      trustProxy: true,
      addressHeader: 'x-real-ip',
      logger: formLogger,
    })
    const noOrigin = await fromConnection('2400:cb00::10', () =>
      bare.handleApi(
        new Request('http://10.0.0.9:3000/api/p/shop/actions/join', {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'sec-fetch-dest': 'document',
            'x-forwarded-host': 'shop.example',
            'x-forwarded-proto': 'https',
          },
          body: '',
        }),
      ),
    )
    expect(noOrigin.status).toBe(403)
    expect(
      formLogger.entries.filter((entry) =>
        entry.message.includes('refused as not from one of the site’s own pages'),
      ),
    ).toHaveLength(1)
    // Listed by its range, the CDN's word is taken, and nothing is said.
    const listed = memoryLogger()
    const ranged = await bootKernel({
      plugins: [shop],
      trustProxy: true,
      trustedProxies: ['173.245.48.0/20'],
      addressHeader: 'x-real-ip',
      logger: listed,
    })
    expect((await post(ranged, '173.245.48.9')).status).toBe(201)
    expect(listed.entries.filter((entry) => entry.message.includes('was refused'))).toEqual([])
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
    // Nor from a request nobody noted: nothing shows it is the proxy's.
    const unnoted = kernel.robots(
      new Request(`${ORIGIN}/robots.txt`, {
        headers: { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' },
      }),
    )
    expect(await unnoted.text()).not.toContain('evil.example')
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
