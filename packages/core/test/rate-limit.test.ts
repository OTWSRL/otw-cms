import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import {
  clientAddress,
  clientKey,
  fromConnection,
  watchClientAddresses,
} from '../src/client-address'
import { createKernel } from '../src/kernel'
import { checkedRateLimit, createRateLimiter } from '../src/rate-limit'
import { bootKernel, createDb, memoryLogger, ORIGIN, plugin } from './helpers'

const MINUTE = { limit: 3, windowSeconds: 60 }

async function limiter(start = Date.UTC(2026, 11, 1, 12, 0, 30)) {
  const db = createDb()
  await bootKernel({ db, plugins: [] })
  const clock = { now: start }
  return {
    db,
    clock,
    limits: createRateLimiter(
      () => db,
      () => clock.now,
    ),
  }
}

const count = async (db: ReturnType<typeof createDb>) =>
  (
    (await db.execute(sql`SELECT count(*)::int AS n FROM cms_rate_limits`)) as unknown as {
      rows: { n: number }[]
    }
  ).rows[0]!.n

describe('the rate limiter', () => {
  it('lets through as many as the limit in a window, and says when to come back', async () => {
    const { limits } = await limiter()
    for (let n = 0; n < 3; n++) {
      expect(await limits.take('shop coupons', '203.0.113.7', MINUTE)).toEqual({
        allowed: true,
        retryAfterSeconds: 30,
      })
    }
    expect(await limits.take('shop coupons', '203.0.113.7', MINUTE)).toEqual({
      allowed: false,
      retryAfterSeconds: 30,
    })
  })

  it('counts each visitor and each thing on its own', async () => {
    const { limits } = await limiter()
    for (let n = 0; n < 4; n++) await limits.take('shop coupons', '203.0.113.7', MINUTE)
    expect((await limits.take('shop coupons', '203.0.113.8', MINUTE)).allowed).toBe(true)
    expect((await limits.take('shop search', '203.0.113.7', MINUTE)).allowed).toBe(true)
    expect((await limits.take('shop coupons', '203.0.113.7', MINUTE)).allowed).toBe(false)
  })

  it('starts again with the next window, in the row it had', async () => {
    const { limits, clock, db } = await limiter()
    for (let n = 0; n < 5; n++) await limits.take('a', 'x', MINUTE)
    expect((await limits.take('a', 'x', MINUTE)).allowed).toBe(false)
    clock.now += 30_000
    expect(await limits.take('a', 'x', MINUTE)).toEqual({ allowed: true, retryAfterSeconds: 60 })
    expect(await count(db)).toBe(1)
  })

  it('counts every one of a crowd that arrives at once', async () => {
    const { limits } = await limiter()
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => limits.take('a', 'x', MINUTE)),
    )
    expect(answers.filter((answer) => answer.allowed)).toHaveLength(3)
  })

  it('agrees across servers: the count is the database’s', async () => {
    const { db, clock, limits } = await limiter()
    const other = createRateLimiter(
      () => db,
      () => clock.now,
    )
    await limits.take('a', 'x', MINUTE)
    await other.take('a', 'x', MINUTE)
    await limits.take('a', 'x', MINUTE)
    expect((await other.take('a', 'x', MINUTE)).allowed).toBe(false)
    expect((await limits.take('a', 'x', MINUTE)).allowed).toBe(false)
  })

  it('turns away someone over the limit without asking the database again', async () => {
    const { db, clock } = await limiter()
    let queries = 0
    const counting = new Proxy(db, {
      get(target, property, receiver) {
        if (property === 'execute') queries++
        return Reflect.get(target, property, receiver) as unknown
      },
    })
    const limits = createRateLimiter(
      () => counting,
      () => clock.now,
    )
    for (let n = 0; n < 4; n++) await limits.take('a', 'x', MINUTE)
    expect(queries).toBe(4)
    for (let n = 0; n < 50; n++) expect((await limits.take('a', 'x', MINUTE)).allowed).toBe(false)
    expect(queries).toBe(4)
    // And asks again once the window is over.
    clock.now += 60_000
    expect((await limits.take('a', 'x', MINUTE)).allowed).toBe(true)
    expect(queries).toBe(5)
  })

  it('keeps no address: a count is found by a hash of what it counts', async () => {
    const { limits, db } = await limiter()
    await limits.take('shop coupons', '203.0.113.7', MINUTE)
    const rows = (
      (await db.execute(
        sql`SELECT row_to_json(r)::text AS row FROM cms_rate_limits r`,
      )) as unknown as {
        rows: { row: string }[]
      }
    ).rows
    expect(rows).toHaveLength(1)
    expect(rows[0]!.row).not.toContain('203.0.113.7')
    expect(rows[0]!.row).toMatch(/"key":"[0-9a-f]{64}"/)
  })

  it('takes text of any kind for what it counts', async () => {
    const { limits, db } = await limiter()
    for (const who of ["'; DROP TABLE cms_rate_limits; --", '', 'x'.repeat(100_000), '\u0000']) {
      expect((await limits.take('a', who, MINUTE)).allowed).toBe(true)
    }
    // "a\nb" by "c" isn't "a" by "b\nc": the two parts can't be made to run together.
    for (let n = 0; n < 3; n++) await limits.take('a', 'b\nc', MINUTE)
    expect((await limits.take('a\nb', 'c', MINUTE)).allowed).toBe(true)
    expect(await count(db)).toBeGreaterThan(4)
  })

  it('sweeps the counts whose window is over, and only those', async () => {
    const { limits, db, clock } = await limiter(Date.now())
    await limits.take('now', 'x', MINUTE)
    clock.now -= 3_600_000
    await limits.take('an hour ago', 'x', MINUTE)
    expect(await count(db)).toBe(2)
    await limits.sweep()
    expect(await count(db)).toBe(1)
  })

  it.each([
    undefined,
    null,
    5,
    {},
    { limit: 0, windowSeconds: 60 },
    { limit: 1.5, windowSeconds: 60 },
    { limit: 5, windowSeconds: 0 },
    { limit: 5, windowSeconds: 86_401 },
    { limit: '5', windowSeconds: 60 },
    { limit: 5 },
  ])('refuses %j as a limit', (limit) => {
    expect(() => checkedRateLimit(limit, 'A route')).toThrow('A route needs a rate limit like')
  })
})

