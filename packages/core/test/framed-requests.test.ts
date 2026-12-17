import { defineAdmin } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import { actionEmbeddable } from '../src/admin'
import {
  fetchDestination,
  FRAMED_MESSAGE,
  reachedOverHttps,
  sentFromFrame,
  UNMARKED_MESSAGE,
} from '../src/api'
import { fromConnection } from '../src/client-address'
import { bootKernel, formPost, memoryLogger, ORIGIN, plugin, signIn } from './helpers'

// A click led onto a button inside another site's frame reaches the site as a form posted
// from inside a frame, and the browser says so in Sec-Fetch-Dest. Frame headers on pages keep
// most frames out and not all (a site's own proxy replaces them; a page reached by a
// client-side link asked for no document), so the door that acts refuses, whatever led there.

/** What browsers send in Sec-Fetch-Dest for a request a frame made by navigating. */
const FRAMES = ['iframe', 'frame', 'embed', 'object', 'fencedframe']

async function site(options: Omit<Parameters<typeof bootKernel>[0], 'plugins' | 'admin'> = {}) {
  const ran: string[] = []
  const shop = plugin('shop', {
    setup(cms) {
      cms.routes.api({
        method: 'POST',
        path: '/orders',
        handler: () => {
          ran.push('route')
          return new Response(null, { status: 201 })
        },
      })
      cms.routes.api({
        method: 'GET',
        path: '/orders',
        handler: () => {
          ran.push('read')
          return Response.json([])
        },
      })
      // Every way a request changes something, not only a form's.
      for (const method of ['PUT', 'PATCH', 'DELETE'] as const) {
        cms.routes.api({
          method,
          path: '/orders/:id',
          handler: () => {
            ran.push(method)
            return new Response(null, { status: 204 })
          },
        })
      }
      cms.routes.api({
        method: 'POST',
        path: '/who',
        handler: async (_request, context) => {
          ran.push((await context.user()) ? 'someone' : 'nobody')
          return new Response(null, { status: 201 })
        },
      })
      // Written by a plugin as something that isn't true: not taken for it.
      cms.routes.api({
        method: 'POST',
        path: '/half-said',
        ...({ embeddable: 'yes' } as object),
        handler: () => {
          ran.push('half-said')
          return new Response(null, { status: 201 })
        },
      })
      cms.routes.api({
        method: 'POST',
        path: '/widget',
        embeddable: true,
        handler: () => {
          ran.push('widget')
          return new Response(null, { status: 201 })
        },
      })
      cms.routes.api({
        method: 'POST',
        path: '/reviews',
        cors: { origins: 'any' },
        handler: async (_request, context) => {
          ran.push((await context.user()) ? 'review as someone' : 'review as nobody')
          return new Response(null, { status: 201 })
        },
      })
      cms.routes.action({
        name: 'subscribe',
        handler: () => {
          ran.push('form')
        },
      })
      cms.routes.action({
        name: 'book',
        embeddable: true,
        handler: () => {
          ran.push('embedded form')
        },
      })
      // A site form written as something that isn't true: no check of the two takes it.
      cms.routes.action({
        name: 'half-book',
        ...({ embeddable: 'yes' } as object),
        handler: () => {
          ran.push('half-book')
        },
      })
    },
  })
  const admin = defineAdmin(shop, (cms) => {
    cms.admin.action({
      name: 'empty-trash',
      capability: 'core.manage_settings',
      // An admin action has no such setting; one written in all the same changes nothing.
      ...({ embeddable: true } as object),
      handler: () => {
        ran.push('admin')
      },
    })
  })
  const kernel = await bootKernel({ plugins: [shop], admin: [admin], ...options })
  return { kernel, ran }
}

const refused = async (response: Response) => {
  expect(response.status).toBe(403)
  expect(await response.json()).toEqual({ error: FRAMED_MESSAGE })
}

