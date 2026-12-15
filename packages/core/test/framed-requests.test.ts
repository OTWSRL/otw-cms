import { defineAdmin } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import { actionEmbeddable } from '../src/admin'
import { FRAMED_MESSAGE, sentFromFrame, UNMARKED_MESSAGE } from '../src/api'
import { bootKernel, formPost, ORIGIN, plugin, signIn } from './helpers'

// A click led onto a button inside another site's frame reaches the site as a form posted
// from inside a frame, and the browser says so in Sec-Fetch-Dest. Frame headers on pages keep
// most frames out and not all (a site's own proxy replaces them; a page reached by a
// client-side link asked for no document), so the door that acts refuses, whatever led there.

/** What browsers send in Sec-Fetch-Dest for a request a frame made by navigating. */
const FRAMES = ['iframe', 'frame', 'embed', 'object', 'fencedframe']

async function site(options: { allowedOrigins?: string[] } = {}) {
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

  it('goes by the site’s own address, as a browser does, and not by the page that sent it', async () => {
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