describe('who a request is counted as', () => {
  const headers = (values: Record<string, string> = {}) => new Headers(values)

  it('is the connection’s address, whatever the headers say, unless a proxy is trusted', () => {
    const spoofed = headers({ 'x-forwarded-for': '198.51.100.9', 'x-real-ip': '198.51.100.9' })
    expect(fromConnection('203.0.113.7', () => clientAddress(spoofed, false))).toBe('203.0.113.7')
    expect(fromConnection('::ffff:203.0.113.7', () => clientAddress(headers(), false))).toBe(
      '203.0.113.7',
    )
    expect(clientAddress(spoofed, false)).toBeNull()
  })

  it('is the connection’s too behind a trusted proxy that names no header: none is believed', () => {
    // A proxy writes X-Forwarded-For or X-Real-IP and passes the other on as the visitor wrote
    // it; Next.js fills X-Forwarded-For in itself; a tunnel in front of the proxy writes
    // neither. Nothing here can tell which header was the proxy's word, and each rule that
    // tried (1.24.0, 1.24.1, 1.25.0) ended by believing one a visitor wrote, or nobody. So
    // without a name every visitor is counted as the proxy, which the site says at start.
    const viaProxy = (values: Record<string, string>) =>
      fromConnection('10.0.0.1', () => clientAddress(headers(values), true))
    const cases: Record<string, string>[] = [
      {},
      { 'x-real-ip': '203.0.113.7' },
      { 'x-forwarded-for': '198.51.100.9, 203.0.113.7' },
      { 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '6.6.6.6, 203.0.113.7' },
      // As Next.js fills it in behind a proxy that writes X-Real-IP alone.
      { 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '10.0.0.1' },
      { 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '10.0.0.1' },
      { 'x-forwarded-for': 'nonsense' },
    ]
    for (const sent of cases) expect(viaProxy(sent), JSON.stringify(sent)).toBe('10.0.0.1')
  })

  it('believes the one header the operator names, and no other', () => {
    const named = (header: string, values: Record<string, string>) =>
      fromConnection('10.0.0.1', () => clientAddress(headers(values), true, header))
    // The proxy writes X-Real-IP: whatever a visitor puts in X-Forwarded-For says nothing.
    expect(named('x-real-ip', { 'x-real-ip': '198.51.100.2', 'x-forwarded-for': '9.9.2.1' })).toBe(
      '198.51.100.2',
    )
    // The proxy adds to X-Forwarded-For: a visitor's X-Real-IP says nothing.
    expect(
      named('x-forwarded-for', {
        'x-real-ip': '9.9.3.1',
        'x-forwarded-for': '6.6.6.6, 198.51.100.2',
      }),
    ).toBe('198.51.100.2')
    // A header of a platform's own.
    expect(
      named('cf-connecting-ip', {
        'cf-connecting-ip': '203.0.113.7',
        'x-real-ip': '9.9.9.9',
        'x-forwarded-for': '8.8.8.8',
      }),
    ).toBe('203.0.113.7')
    // Named and not sent: the request didn't come by the proxy. The others are still not read.
    expect(
      named('cf-connecting-ip', { 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '8.8.8.8' }),
    ).toBe('10.0.0.1')
  })

  it('takes nothing longer than an address for one', () => {
    const named = (header: string, value: string) =>
      fromConnection('10.0.0.1', () => clientAddress(headers({ [header]: value }), true, header))
    // Node takes an IPv6 address with a zone of any length for an address; a proxy's header
    // has no use for one, and what is believed here is kept in logs.
    expect(named('x-real-ip', `fe80::1%${'a'.repeat(15_000)}`)).toBe('10.0.0.1')
    expect(named('x-real-ip', 'fe80::1%eth0')).toBe('10.0.0.1')
    expect(named('x-forwarded-for', `6.6.6.6, fe80::1%${'a'.repeat(600)}`)).toBe('10.0.0.1')
    // The longest an address is written.
    expect(named('x-real-ip', 'ffff:ffff:ffff:ffff:ffff:ffff:255.255.255.255')).toBe(
      'ffff:ffff:ffff:ffff:ffff:ffff:255.255.255.255',
    )
  })

  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:db8:1:2::1', '2001:db8:1:2::/64'],
    ['2001:0db8:0001:0002:ffff:ffff:ffff:ffff', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['fe80::1', 'fe80:0:0:0::/64'],
    [null, 'unknown'],
  ])('counts %s as %s', (address, key) => {
    expect(clientKey(address)).toBe(key)
  })

  it('counts every address of one IPv6 network as one visitor', () => {
    const keys = new Set(
      Array.from({ length: 50 }, (_, n) => clientKey(`2001:db8:aa:bb:${n.toString(16)}::${n + 1}`)),
    )
    expect(keys.size).toBe(1)
  })
})

