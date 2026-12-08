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

describe('a form and its API twin', () => {
  it('share one count when they are named as one thing to count', async () => {
    // A coupon may be guessed through the cart's form and through the API: two doors to one
    // guess. Counted apart, the limit is doubled for whoever uses both.
    const shop = plugin('shop', {
      setup(cms) {
        const guesses = { limit: 3, windowSeconds: 3600, counted: 'coupon-guess' }
        cms.routes.action({ name: 'coupon', rateLimit: guesses, handler: async () => ({}) })
        cms.routes.api({
          method: 'POST',
          path: '/coupons',
          rateLimit: guesses,
          handler: () => Response.json({ ok: true }),
        })
        // Another thing, counted on its own though the numbers are the same.
        cms.routes.api({
          method: 'POST',
          path: '/other',
          rateLimit: { limit: 3, windowSeconds: 3600 },
          handler: () => Response.json({ ok: true }),
        })
      },
    })
    const kernel = await bootKernel({ plugins: [shop] })
    const from = <T>(run: () => T) => fromConnection('203.0.113.7', run)
    const byForm = () =>
      from(() => kernel.handleApi(formPost('/api/p/shop/actions/coupon', {}, { origin: ORIGIN })))
    const byApi = (path = '/coupons') =>
      from(() =>
        kernel.handleApi(
          new Request(`${ORIGIN}/api/p/shop${path}`, {
            method: 'POST',
            headers: { origin: ORIGIN },
          }),
        ),
      )
    expect((await byForm()).status).toBe(303)
    expect((await byApi()).status).toBe(200)
    expect((await byApi()).status).toBe(200)
    // Three between them: the fourth is refused at either door.
    expect((await byApi()).status).toBe(429)
    const refused = await byForm()
    expect(
      kernel.readFlash(
        new URL(refused.headers.get('location')!, ORIGIN).searchParams.get('flash') ?? undefined,
      ),
    ).toMatchObject({ kind: 'error' })
    // What isn't named with them has its own count.
    expect((await byApi('/other')).status).toBe(200)
  })

  it('refuses a name for the count that isn’t one', async () => {
    const broken = (counted: unknown) =>
      bootKernel({
        strict: true,
        plugins: [
          plugin('shop', {
            setup(cms) {
              cms.routes.action({
                name: 'x',
                rateLimit: { limit: 1, windowSeconds: 60, counted } as never,
                handler: async () => ({}),
              })
            },
          }),
        ],
      })
    for (const name of ['', 'Two Words', 'a/b', 7, 'x'.repeat(65)]) {
      await expect(broken(name), String(name)).rejects.toThrow(
        'names what its rate limit counts with something that isn’t a name. Use one like "coupon-guess"',
      )
    }
  })
})

