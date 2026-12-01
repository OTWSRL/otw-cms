import {
  ActionError,
  defineAdmin,
  type PluginContext,
  type SiteActionInput,
  type SiteActionResult,
} from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import { fromConnection } from '../src/client-address'
import { readSiteCookie, siteCookie } from '../src/site-cookies'
import { bootKernel, formPost, memoryLogger, ORIGIN, plugin, redirectOf, signIn } from './helpers'

const HTTPS = 'https://shop.example'

/** A shop whose "add" form does what the test says, and remembers what it was handed. */
async function shop(
  options: {
    act?: (input: SiteActionInput) => SiteActionResult | void | Promise<SiteActionResult | void>
    https?: boolean
    maxBytes?: number
  } = {},
) {
  const seen: {
    input?: SiteActionInput
    runs: number
    cms?: PluginContext
    cart?: string | null
  } = { runs: 0 }
  const logger = memoryLogger()
  const definition = plugin('shop', {
    setup(cms) {
      seen.cms = cms
      cms.routes.action({
        name: 'add',
        rateLimit: { limit: 3, windowSeconds: 3600 },
        ...(options.maxBytes ? { maxBytes: options.maxBytes } : {}),
        handler: async (input) => {
          seen.runs++
          seen.input = input
          return options.act?.(input)
        },
      })
      cms.routes.page({
        name: 'cart',
        path: '/cart',
        load: (context) => {
          seen.cart = context.cookies.site('shop_cart') ?? null
          return {}
        },
        component: () => null,
      })
    },
  })
  const kernel = await bootKernel({
    plugins: [definition],
    logger,
    ...(options.https ? { settings: { 'site.url': HTTPS } as never } : {}),
  })
  const origin = options.https ? HTTPS : ORIGIN
  const post = (
    fields: Record<string, string> = {},
    headers: Record<string, string> = {},
    address = '203.0.113.7',
  ) =>
    fromConnection(address, () =>
      kernel.handleApi(formPost('/api/p/shop/actions/add', fields, { origin, ...headers })),
    )
  return { kernel, seen, logger, post, origin }
}

describe('a form on a site page', () => {
  it('posts to its action signed out, and is sent on with a message and cookies', async () => {
    const { kernel, seen, post } = await shop({
      act: () => ({
        redirect: '/cart',
        notice: 'Added to your cart.',
        cookies: [
          { name: 'shop_cart', value: 'abc-123', maxAgeSeconds: 3600 },
          { name: 'shop_items', value: '1', maxAgeSeconds: 3600, httpOnly: false },
        ],
      }),
    })
    expect(seen.cms!.routes.actionUrl('add')).toBe('/api/p/shop/actions/add')
    const response = await post({ product: '42', quantity: '2' })
    expect(redirectOf(kernel, response)).toEqual({
      status: 303,
      path: '/cart',
      flash: { kind: 'notice', message: 'Added to your cart.' },
    })
    expect(response.headers.getSetCookie()).toEqual([
      'shop_cart=abc-123; Path=/; Max-Age=3600; SameSite=Lax; HttpOnly',
      'shop_items=1; Path=/; Max-Age=3600; SameSite=Lax',
    ])
    expect(seen.input!.user).toBeNull()
    expect(seen.input!.form.get('product')).toBe('42')
    expect(seen.input!.origin).toBe(ORIGIN)
  })

  it('knows who is signed in, when someone is', async () => {
    const { kernel, seen, post } = await shop()
    const { user, cookie } = await signIn(kernel, 'customer')
    await post({}, { cookie })
    expect(seen.input!.user?.id).toBe(user.id)
  })

  it('goes back to the page the form was on, or home when the browser doesn’t say', async () => {
    const { kernel, post } = await shop()
    expect(
      redirectOf(kernel, await post({}, { referer: `${ORIGIN}/product/chair?x=1` })).path,
    ).toBe('/product/chair?x=1')
    expect(redirectOf(kernel, await post()).path).toBe('/')
    // Another site's page isn't somewhere to go back to.
    expect(redirectOf(kernel, await post({}, { referer: 'https://evil.example/x' })).path).toBe('/')
  })

  it('is never sent off the site', async () => {
    for (const redirect of ['https://evil.example', '//evil.example', '/\\evil.example', 'cart']) {
      const { kernel, post } = await shop({ act: () => ({ redirect }) })
      expect(redirectOf(kernel, await post()).path).toBe('/')
    }
  })

  it('takes a message back to the form when the action refuses', async () => {
    const { kernel, post } = await shop({
      act: () => {
        throw new ActionError('That is out of stock.')
      },
    })
    expect(redirectOf(kernel, await post({}, { referer: `${ORIGIN}/product/chair` }))).toEqual({
      status: 303,
      path: '/product/chair',
      flash: { kind: 'error', message: 'That is out of stock.' },
    })
  })

  it('says nothing of what went wrong when the action breaks, and logs it', async () => {
    const { kernel, post, logger } = await shop({
      act: () => {
        throw new Error('connection string postgres://secret')
      },
    })
    const response = await post()
    expect(redirectOf(kernel, response).flash).toEqual({
      kind: 'error',
      message: 'Something went wrong. Please try again.',
    })
    expect(response.headers.getSetCookie()).toEqual([])
    expect(logger.entries.some((entry) => entry.message === 'Site action failed')).toBe(true)
  })

  it('is refused from another site, without an Origin, or when it isn’t a form', async () => {
    const { post, seen, kernel } = await shop()
    expect((await post({}, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await post({}, { origin: 'null' })).status).toBe(403)
    const bare = new Request(`${ORIGIN}/api/p/shop/actions/add`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'a=1',
    })
    expect((await kernel.handleApi(bare)).status).toBe(403)
    expect((await post({}, { 'content-type': 'application/json' })).status).toBe(415)
    expect(seen.runs).toBe(0)
  })
})