describe('an API route with a rate limit', () => {
  async function boot(
    options: {
      addressFromProxy?: boolean
      addressHeader?: string
      addressNoticesSaid?: boolean
    } = {},
  ) {
    const logger = memoryLogger()
    let handled = 0
    const kernel = await createKernel({
      db: createDb(),
      logger,
      strict: true,
      ...options,
      plugins: [
        plugin('shop', {
          setup(cms) {
            cms.routes.api({
              method: 'POST',
              path: '/coupons',
              rateLimit: { limit: 2, windowSeconds: 3600 },
              handler: () => {
                handled++
                return Response.json({ ok: true })
              },
            })
            cms.routes.api({
              method: 'GET',
              path: '/coupons',
              rateLimit: { limit: 2, windowSeconds: 3600 },
              handler: () => Response.json({ ok: true }),
            })
            cms.routes.api({
              method: 'GET',
              path: '/free',
              handler: () => Response.json({ ok: true }),
            })
          },
        }),
      ],
    })
    const post = (address: string | null, headers: Record<string, string> = {}) => {
      const send = () =>
        kernel.handleApi(
          new Request(`${ORIGIN}/api/p/shop/coupons`, {
            method: 'POST',
            headers: { origin: ORIGIN, ...headers },
            body: 'x'.repeat(100),
          }),
        )
      return address === null ? send() : fromConnection(address, send)
    }
    return { kernel, logger, post, handled: () => handled }
  }

  it('answers 429 with Retry-After past the limit, before the handler runs', async () => {
    const { post, handled } = await boot()
    expect((await post('203.0.113.7')).status).toBe(200)
    expect((await post('203.0.113.7')).status).toBe(200)
    const refused = await post('203.0.113.7')
    expect(refused.status).toBe(429)
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await refused.json()).toEqual({ error: 'Too many requests. Try again later.' })
    expect(handled()).toBe(2)
  })

  it('counts each visitor on their own, and each route', async () => {
    const { post, kernel } = await boot()
    for (let n = 0; n < 3; n++) await post('203.0.113.7')
    expect((await post('203.0.113.8')).status).toBe(200)
    const get = () =>
      fromConnection('203.0.113.7', () =>
        kernel.handleApi(new Request(`${ORIGIN}/api/p/shop/coupons`)),
      )
    expect((await get()).status).toBe(200)
  })

  it('isn’t talked out of its count by a header a visitor wrote', async () => {
    const { post } = await boot()
    for (let n = 0; n < 2; n++) await post('203.0.113.7', { 'x-forwarded-for': `198.51.100.${n}` })
    expect((await post('203.0.113.7', { 'x-forwarded-for': '198.51.100.99' })).status).toBe(429)
    expect((await post('203.0.113.7', { 'x-real-ip': '198.51.100.99' })).status).toBe(429)
  })

  it('counts every visitor as the proxy where the site trusts one and names no header, and says so', async () => {
    const { post, logger } = await boot({ addressFromProxy: true })
    const said = () => logger.entries.filter((entry) => entry.level === 'error')
    // At start, before any request.
    expect(said()).toHaveLength(1)
    expect(said()[0]!.message).toContain('CMS_ADDRESS_HEADER names no header')
    // Whatever each visitor's headers say, the proxy's connection is what is counted.
    await post('10.0.0.1', { 'x-real-ip': '203.0.113.7' })
    await post('10.0.0.1', { 'x-forwarded-for': '203.0.113.8' })
    expect((await post('10.0.0.1', { 'x-real-ip': '203.0.113.9' })).status).toBe(429)
    // And once more, at the first limit that is asked.
    expect(said()).toHaveLength(2)
    expect(said()[1]!.message).toContain('counting every visitor as the proxy')
    await post('10.0.0.1', { 'x-real-ip': '203.0.113.10' })
    expect(said()).toHaveLength(2)
  })

  it('leaves the start’s line to the site that already said it, and still speaks at the first limit', async () => {
    // A site says it when its server starts, before any request; its kernels, one for each
    // of its route bundles, don't say it three times more.
    const { post, logger } = await boot({ addressFromProxy: true, addressNoticesSaid: true })
    const said = () => logger.entries.filter((entry) => entry.level === 'error')
    expect(said()).toHaveLength(0)
    await post('10.0.0.1', { 'x-real-ip': '203.0.113.7' })
    expect(said().map((entry) => entry.message)).toEqual([
      expect.stringContaining('counting every visitor as the proxy'),
    ])
  })

  it('says so when the header it names isn’t on a request, and counts that request as the proxy', async () => {
    // The operator named X-Real-IP and the proxy writes X-Forwarded-For alone: every visitor
    // is the proxy, and one who writes the named header themselves is believed. Only the
    // operator can put that right, so the log tells them, a line a minute at most.
    const { post, logger } = await boot({ addressFromProxy: true, addressHeader: 'x-real-ip' })
    const said = () => logger.entries.filter((entry) => entry.level === 'error')
    expect(said()).toHaveLength(0)
    await post('10.0.0.1', { 'x-forwarded-for': '203.0.113.7' })
    expect(said().map((entry) => entry.message)).toEqual([
      expect.stringContaining('the header CMS_ADDRESS_HEADER names (x-real-ip) held no address'),
    ])
    await post('10.0.0.1', { 'x-forwarded-for': '203.0.113.8' })
    expect((await post('10.0.0.1', { 'x-forwarded-for': '203.0.113.9' })).status).toBe(429)
    expect(said()).toHaveLength(1)
    // A request that carries the header is the visitor it names, and says nothing.
    expect((await post('10.0.0.1', { 'x-real-ip': '203.0.113.9' })).status).toBe(200)
    expect(said()).toHaveLength(1)
  })

  it('reads no header where the site trusts no proxy, whatever names one, and says so at boot', async () => {
    const { post, logger } = await boot({ addressHeader: 'x-real-ip' })
    expect(
      logger.entries.filter((entry) => entry.level === 'error').map((entry) => entry.message),
    ).toEqual([expect.stringContaining('the site trusts no proxy, so that header is not read')])
    // Counted by the connection: a fresh header each time is still the same visitor.
    for (let n = 0; n < 2; n++) await post('203.0.113.7', { 'x-real-ip': `198.51.100.${n}` })
    expect((await post('203.0.113.7', { 'x-real-ip': '198.51.100.99' })).status).toBe(429)
  })

  it('counts by what the proxy says in the header the site names', async () => {
    const { post } = await boot({ addressFromProxy: true, addressHeader: 'x-forwarded-for' })
    for (let n = 0; n < 2; n++) await post('10.0.0.1', { 'x-forwarded-for': '203.0.113.7' })
    expect((await post('10.0.0.1', { 'x-forwarded-for': '203.0.113.7' })).status).toBe(429)
    expect((await post('10.0.0.1', { 'x-forwarded-for': '203.0.113.8' })).status).toBe(200)
    // The visitor's own entry comes first and counts for nothing.
    expect(
      (await post('10.0.0.1', { 'x-forwarded-for': '198.51.100.1, 203.0.113.7' })).status,
    ).toBe(429)
  })

  it('doesn’t count a post another site made for the visitor', async () => {
    const { post } = await boot()
    for (let n = 0; n < 5; n++) {
      expect((await post('203.0.113.7', { origin: 'https://evil.example' })).status).toBe(403)
    }
    expect((await post('203.0.113.7')).status).toBe(200)
  })

  it('counts everyone as one where nothing says who they are, and says so in the log', async () => {
    const { post, logger } = await boot()
    await post(null)
    await post(null)
    expect((await post(null)).status).toBe(429)
    const said = logger.entries.filter((entry) => entry.level === 'error')
    expect(said).toHaveLength(1)
    expect(said[0]!.message).toContain('CMS_TRUST_PROXY')
    // A visitor whose address is known isn't caught in it.
    expect((await post('203.0.113.7')).status).toBe(200)
  })

  it('leaves routes without a limit alone', async () => {
    const { kernel } = await boot()
    for (let n = 0; n < 10; n++) {
      const response = await kernel.handleApi(new Request(`${ORIGIN}/api/p/shop/free`))
      expect(response.status).toBe(200)
    }
  })

  it('refuses a limit that isn’t one when the plugin sets up', async () => {
    await expect(
      createKernel({
        db: createDb(),
        logger: memoryLogger(),
        strict: true,
        plugins: [
          plugin('shop', {
            setup(cms) {
              cms.routes.api({
                method: 'GET',
                path: '/x',
                rateLimit: { limit: 0, windowSeconds: 60 },
                handler: () => Response.json({}),
              })
            },
          }),
        ],
      }),
    ).rejects.toThrow('needs a rate limit like')
  })
})

