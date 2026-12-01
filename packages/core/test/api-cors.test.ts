import { HttpError, type RouteCors } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import { isBareOrigin } from '../src/core-plugin'
import type { Kernel } from '../src/kernel'
import { bootKernel, ORIGIN, plugin, signIn } from './helpers'

declare module '@otwdesign/sdk' {
  interface Capabilities {
    'shop.view_orders': true
  }
  interface Scopes {
    'shop.orders:read': true
  }
}

const FRONT = 'https://front.example'
const STRANGER = 'https://stranger.example'

/** A shop whose catalogue any site may read, whose cart listed sites may use, and the rest. */
function shop(calls: string[] = []) {
  return plugin('shop', {
    setup(cms) {
      cms.auth.capability('shop.view_orders', { label: 'View orders' })
      cms.auth.scope('shop.orders:read', { label: 'Read orders', capability: 'shop.view_orders' })
      const seen = async (
        request: Request,
        context: { user(): Promise<{ email: string } | null> },
      ) => ({
        user: (await context.user())?.email ?? null,
        cookie: request.headers.get('cookie'),
        token: request.headers.get('shop-cart-token'),
      })
      cms.routes.api({
        method: 'GET',
        path: '/catalogue',
        cors: { origins: 'any' },
        handler: async (request, context) => {
          calls.push('catalogue')
          return Response.json(await seen(request, context), {
            headers: { vary: 'Accept-Language' },
          })
        },
      })
      cms.routes.api({
        method: 'POST',
        path: '/cart',
        cors: { origins: 'listed', headers: ['Shop-Cart-Token'], expose: ['Shop-Cart-Token'] },
        rateLimit: { limit: 3, windowSeconds: 60 },
        handler: async (request, context) => {
          calls.push('cart')
          if (new URL(request.url).searchParams.has('bad')) throw new HttpError(400, 'No')
          return Response.json(await seen(request, context), {
            headers: { 'shop-cart-token': 'next-token', vary: 'Accept-Encoding' },
          })
        },
      })
      cms.routes.api({
        method: 'GET',
        path: '/orders',
        scope: 'shop.orders:read',
        cors: { origins: 'any' },
        handler: async (request, context) => Response.json(await seen(request, context)),
      })
      for (const method of ['GET', 'POST'] as const) {
        cms.routes.api({
          method,
          path: '/plain',
          handler: async (request, context) => {
            calls.push(`plain ${method}`)
            return Response.json(await seen(request, context))
          },
        })
      }
    },
  })
}

async function site(calls: string[] = []) {
  const kernel = await bootKernel({
    plugins: [shop(calls)],
    settings: { 'api.origins': `${FRONT}\nhttps://second.example` },
  })
  return { kernel, admin: await signIn(kernel) }
}

const call = (kernel: Kernel, method: string, path: string, headers: Record<string, string> = {}) =>
  kernel.handleApi(
    new Request(`${ORIGIN}/api/p/shop${path}`, {
      method,
      headers,
      body: method === 'POST' ? '{}' : undefined,
    }),
  )

const preflight = (kernel: Kernel, path: string, origin: string, method: string) =>
  call(kernel, 'OPTIONS', path, { origin, 'access-control-request-method': method })

describe('a browser asking first (preflight)', () => {
  it('is told a listed site may post, with which headers, for ten minutes', async () => {
    const calls: string[] = []
    const { kernel } = await site(calls)
    const response = await preflight(kernel, '/cart', FRONT, 'POST')
    expect(response.status).toBe(204)
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'access-control-allow-origin': FRONT,
      'access-control-allow-methods': 'POST',
      'access-control-allow-headers': 'content-type, authorization, shop-cart-token',
      'access-control-expose-headers': 'shop-cart-token',
      'access-control-max-age': '600',
      vary: 'Origin',
    })
    expect(response.headers.has('access-control-allow-credentials')).toBe(false)
    // Asking runs nothing.
    expect(calls).toEqual([])
  })

  it('refuses a site that isn’t listed, a route that lets no site in, and a method it hasn’t', async () => {
    const { kernel } = await site()
    for (const [path, origin, method] of [
      ['/cart', STRANGER, 'POST'],
      ['/cart', `${FRONT}.evil.example`, 'POST'],
      ['/cart', 'null', 'POST'],
      ['/plain', FRONT, 'POST'],
      ['/cart', FRONT, 'DELETE'],
      ['/catalogue', FRONT, 'POST'],
    ] as const) {
      const response = await preflight(kernel, path, origin, method)
      expect(response.status, `${path} ${origin} ${method}`).toBe(403)
      expect(response.headers.has('access-control-allow-origin')).toBe(false)
    }
    expect((await preflight(kernel, '/nothing', FRONT, 'GET')).status).toBe(404)
  })

  it('lets any site read what any site may, and says which methods a path has when just asked', async () => {
    const { kernel } = await site()
    const response = await preflight(kernel, '/catalogue', STRANGER, 'GET')
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(response.headers.has('vary')).toBe(false)
    const plain = await call(kernel, 'OPTIONS', '/plain')
    expect(plain.status).toBe(204)
    expect(plain.headers.get('allow')).toBe('GET, POST, OPTIONS')
  })
})