describe('a site action’s limits', () => {
  it('turns a visitor away past its rate limit, before the action runs', async () => {
    const { kernel, post, seen } = await shop()
    for (let n = 0; n < 3; n++) await post()
    const refused = await post({}, { referer: `${ORIGIN}/product/chair` })
    const sent = redirectOf(kernel, refused)
    expect(sent).toMatchObject({ status: 303, path: '/product/chair', flash: { kind: 'error' } })
    // How long depends on where in the hour the test runs.
    expect(sent.flash!.message).toMatch(
      /^Too many attempts\. Try again in (a minute|\d+ minutes)\.$/,
    )
    expect(seen.runs).toBe(3)
    // Another visitor is counted on their own.
    await post({}, {}, '203.0.113.8')
    expect(seen.runs).toBe(4)
  })

  it('doesn’t count posts another site made for the visitor', async () => {
    const { post, seen } = await shop()
    for (let n = 0; n < 6; n++) await post({}, { origin: 'https://evil.example' })
    await post()
    expect(seen.runs).toBe(1)
  })

  it('reads a form no longer than it takes: 64 kB unless it says', async () => {
    const { kernel, post, seen } = await shop()
    const long = await post({ note: 'x'.repeat(70_000) })
    expect(redirectOf(kernel, long).flash).toEqual({
      kind: 'error',
      message: 'That is more than this form takes.',
    })
    expect(seen.runs).toBe(0)
    await post({ note: 'x'.repeat(60_000) })
    expect(seen.runs).toBe(1)
  })

  it('stops reading at the limit whatever length the request declares', async () => {
    const { kernel, seen } = await shop({ maxBytes: 1_000 })
    let sent = 0
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 500
        controller.enqueue(new TextEncoder().encode('a'.repeat(500)))
      },
    })
    const response = await kernel.handleApi(
      new Request(`${ORIGIN}/api/p/shop/actions/add`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
        body: endless,
        duplex: 'half',
      } as RequestInit),
    )
    expect(redirectOf(kernel, response).flash?.message).toBe('That is more than this form takes.')
    expect(seen.runs).toBe(0)
    // It read a little past the limit and no further: the stream never ends.
    expect(sent).toBeLessThan(5_000)
  })

  it('refuses a size or a limit that isn’t one when the plugin sets up', async () => {
    const broken = (action: object) =>
      bootKernel({
        plugins: [
          plugin('shop', {
            setup(cms) {
              cms.routes.action({ name: 'add', handler: () => {}, ...action })
            },
          }),
        ],
      })
    await expect(broken({ maxBytes: 5_000_000 })).rejects.toThrow('up to 1 MB')
    await expect(broken({ maxBytes: 0 })).rejects.toThrow('up to 1 MB')
    await expect(broken({ rateLimit: { limit: 5 } })).rejects.toThrow('needs a rate limit like')
    await expect(broken({ name: 'Not A Name' })).rejects.toThrow()
  })

  it('can’t share a name with one of the plugin’s admin actions', async () => {
    const definition = plugin('shop', {
      setup(cms) {
        cms.routes.action({ name: 'save', handler: () => {} })
      },
    })
    const admin = defineAdmin(definition, (cms) => {
      cms.admin.action({ name: 'save', capability: 'core.manage_plugins', handler: () => {} })
    })
    await expect(bootKernel({ plugins: [definition], admin: [admin] })).rejects.toThrow()
  })
})