describe('on a real server', () => {
  it('counts a visitor by the connection Node says their request arrived on', async () => {
    watchClientAddresses()
    const logger = memoryLogger()
    const seen: (string | null)[] = []
    const kernel = await createKernel({
      db: createDb(),
      logger,
      strict: true,
      plugins: [
        plugin('shop', {
          setup(cms) {
            cms.routes.api({
              method: 'GET',
              path: '/twice',
              rateLimit: { limit: 2, windowSeconds: 3600 },
              handler: (request) => {
                seen.push(clientAddress(request.headers, false))
                return Response.json({ ok: true })
              },
            })
          },
        }),
      ],
    })
    // As a server hands a request on: nothing of the connection is passed along by hand.
    const server = createServer((incoming, outgoing) => {
      const headers = new Headers()
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (typeof value === 'string') headers.set(name, value)
      }
      void kernel
        .handleApi(new Request(`http://127.0.0.1${incoming.url}`, { headers }))
        .then(async (response) => {
          outgoing.writeHead(response.status, Object.fromEntries(response.headers))
          outgoing.end(await response.text())
        })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as AddressInfo
      const get = (headers: Record<string, string> = {}) =>
        fetch(`http://127.0.0.1:${port}/api/p/shop/twice`, { headers }).then((r) => r.status)
      expect(await get()).toBe(200)
      expect(await get({ 'x-forwarded-for': '198.51.100.9' })).toBe(200)
      expect(await get({ 'x-real-ip': '198.51.100.9' })).toBe(429)
      expect(seen).toEqual(['127.0.0.1', '127.0.0.1'])
      expect(logger.entries.filter((entry) => entry.level === 'error')).toEqual([])
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })
})