describe('a request the browser says a frame made', () => {
  it('is known by Sec-Fetch-Dest, in any letter case, and by nothing a page can write', () => {
    const from = (headers: Record<string, string>) =>
      sentFromFrame(new Request(`${ORIGIN}/api/p/shop/orders`, { method: 'POST', headers }))
    for (const destination of FRAMES) {
      expect(from({ 'sec-fetch-dest': destination }), destination).toBe(true)
      expect(from({ 'sec-fetch-dest': destination.toUpperCase() }), destination).toBe(true)
    }
    // A page of its own, a script's request, a picture, an older browser that says nothing.
    for (const destination of ['document', 'empty', 'image', 'script', 'iframes', '']) {
      expect(from({ 'sec-fetch-dest': destination }), destination).toBe(false)
    }
    expect(from({})).toBe(false)
    expect(from({ 'x-frame': 'iframe', referer: `${ORIGIN}/?sec-fetch-dest=iframe` })).toBe(false)
  })

  it('is known through what a proxy may do to the word: sent twice, quoted, spaced', () => {
    const read = (value: string | null) =>
      fetchDestination(
        new Request(`${ORIGIN}/api/p/shop/orders`, {
          method: 'POST',
          headers: value === null ? {} : { 'sec-fetch-dest': value },
        }),
      )
    // One frame's word among them is a frame, however the rest reads.
    for (const value of [
      'iframe',
      'iframe, iframe',
      'document, iframe',
      'iframe,document',
      '"iframe"',
      ' "IFrame" ',
      'empty, "object"',
      'fencedframe, ',
    ]) {
      expect(read(value), value).toBe('frame')
    }
    // A page of its own, and a script's request: the two words that come with a post.
    for (const value of ['document', 'empty', 'Document', '"document"', 'document, document']) {
      expect(read(value), value).toBe('own')
    }
    // Nothing to go by: no word, an emptied one, and any word that is neither. A frame's
    // word of a browser to come is not taken for a page's.
    for (const value of [
      null,
      '',
      ' ',
      '""',
      ',',
      'image',
      'script',
      'report',
      'iframes',
      'portal',
      'document, image',
      'document,',
      'nested-document',
    ]) {
      expect(read(value), String(value)).toBe('unsaid')
    }
  })

  it('is refused whatever the method that changes something, and however the word arrived', async () => {
    const { kernel, ran } = await site()
    const { cookie } = await signIn(kernel, 'customer')
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const word of ['iframe', 'iframe, iframe', '"iframe"', 'document, embed']) {
        const sent: Record<string, string>[] = [{ origin: ORIGIN, cookie }, { origin: ORIGIN }, {}]
        for (const headers of sent) {
          await refused(
            await kernel.handleApi(
              new Request(`${ORIGIN}/api/p/shop/orders${method === 'POST' ? '' : '/7'}`, {
                method,
                headers: { ...headers, 'sec-fetch-dest': word },
              }),
            ),
          )
        }
      }
    }
    expect(ran).toEqual([])
  })

  it('is refused by a plugin’s route before the handler runs, when it would change something', async () => {
    const { kernel, ran } = await site()
    const post = (headers: Record<string, string>) =>
      kernel.handleApi(
        new Request(`${ORIGIN}/api/p/shop/orders`, {
          method: 'POST',
          headers: { origin: ORIGIN, ...headers },
        }),
      )
    for (const destination of FRAMES) await refused(await post({ 'sec-fetch-dest': destination }))
    expect(ran).toEqual([])
    // The same form posted by a page of its own, by a script, and with no word at all: over
    // plain http, where this site is, no browser says where a request was sent from.
    expect((await post({ 'sec-fetch-dest': 'document' })).status).toBe(201)
    expect((await post({ 'sec-fetch-dest': 'empty' })).status).toBe(201)
    expect((await post({})).status).toBe(201)
    expect(ran).toEqual(['route', 'route', 'route'])
  })

  it('may still read: showing something in a frame is the frame headers’ to refuse', async () => {
    const { kernel, ran } = await site()
    const response = await kernel.handleApi(
      new Request(`${ORIGIN}/api/p/shop/orders`, { headers: { 'sec-fetch-dest': 'iframe' } }),
    )
    expect(response.status).toBe(200)
    expect(ran).toEqual(['read'])
  })

  it('is taken by a route and a form that say a frame is their place, and by no other', async () => {
    const { kernel, ran } = await site()
    const framed = { 'sec-fetch-dest': 'iframe' }
    const widget = await kernel.handleApi(
      new Request(`${ORIGIN}/api/p/shop/widget`, {
        method: 'POST',
        headers: { origin: ORIGIN, ...framed },
      }),
    )
    expect(widget.status).toBe(201)
    const booked = await kernel.handleApi(formPost('/api/p/shop/actions/book', {}, framed))
    expect(booked.status).toBe(303)
    expect(ran).toEqual(['widget', 'embedded form'])
    // The plugin's other form didn't say so.
    await refused(await kernel.handleApi(formPost('/api/p/shop/actions/subscribe', {}, framed)))
    expect((await kernel.handleApi(formPost('/api/p/shop/actions/subscribe', {}))).status).toBe(303)
    expect(ran).toEqual(['widget', 'embedded form', 'form'])
    // `embeddable` is `true` or it is nothing: any other value a plugin writes is refused.
    await refused(
      await kernel.handleApi(
        new Request(`${ORIGIN}/api/p/shop/half-said`, {
          method: 'POST',
          headers: { origin: ORIGIN, ...framed },
        }),
      ),
    )
    expect(ran).toEqual(['widget', 'embedded form', 'form'])
    // A site form's own, the same (round nine's n1, finding 5: MK).
    await refused(await kernel.handleApi(formPost('/api/p/shop/actions/half-book', {}, framed)))
    expect(ran).toEqual(['widget', 'embedded form', 'form'])
  })

  it('is refused by every admin action, a plugin’s included: the admin acts in no frame', async () => {
    const { kernel, ran } = await site()
    const admin = await signIn(kernel)
    const post = (headers: Record<string, string> = {}) =>
      kernel.handleApi(
        formPost('/api/p/shop/actions/empty-trash', {}, { cookie: admin.cookie, ...headers }),
      )
    for (const destination of FRAMES) await refused(await post({ 'sec-fetch-dest': destination }))
    expect(ran).toEqual([])
    expect((await post()).status).toBe(303)
    expect(ran).toEqual(['admin'])
  })

  it('is refused by core’s own actions: signing in and out, the account, the consent screen, the admin', async () => {
    const { kernel } = await site()
    const admin = await signIn(kernel)
    const customer = await signIn(kernel, 'customer')
    // None of these can say a frame is its place: the list is what a framed click was shown
    // to reach (signing out, allowing another site, switching a plugin off) and its neighbours.
    const actions: [string, string][] = [
      ['login', ''],
      ['logout', admin.cookie],
      ['setup', ''],
      ['deactivate-plugin', admin.cookie],
      ['delete-plugin-data', admin.cookie],
      ['save-settings', admin.cookie],
      ['set-role', admin.cookie],
      ['profile-save', admin.cookie],
      ['sign-in-verify', ''],
      ['account-sign-in', ''],
      ['account-register', ''],
      ['account-password', customer.cookie],
      ['account-email', customer.cookie],
      ['account-connect', customer.cookie],
      ['account-disconnect', customer.cookie],
      ['account-sign-out', customer.cookie],
    ]
    for (const [name, cookie] of actions) {
      const response = await kernel.handleApi(
        formPost(
          `/api/p/core/actions/${name}`,
          {},
          { 'sec-fetch-dest': 'iframe', ...(cookie ? { cookie } : {}) },
        ),
      )
      expect(response.status, name).toBe(403)
      expect(await response.json(), name).toEqual({ error: FRAMED_MESSAGE })
    }
    // Both are still signed in: the framed sign-out did nothing.
    expect(await kernel.auth.userForSession(admin.cookie.split('=')[1]!)).not.toBeNull()
    expect(await kernel.auth.userForSession(customer.cookie.split('=')[1]!)).not.toBeNull()
    // And each is a real door, which the same post outside a frame passes.
    const out = await kernel.handleApi(
      formPost('/api/p/core/actions/account-sign-out', {}, { cookie: customer.cookie }),
    )
    expect(out.status).toBe(303)
    expect(await kernel.auth.userForSession(customer.cookie.split('=')[1]!)).toBeNull()
  })

  it('can be taken only by a plugin’s own site form that says so: never by core, never by an admin action', () => {
    const handler = () => {}
    const form = { name: 'book', capability: null, handler }
    // A plugin's form for the site's pages, and only when it says so.
    expect(actionEmbeddable('shop', { ...form, site: true, embeddable: true })).toBe(true)
    expect(actionEmbeddable('shop', { ...form, site: true })).toBe(false)
    expect(actionEmbeddable('shop', { ...form, site: true, embeddable: false })).toBe(false)
    // An admin action, whatever it was made to say.
    expect(actionEmbeddable('shop', { ...form, embeddable: true })).toBe(false)
    expect(actionEmbeddable('shop', { ...form, site: false, embeddable: true })).toBe(false)
    expect(
      actionEmbeddable('shop', { ...form, capability: 'core.manage_settings', embeddable: true }),
    ).toBe(false)
    // Core's own, its forms on the site's pages included (signing in, the account, consent).
    expect(actionEmbeddable('core', { ...form, site: true, embeddable: true })).toBe(false)
    expect(actionEmbeddable('core', { ...form, embeddable: true })).toBe(false)
  })

  it('is refused before anything else is asked of it: who sent it, from which site, with what', async () => {
    const { kernel, ran } = await site()
    // From another site's page and from inside a frame: the frame is what is said, and nothing
    // about the route (whether it takes other sites, keys or a body) is learnt from the answer.
    const sent: Record<string, string>[] = [
      { origin: 'https://elsewhere.example', 'sec-fetch-dest': 'iframe' },
      { 'sec-fetch-dest': 'iframe' },
      { origin: ORIGIN, 'sec-fetch-dest': 'iframe', authorization: 'Bearer otw_nothing' },
      { origin: ORIGIN, 'sec-fetch-dest': 'iframe', 'content-type': 'text/plain' },
    ]
    for (const headers of sent) {
      await refused(
        await kernel.handleApi(
          new Request(`${ORIGIN}/api/p/shop/orders`, { method: 'POST', headers }),
        ),
      )
      await refused(
        await kernel.handleApi(
          new Request(`${ORIGIN}/api/p/shop/actions/subscribe`, { method: 'POST', headers }),
        ),
      )
    }
    expect(ran).toEqual([])
  })

  it('is refused by core’s token routes too, where a script would be answered', async () => {
    const { kernel } = await site()
    for (const path of ['/api/p/core/connect/token', '/api/p/core/connect/revoke']) {
      const response = await kernel.handleApi(
        new Request(`${ORIGIN}${path}`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'sec-fetch-dest': 'iframe' },
        }),
      )
      expect(response.status, path).toBe(403)
      expect(await response.json(), path).toEqual({ error: FRAMED_MESSAGE })
    }
  })
})