describe('core’s own forms for visitors who aren’t signed in', () => {
  it('aren’t read past 64 kB either', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const response = await kernel.handleApi(
      formPost(kernel.actionUrl('core', 'account-sign-in'), {
        email: 'ann@example.com',
        password: 'x'.repeat(200_000),
      }),
    )
    expect(redirectOf(kernel, response).flash).toEqual({
      kind: 'error',
      message: 'That is more than this form takes.',
    })
  })
})

describe('a plugin’s cookies', () => {
  it('are kept under __Host- on a site served over https', async () => {
    const { post } = await shop({
      https: true,
      act: () => ({ cookies: [{ name: 'shop_cart', value: 'abc', maxAgeSeconds: 60 }] }),
    })
    expect((await post()).headers.getSetCookie()).toEqual([
      '__Host-shop_cart=abc; Path=/; Max-Age=60; SameSite=Lax; HttpOnly; Secure',
    ])
  })

  it('are read back by their plain name, and over https only from under __Host-', async () => {
    const plain = await shop()
    await plain.post({}, { cookie: 'shop_cart=mine; __Host-shop_cart=other' })
    expect(plain.seen.input!.cookies.site('shop_cart')).toBe('mine')
    expect(plain.seen.input!.cookies.get('__Host-shop_cart')).toBe('other')

    const secure = await shop({ https: true })
    // The plain one is what a sibling site of the same domain could have planted.
    await secure.post({}, { cookie: 'shop_cart=planted' })
    expect(secure.seen.input!.cookies.site('shop_cart')).toBeUndefined()
    await secure.post({}, { cookie: 'shop_cart=planted; __Host-shop_cart=mine' })
    expect(secure.seen.input!.cookies.site('shop_cart')).toBe('mine')
    expect(secure.seen.input!.cookies.get('shop_cart')).toBe('planted')
  })

  it('reach a page the same way', async () => {
    const facts = (cookies: Record<string, string>, headers: Record<string, string> = {}) => ({
      request: async () => ({
        cookie: (name: string) => cookies[name],
        headers: new Headers(headers),
      }),
    })
    const plain = await shop()
    await plain.kernel.resolvePage('/cart', {}, facts({ shop_cart: 'mine' }))
    expect(plain.seen.cart).toBe('mine')
    const secure = await shop({ https: true })
    await secure.kernel.resolvePage('/cart', {}, facts({ shop_cart: 'planted' }))
    expect(secure.seen.cart).toBeNull()
    await secure.kernel.resolvePage('/cart', {}, facts({ '__Host-shop_cart': 'mine' }))
    expect(secure.seen.cart).toBe('mine')
  })

  it('are written and read by an API route with cms.routes.cookie()', async () => {
    const { seen } = await shop({ https: true })
    const { routes } = seen.cms!
    const request = new Request(`${HTTPS}/api/p/shop/x`, {
      headers: { cookie: '__Host-shop_cart=mine; shop_other=planted' },
    })
    expect(routes.cookie({ name: 'shop_cart', value: 'v', maxAgeSeconds: 0 }, request)).toBe(
      '__Host-shop_cart=v; Path=/; Max-Age=0; SameSite=Lax; HttpOnly; Secure',
    )
    expect(routes.readCookie(request, 'shop_cart')).toBe('mine')
    expect(routes.readCookie(request, 'shop_other')).toBeUndefined()
    expect(routes.readCookie(request, 'shop_missing')).toBeUndefined()
  })

  it.each([
    [{ name: 'cart', value: 'v', maxAgeSeconds: 60 }, 'with "shop_" in front'],
    [{ name: 'cms_session', value: 'v', maxAgeSeconds: 60 }, 'with "shop_" in front'],
    [{ name: '__Host-shop_cart', value: 'v', maxAgeSeconds: 60 }, 'with "shop_" in front'],
    [{ name: 'shop_a b', value: 'v', maxAgeSeconds: 60 }, 'with "shop_" in front'],
    [{ name: 'shop_a=b', value: 'v', maxAgeSeconds: 60 }, 'with "shop_" in front'],
    [{ name: `shop_${'x'.repeat(70)}`, value: 'v', maxAgeSeconds: 60 }, 'with "shop_" in front'],
    [
      { name: 'shop_cart', value: 'a; Domain=evil.example', maxAgeSeconds: 60 },
      'encode anything else',
    ],
    [
      { name: 'shop_cart', value: 'a\r\nSet-Cookie: x=y', maxAgeSeconds: 60 },
      'encode anything else',
    ],
    [{ name: 'shop_cart', value: 'x'.repeat(3000), maxAgeSeconds: 60 }, 'encode anything else'],
    [{ name: 'shop_cart', value: 5, maxAgeSeconds: 60 }, 'encode anything else'],
    [{ name: 'shop_cart', value: 'v' }, 'needs maxAgeSeconds'],
    [{ name: 'shop_cart', value: 'v', maxAgeSeconds: -1 }, 'needs maxAgeSeconds'],
    [{ name: 'shop_cart', value: 'v', maxAgeSeconds: 1.5 }, 'needs maxAgeSeconds'],
    [{ name: 'shop_cart', value: 'v', maxAgeSeconds: 400 * 86_400 + 1 }, 'needs maxAgeSeconds'],
    [
      { name: 'shop_cart', value: 'v', maxAgeSeconds: 60, httpOnly: 'no' },
      'httpOnly as true or false',
    ],
    [null, 'with "shop_" in front'],
  ])('refuse %j', (cookie, message) => {
    expect(() => siteCookie('shop', cookie as never, false)).toThrow(message)
  })

  it('never set a cookie an action got wrong: the visitor hears nothing of it', async () => {
    const { kernel, post, logger } = await shop({
      act: () => ({
        cookies: [
          { name: 'shop_cart', value: 'fine', maxAgeSeconds: 60 },
          { name: 'cms_session', value: 'stolen', maxAgeSeconds: 60 },
        ],
      }),
    })
    const response = await post()
    expect(response.headers.getSetCookie()).toEqual([])
    expect(redirectOf(kernel, response).flash?.kind).toBe('error')
    expect(logger.entries.some((entry) => entry.message === 'Site action failed')).toBe(true)
  })

  it('read nothing for a name that isn’t a cookie’s', () => {
    const get = (name: string) => ({ shop_cart: 'v', '': 'empty' })[name]
    expect(readSiteCookie(get, 'shop_cart', false)).toBe('v')
    expect(readSiteCookie(get, '', false)).toBeUndefined()
    expect(readSiteCookie(get, 'shop cart', false)).toBeUndefined()
    expect(readSiteCookie(get, 5 as never, false)).toBeUndefined()
  })
})