describe('what a handler counts for itself', () => {
  // A route's limit counts every request alike. Some things are worth counting only when the
  // request turns out to be one of them: an order placed with a method that takes no money.
  const shop = () =>
    plugin('shop', {
      setup(cms) {
        const unpaid = { limit: 2, windowSeconds: 86_400 }
        cms.routes.action({
          name: 'order',
          handler: async ({ form, counted }) => {
            if (form.get('pay') !== 'later') return { notice: 'Paid.' }
            const answer = await counted('unpaid-orders', unpaid)
            if (!answer.allowed) throw new ActionError(`Wait ${answer.retryAfterSeconds} seconds.`)
            return { notice: 'Placed.' }
          },
        })
        cms.routes.api({
          method: 'POST',
          path: '/orders',
          handler: async (request, context) => {
            const later = new URL(request.url).searchParams.get('pay') === 'later'
            const answer = later ? await context.counted('unpaid-orders', unpaid) : null
            return Response.json(answer ?? { allowed: true }, {
              status: answer && !answer.allowed ? 429 : 200,
            })
          },
        })
        // The same name as a door's limit: one count between them.
        cms.routes.api({
          method: 'POST',
          path: '/doors',
          rateLimit: { limit: 2, windowSeconds: 86_400, counted: 'unpaid-orders' },
          handler: () => Response.json({ ok: true }),
        })
        // Counted first, and given back when it then doesn't happen.
        cms.routes.api({
          method: 'POST',
          path: '/tries',
          handler: async (request, context) => {
            const answer = await context.counted('tries', unpaid)
            if (!answer.allowed) return Response.json(answer, { status: 429 })
            if (new URL(request.url).searchParams.get('fails') === 'yes') {
              await context.counted('tries', unpaid, 'give-back')
              return Response.json({ error: 'It was refused for another reason' }, { status: 400 })
            }
            return Response.json({ ok: true })
          },
        })
        // Given back with nothing counted: a plugin's mistake, which must cost nobody.
        cms.routes.api({
          method: 'POST',
          path: '/back',
          handler: async (_request, context) =>
            Response.json(await context.counted('tries', unpaid, 'give-back')),
        })
        cms.routes.api({
          method: 'POST',
          path: '/broken',
          handler: async (request, context) =>
            Response.json(
              new URL(request.url).searchParams.has('how')
                ? await context.counted('tries', unpaid, 'peek' as never)
                : await context.counted('Not A Name', unpaid),
            ),
        })
      },
    })
  const byApi = (
    kernel: Awaited<ReturnType<typeof bootKernel>>,
    path: string,
    from = '203.0.113.7',
  ) =>
    fromConnection(from, () =>
      kernel.handleApi(
        new Request(`${ORIGIN}/api/p/shop${path}`, { method: 'POST', headers: { origin: ORIGIN } }),
      ),
    )

  it('is counted by the visitor, only when the handler says so, across both doors', async () => {
    const kernel = await bootKernel({ plugins: [shop()] })
    const byForm = (pay: string) =>
      fromConnection('203.0.113.7', () =>
        kernel.handleApi(formPost('/api/p/shop/actions/order', { pay }, { origin: ORIGIN })),
      )
    const flash = async (response: Response) =>
      kernel.readFlash(
        new URL(response.headers.get('location')!, ORIGIN).searchParams.get('flash') ?? undefined,
      )
    // What isn't one of them is never counted, however often.
    for (let paid = 0; paid < 5; paid += 1) {
      expect(await flash(await byForm('now'))).toMatchObject({ message: 'Paid.' })
      expect((await byApi(kernel, '/orders')).status).toBe(200)
    }
    expect(await flash(await byForm('later'))).toMatchObject({ message: 'Placed.' })
    const second = await byApi(kernel, '/orders?pay=later')
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ allowed: true, retryAfterSeconds: expect.any(Number) })
    // Two between the doors: the third is over, at either, and says how long to wait.
    const third = await byApi(kernel, '/orders?pay=later')
    expect(third.status).toBe(429)
    const answer = (await third.json()) as { allowed: boolean; retryAfterSeconds: number }
    expect(answer.allowed).toBe(false)
    expect(answer.retryAfterSeconds).toBeGreaterThanOrEqual(1)
    expect(answer.retryAfterSeconds).toBeLessThanOrEqual(86_400)
    expect(await flash(await byForm('later'))).toMatchObject({
      kind: 'error',
      message: expect.stringMatching(/^Wait \d+ seconds\.$/),
    })
    // What isn't one of them still goes through, and so does another visitor.
    expect(await flash(await byForm('now'))).toMatchObject({ message: 'Paid.' })
    expect((await byApi(kernel, '/orders?pay=later', '203.0.113.8')).status).toBe(200)
  })

  it('shares its count with a door’s limit of the same name', async () => {
    const kernel = await bootKernel({ plugins: [shop()] })
    expect((await byApi(kernel, '/doors')).status).toBe(200)
    expect((await byApi(kernel, '/orders?pay=later')).status).toBe(200)
    expect((await byApi(kernel, '/doors')).status).toBe(429)
    expect((await byApi(kernel, '/orders?pay=later')).status).toBe(429)
  })

  it('gives back what was counted and then didn’t happen', async () => {
    const kernel = await bootKernel({ plugins: [shop()] })
    // However often it fails, nothing of the allowance is spent.
    for (let failed = 0; failed < 6; failed += 1) {
      expect((await byApi(kernel, '/tries?fails=yes')).status).toBe(400)
    }
    expect((await byApi(kernel, '/tries')).status).toBe(200)
    expect((await byApi(kernel, '/tries?fails=yes')).status).toBe(400)
    expect((await byApi(kernel, '/tries')).status).toBe(200)
    expect((await byApi(kernel, '/tries')).status).toBe(429)
    // Over the limit, nothing is given back by failing: there was nothing to give.
    expect((await byApi(kernel, '/tries?fails=yes')).status).toBe(429)
  })

  it('never gives back below nothing, nor from another visitor’s count', async () => {
    const kernel = await bootKernel({ plugins: [shop()] })
    const one = (path: string) => byApi(kernel, path, '203.0.113.9')
    const other = (path: string) => byApi(kernel, path, '203.0.113.10')
    // The other visitor has spent their allowance.
    expect((await other('/tries')).status).toBe(200)
    expect((await other('/tries')).status).toBe(200)
    // Given back with none counted, before anything was ever counted and after a count came
    // back to nothing: the whole allowance is left, and no more.
    expect((await one('/back')).status).toBe(200)
    expect((await one('/tries?fails=yes')).status).toBe(400)
    for (let back = 0; back < 3; back += 1) expect((await one('/back')).status).toBe(200)
    expect((await one('/tries')).status).toBe(200)
    expect((await one('/tries')).status).toBe(200)
    expect((await one('/tries')).status).toBe(429)
    // And nothing of it was the other visitor's: they are still over.
    expect((await other('/tries')).status).toBe(429)
  })

  it('lets a visitor who was over back in once enough was given back', async () => {
    const kernel = await bootKernel({ plugins: [shop()] })
    expect((await byApi(kernel, '/tries')).status).toBe(200)
    expect((await byApi(kernel, '/tries')).status).toBe(200)
    // Over: counted as a third, and remembered as over.
    expect((await byApi(kernel, '/tries')).status).toBe(429)
    // Two of the three didn't happen after all: one is left of the allowance of two.
    expect((await byApi(kernel, '/back')).status).toBe(200)
    expect((await byApi(kernel, '/back')).status).toBe(200)
    expect((await byApi(kernel, '/tries')).status).toBe(200)
    expect((await byApi(kernel, '/tries')).status).toBe(429)
  })

  it('refuses a name that isn’t one, and a way of counting that isn’t one, as the plugin’s failure', async () => {
    const kernel = await bootKernel({ plugins: [shop()] })
    expect((await byApi(kernel, '/broken')).status).toBe(500)
    expect((await byApi(kernel, '/broken?how=peek')).status).toBe(500)
    // Nothing was counted by either.
    expect((await byApi(kernel, '/tries')).status).toBe(200)
    expect((await byApi(kernel, '/tries')).status).toBe(200)
  })
})