// The door goes by what the browser says, and a proxy can take that word off a request. Where
// every browser says it (a site reached over https) a request that would act as someone
// signed in, and comes without it, is refused: not knowing is not "not framed".
describe('a request that says nothing of where it was sent from', () => {
  const SECURE = 'https://shop.test'
  const unmarked = async (response: Response) => {
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: UNMARKED_MESSAGE })
  }
  /** A browser's own post from a page of the site at `origin`. */
  const post = (
    kernel: Awaited<ReturnType<typeof site>>['kernel'],
    headers: Record<string, string>,
    { origin = SECURE, path = '/api/p/shop/orders' } = {},
  ) =>
    kernel.handleApi(
      new Request(new URL(path, origin), { method: 'POST', headers: { origin, ...headers } }),
    )

  it('is refused over https where it would act as someone signed in', async () => {
    const { kernel, ran } = await site()
    const { cookie } = await signIn(kernel, 'customer')
    await unmarked(await post(kernel, { cookie }))
    expect(ran).toEqual([])
    // Core's own doors, by the form a proxy that takes the word off was shown to open.
    for (const action of ['account-email', 'account-password', 'account-sign-out', 'logout']) {
      const response = await kernel.handleApi(
        new Request(new URL(`/api/p/core/actions/${action}`, SECURE), {
          method: 'POST',
          headers: {
            origin: SECURE,
            cookie,
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: '',
        }),
      )
      expect(response.status, action).toBe(403)
      expect(await response.json(), action).toEqual({ error: UNMARKED_MESSAGE })
    }
    expect(await kernel.auth.userForSession(cookie.split('=')[1]!)).not.toBeNull()
    // The message says what is missing and who can put it right.
    expect(UNMARKED_MESSAGE).toContain('Sec-Fetch-Dest')
    expect(UNMARKED_MESSAGE).toContain('proxy')
  })

  it('passes with any word from the browser that isn’t a frame’s', async () => {
    const { kernel, ran } = await site()
    const { cookie } = await signIn(kernel, 'customer')
    // A script's request, and a page of its own. The second is also all a form says whose own
    // `target` leaves the frame (target="_top"): no server can see that one, and the texts say so.
    expect((await post(kernel, { cookie, 'sec-fetch-dest': 'empty' })).status).toBe(201)
    expect((await post(kernel, { cookie, 'sec-fetch-dest': 'document' })).status).toBe(201)
    expect(ran).toEqual(['route', 'route'])
    // And a frame's is refused as a frame's, as over http.
    await refused(await post(kernel, { cookie, 'sec-fetch-dest': 'iframe' }))
  })

  it('passes where nobody signed in is acting, where a frame is the route’s place, and for a read', async () => {
    const { kernel, ran } = await site()
    const { cookie } = await signIn(kernel, 'customer')
    // A guest: signing in must work from a browser too old to say anything.
    expect((await post(kernel, {})).status).toBe(201)
    expect((await post(kernel, { cookie: 'theme=dark; consent=yes' })).status).toBe(201)
    // A script on a server, which sends no Origin and is nobody until its key says who.
    expect(
      (
        await kernel.handleApi(
          new Request(new URL('/api/p/shop/orders', SECURE), {
            method: 'POST',
            headers: { cookie, authorization: 'Bearer otw_none' },
          }),
        )
      ).status,
    ).toBe(201)
    expect((await post(kernel, { cookie }, { path: '/api/p/shop/widget' })).status).toBe(201)
    const read = await kernel.handleApi(
      new Request(new URL('/api/p/shop/orders', SECURE), { headers: { cookie } }),
    )
    expect(read.status).toBe(200)
    expect(ran).toEqual(['route', 'route', 'route', 'widget', 'read'])
  })

  it('leaves another site’s page to the rule for other sites: let in as nobody, or not at all', async () => {
    const { kernel, ran } = await site()
    const { cookie } = await signIn(kernel, 'customer')
    const from = (path: string) =>
      kernel.handleApi(
        new Request(new URL(path, SECURE), {
          method: 'POST',
          headers: { origin: 'https://elsewhere.test', cookie },
        }),
      )
    // A route that lets other sites' pages in takes it without its cookie.
    expect((await from('/api/p/shop/reviews')).status).toBe(201)
    expect(ran).toEqual(['review as nobody'])
    const blocked = await from('/api/p/shop/orders')
    expect(blocked.status).toBe(403)
    expect(await blocked.json()).toEqual({ error: 'Cross-origin request blocked' })
  })

  it('is refused whatever the word is that says nothing, and whatever the method', async () => {
    const { kernel, ran } = await site()
    const { cookie } = await signIn(kernel, 'customer')
    // Emptied by a proxy that "clears" the header, or a word that is no page's and no frame's.
    for (const word of ['', ' ', '""', 'image', 'report', 'portal', 'document, image']) {
      await unmarked(await post(kernel, { cookie, 'sec-fetch-dest': word }))
    }
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const response = await kernel.handleApi(
        new Request(new URL('/api/p/shop/orders/7', SECURE), {
          method,
          headers: { origin: SECURE, cookie },
        }),
      )
      await unmarked(response)
    }
    // By the cookie's other name too, the one an https site sets.
    await unmarked(
      await post(kernel, { cookie: cookie.replace('cms_session', '__Host-cms_session') }),
    )
    expect(ran).toEqual([])
  })

  it('lets a cookie that is no session any more act as nobody, so its browser can sign in again', async () => {
    // A session that ended (signed out elsewhere, expired, an account that was deleted) leaves
    // its cookie in the browser. Refused for it, that browser could never sign in again
    // behind a proxy that takes the word off.
    const { kernel, ran } = await site()
    const { cookie } = await signIn(kernel, 'customer')
    for (const dead of [
      'cms_session=not-a-session',
      '__Host-cms_session=not-a-session',
      // The secure name is the one read where both are sent.
      `__Host-cms_session=gone; ${cookie}`,
    ]) {
      const response = await post(kernel, { cookie: dead }, { path: '/api/p/shop/who' })
      expect(response.status, dead).toBe(201)
    }
    expect(ran).toEqual(['nobody', 'nobody', 'nobody'])
    ran.length = 0
    // The sign-in form itself, from such a browser: answered as a form, not refused at the door.
    const signInAgain = await kernel.handleApi(
      new Request(new URL(kernel.actionUrl('core', 'login'), SECURE), {
        method: 'POST',
        headers: {
          origin: SECURE,
          cookie: 'cms_session=not-a-session',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: 'email=nobody%40cms.test&password=wrong',
      }),
    )
    expect(signInAgain.status).not.toBe(403)
    // And a session that stands is refused as before.
    await unmarked(await post(kernel, { cookie }, { path: '/api/p/shop/who' }))
    // Signed out, the same cookie is nobody's from then on.
    await kernel.auth.signOut(cookie.split('=')[1]!)
    expect((await post(kernel, { cookie }, { path: '/api/p/shop/who' })).status).toBe(201)
    expect(ran.at(-1)).toBe('nobody')
  })

  it('knows the site is reached over https by any source that says so', async () => {
    const request = (url: string) => new Request(url, { method: 'POST' })
    const over = (url: string, origin: string, reached: string, address: string) =>
      reachedOverHttps(request(url), origin, reached, address)
    // The request itself, a trusted proxy's word for it, the Site address.
    expect(over('https://shop.test/x', 'http://a.test', 'http://b.test', 'http://c.test')).toBe(
      true,
    )
    expect(over('http://in:3000/x', 'http://a.test', 'https://shop.test', 'http://c.test')).toBe(
      true,
    )
    expect(over('http://in:3000/x', 'http://a.test', 'http://in:3000', 'https://shop.test')).toBe(
      true,
    )
    // The browser's own word, for a page on the Site address's own host.
    expect(
      over('http://in:3000/x', 'https://shop.test', 'http://in:3000', 'http://shop.test'),
    ).toBe(true)
    // Not for another host's page, which may be https while this site is not: a browser sends
    // its word by the address it posts to, not by the page it posts from.
    expect(
      over('http://in:3000/x', 'https://admin.shop.test', 'http://in:3000', 'http://shop.test'),
    ).toBe(false)
    expect(
      over('http://in:3000/x', 'https://shop.test:8443', 'http://in:3000', 'http://shop.test'),
    ).toBe(false)
    expect(
      over('http://shop.test/x', 'http://shop.test', 'http://shop.test', 'http://shop.test'),
    ).toBe(false)
    expect(over('http://shop.test/x', 'null', 'http://shop.test', 'not an address')).toBe(false)
  })

  it('is not switched off by a Site address left on http after the site moved behind TLS', async () => {
    // The Site address is adopted from an administrator's first visit and stays as it was. A
    // proxy the site trusts says how visitors reach it now.
    const logger = memoryLogger()
    const { kernel, ran } = await site({
      settings: { 'site.url': 'http://shop.test' },
      trustProxy: true,
      logger,
    })
    const { cookie } = await signIn(kernel, 'customer')
    const through = (headers: Record<string, string>) =>
      fromConnection('127.0.0.1', () =>
        kernel.handleApi(
          new Request('http://127.0.0.1:3000/api/p/shop/orders', {
            method: 'POST',
            headers: {
              origin: SECURE,
              'x-forwarded-host': 'shop.test',
              'x-forwarded-proto': 'https',
              ...headers,
            },
          }),
        ),
      )
    await unmarked(await through({ cookie }))
    expect(ran).toEqual([])
    expect((await through({ cookie, 'sec-fetch-dest': 'document' })).status).toBe(201)
    // Nothing is said of the setting on a request's word: a caller writes X-Forwarded-Proto, and
    // the framework builds the request's own address from it (round six's k1 F2, round seven's
    // l1 F1). The setting is the operator's to read on the Settings screen.
    await through({ cookie, 'sec-fetch-dest': 'document' })
    expect(logger.entries.filter((entry) => entry.message.includes('Site address'))).toEqual([])
  })

  it('takes a trusted proxy’s word that the site is reached over https, whatever the page’s own host', async () => {
    // The site's admin on another host it allows, posting to the site through its proxy: only
    // the proxy says the site is https; the Site address is stale and the page is elsewhere.
    const { kernel, ran } = await site({
      settings: { 'site.url': 'http://shop.test' },
      trustProxy: true,
      allowedOrigins: ['https://admin.shop.test'],
    })
    const { cookie } = await signIn(kernel, 'customer')
    const response = await fromConnection('127.0.0.1', () =>
      kernel.handleApi(
        new Request('http://127.0.0.1:3000/api/p/shop/orders', {
          method: 'POST',
          headers: {
            origin: 'https://admin.shop.test',
            cookie,
            'x-forwarded-host': 'shop.test',
            'x-forwarded-proto': 'https',
          },
        }),
      ),
    )
    await unmarked(response)
    expect(ran).toEqual([])
  })

  it('goes by the address the browser posts to, not by the page that sent it', async () => {
    // A browser sends its word to an address it reaches over https, whatever page the form
    // stood on. A page of another origin the site lets act (its admin on a host of its own)
    // posting to a plain-http site sends none; posting to an https site, it does.
    const other = async (siteAddress: string) => {
      const { kernel, ran } = await site({ allowedOrigins: ['https://admin.shop.test'] })
      const signedIn = await signIn(kernel, 'customer')
      const response = await kernel.handleApi(
        new Request(new URL('/api/p/shop/orders', siteAddress), {
          method: 'POST',
          headers: { origin: 'https://admin.shop.test', cookie: signedIn.cookie },
        }),
      )
      return { status: response.status, ran }
    }
    expect(await other(ORIGIN)).toEqual({ status: 201, ran: ['route'] })
    expect(await other(SECURE)).toEqual({ status: 403, ran: [] })
  })

  it('passes over plain http, where no browser says it and nothing can be told', async () => {
    // Browsers send Sec-Fetch headers to https and to localhost only. A site on plain http
    // would refuse every form of everyone signed in; there the frame headers are what holds.
    const { kernel, ran } = await site()
    const { cookie } = await signIn(kernel, 'customer')
    expect((await post(kernel, { cookie }, { origin: ORIGIN })).status).toBe(201)
    expect((await post(kernel, { cookie }, { origin: 'http://localhost:3000' })).status).toBe(201)
    expect(ran).toEqual(['route', 'route'])
  })
})