describe('a request from another site’s page', () => {
  it('is let in where the route says, answered so its page can read it, and comes as a stranger', async () => {
    const { kernel, admin } = await site()
    const response = await call(kernel, 'POST', '/cart', {
      origin: FRONT,
      cookie: `${admin.cookie}; shop_cart=abc`,
      'shop-cart-token': 'my-token',
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe(FRONT)
    expect(response.headers.get('access-control-expose-headers')).toBe('shop-cart-token')
    // The route's own Vary stays, beside the one that keeps sites' answers apart.
    expect(response.headers.get('vary')).toBe('Accept-Encoding, Origin')
    expect(response.headers.get('shop-cart-token')).toBe('next-token')
    // Signed in on the site, with a cart cookie: neither reaches the handler from elsewhere.
    expect(await response.json()).toEqual({ user: null, cookie: null, token: 'my-token' })
  })

  it('is refused before the handler when its site isn’t listed', async () => {
    const calls: string[] = []
    const { kernel } = await site(calls)
    for (const origin of [STRANGER, 'null', `${FRONT}:8443`, 'http://front.example']) {
      const response = await call(kernel, 'POST', '/cart', { origin })
      expect(response.status, origin).toBe(403)
      expect(response.headers.has('access-control-allow-origin')).toBe(false)
    }
    expect(calls).toEqual([])
  })

  it('reads what any site may without a cookie, and keeps the route’s own Vary', async () => {
    const { kernel, admin } = await site()
    const response = await call(kernel, 'GET', '/catalogue', {
      origin: STRANGER,
      cookie: admin.cookie,
    })
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(response.headers.get('vary')).toBe('Accept-Language')
    expect(await response.json()).toEqual({ user: null, cookie: null, token: null })
  })

  it('can read a refusal too: an error and a limit are answered with the same headers', async () => {
    const { kernel } = await site()
    const bad = await call(kernel, 'POST', '/cart?bad', { origin: FRONT })
    expect(bad.status).toBe(400)
    expect(bad.headers.get('access-control-allow-origin')).toBe(FRONT)
    let last = bad
    for (let n = 0; n < 4 && last.status !== 429; n++) {
      last = await call(kernel, 'POST', '/cart', { origin: FRONT })
    }
    expect(last.status).toBe(429)
    expect(last.headers.get('access-control-allow-origin')).toBe(FRONT)
    expect(last.headers.get('retry-after')).toBeTruthy()
  })

  it('is its key’s owner when it sends an API key, cookie or no cookie', async () => {
    const { kernel, admin } = await site()
    const { key } = await kernel.apiKeys.create(admin.user, {
      name: 'Report',
      scopes: ['shop.orders:read'],
    })
    const response = await call(kernel, 'GET', '/orders', {
      origin: STRANGER,
      authorization: `Bearer ${key}`,
    })
    expect(await response.json()).toMatchObject({ user: admin.user.email, cookie: null })
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
  })
})

describe('the site’s own address, for links', () => {
  const linker = plugin('linker', {
    setup(cms) {
      cms.routes.api({
        method: 'POST',
        path: '/link',
        cors: { origins: 'any' },
        handler: (_request, context) => Response.json({ origin: context.origin }),
      })
    },
  })
  const link = async (kernel: Kernel, headers: Record<string, string>) =>
    (
      (await (
        await kernel.handleApi(
          new Request(`${ORIGIN}/api/p/linker/link`, { method: 'POST', headers, body: '{}' }),
        )
      ).json()) as { origin: string }
    ).origin

  it('is the address the request came to, never the other site’s Origin', async () => {
    const kernel = await bootKernel({ plugins: [linker] })
    expect(await link(kernel, {})).toBe(ORIGIN)
    expect(await link(kernel, { origin: ORIGIN })).toBe(ORIGIN)
    expect(await link(kernel, { origin: STRANGER })).toBe(ORIGIN)
    // Nor a header anyone can write, unless the site says it sits behind a proxy.
    expect(await link(kernel, { 'x-forwarded-host': 'evil.example' })).toBe(ORIGIN)
  })

  it('is the Site address in Settings, when there is one', async () => {
    const kernel = await bootKernel({
      plugins: [linker],
      settings: { 'site.url': 'https://shop.example' },
    })
    expect(await link(kernel, { origin: STRANGER })).toBe('https://shop.example')
  })
})

describe('everything else stays as it was', () => {
  it('a request from the site itself keeps its cookies and gets no CORS headers', async () => {
    const { kernel, admin } = await site()
    const response = await call(kernel, 'POST', '/cart', { origin: ORIGIN, cookie: admin.cookie })
    expect(response.headers.has('access-control-allow-origin')).toBe(false)
    expect(await response.json()).toMatchObject({ user: admin.user.email, cookie: admin.cookie })
    const read = await call(kernel, 'GET', '/catalogue', { cookie: admin.cookie })
    expect(read.headers.has('access-control-allow-origin')).toBe(false)
    expect(await read.json()).toMatchObject({ user: admin.user.email })
  })

  it('a route without cors refuses another site’s post and tells its page nothing', async () => {
    const calls: string[] = []
    const { kernel, admin } = await site(calls)
    expect((await call(kernel, 'POST', '/plain', { origin: FRONT })).status).toBe(403)
    expect(calls).toEqual([])
    // A read is answered as it always was, with nothing that lets the other page see it.
    const read = await call(kernel, 'GET', '/plain', { origin: FRONT, cookie: admin.cookie })
    expect(read.status).toBe(200)
    expect(read.headers.has('access-control-allow-origin')).toBe(false)
  })
})

describe('HEAD', () => {
  it('is GET without the body', async () => {
    const { kernel } = await site()
    const head = await call(kernel, 'HEAD', '/catalogue', { origin: STRANGER })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toContain('application/json')
    expect(head.headers.get('access-control-allow-origin')).toBe('*')
    expect(await head.text()).toBe('')
    expect((await call(kernel, 'HEAD', '/cart')).status).toBe(405)
    expect((await call(kernel, 'HEAD', '/nothing')).status).toBe(404)
  })
})

describe('declaring cors', () => {
  const boot = (cors: unknown) =>
    bootKernel({
      plugins: [
        plugin('shop', {
          setup(cms) {
            cms.routes.api({
              method: 'GET',
              path: '/x',
              cors: cors as RouteCors,
              handler: () => Response.json({}),
            })
          },
        }),
      ],
    })

  it('takes "any" or "listed", and header names a page may send and read', async () => {
    await boot({ origins: 'listed', headers: ['X-Token'], expose: ['X-Total'] })
    for (const cors of [
      true,
      {},
      { origins: '*' },
      { origins: ['https://front.example'] },
      { origins: 'any', headers: 'x-token' },
      { origins: 'any', headers: ['Cookie'] },
      { origins: 'any', headers: ['x token'] },
      { origins: 'any', expose: ['Set-Cookie'] },
      { origins: 'any', headers: Array.from({ length: 11 }, (_, n) => `x-${n}`) },
    ]) {
      await expect(boot(cors), JSON.stringify(cors)).rejects.toThrow(/cors/)
    }
  })

  it('lists sites by their address alone, as a browser names them', () => {
    for (const good of ['https://shop.example', 'http://localhost:3000', 'https://a.b:8443']) {
      expect(isBareOrigin(good), good).toBe(true)
    }
    for (const bad of [
      'https://shop.example/',
      'https://shop.example/path',
      'shop.example',
      'https://SHOP.example',
      'ftp://shop.example',
      '*',
      'null',
      '',
    ]) {
      expect(isBareOrigin(bad), bad).toBe(false)
    }
  })
})
