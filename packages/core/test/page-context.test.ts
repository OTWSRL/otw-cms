import { fromConnection } from '../src/client-address'
import type { PageContext } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import { bootKernel, formPost, ORIGIN, PASSWORD, plugin, redirectOf, signIn } from './helpers'

/** A shop whose cart page keeps the context its loader was given. */
function shop() {
  const seen: { context?: PageContext } = {}
  const definition = plugin('shop', {
    setup(cms) {
      cms.routes.page({
        name: 'cart',
        path: '/cart',
        load: (context) => {
          seen.context = context
          return { token: context.cookies.get('shop_cart') ?? null }
        },
        component: () => null,
      })
      cms.routes.page({
        name: 'product',
        path: '/product/:slug',
        load: (context) => {
          context.tag('shop.product:42', 'shop.category:7')
          context.tag('shop.product:42')
          return {}
        },
        component: () => null,
      })
      cms.routes.page({
        name: 'orders',
        path: '/orders',
        load: (context) => {
          context.personal()
          return {}
        },
        component: () => null,
      })
      cms.routes.page({
        name: 'wrong',
        path: '/wrong',
        load: (context) => {
          context.tag('product:42')
          return {}
        },
        component: () => null,
      })
    },
  })
  return { definition, seen }
}

const request = (cookies: Record<string, string> = {}, headers: Record<string, string> = {}) => {
  const calls = { count: 0 }
  return {
    calls,
    request: async () => {
      calls.count++
      return { cookie: (name: string) => cookies[name], headers: new Headers(headers) }
    },
  }
}

describe('what a plugin’s page is told of the request', () => {
  it('reads the request’s cookies, which are asked for only once a page matches', async () => {
    const { definition } = shop()
    const kernel = await bootKernel({ plugins: [definition] })
    const asked = request({ shop_cart: 'tok_123' })
    const page = await kernel.resolvePage('/cart', {}, asked)
    expect(page?.props.data).toEqual({ token: 'tok_123' })
    expect(asked.calls.count).toBe(1)
    // A path no plugin's page has never looks at the request.
    const other = request({ shop_cart: 'tok_123' })
    expect(await kernel.resolvePage('/about', {}, other)).toBeNull()
    expect(other.calls.count).toBe(0)
    // Without a request (a test, a script) there are no cookies.
    expect((await kernel.resolvePage('/cart'))?.props.data).toEqual({ token: null })
  })

  it('carries the tags a page names and whether it’s someone’s own', async () => {
    const { definition } = shop()
    const kernel = await bootKernel({ plugins: [definition] })
    const product = await kernel.resolvePage('/product/chair')
    expect(product).toMatchObject({ tags: ['shop.product:42', 'shop.category:7'], personal: false })
    expect(await kernel.resolvePage('/cart')).toMatchObject({ tags: [], personal: false })
    expect(await kernel.resolvePage('/orders')).toMatchObject({ tags: [], personal: true })
    // A tag is the plugin's own to name: another's could forget pages that aren't its.
    await expect(kernel.resolvePage('/wrong')).rejects.toThrow('starts with "shop."')
  })

  it('hands over the message a form’s action left, and nothing a visitor made up', async () => {
    const { definition, seen } = shop()
    const kernel = await bootKernel({ plugins: [definition] })
    const admin = await signIn(kernel)
    const added = await kernel.handleApi(
      formPost(
        kernel.actionUrl('core', 'create-user'),
        { email: 'bo@b.co', role: 'customer', password: PASSWORD },
        { cookie: admin.cookie, referer: `${ORIGIN}/admin` },
      ),
    )
    const flash = new URL(added.headers.get('location')!, ORIGIN).searchParams.get('flash')!
    expect(redirectOf(kernel, added).flash?.message).toBe('Added bo@b.co.')
    await kernel.resolvePage('/cart', { flash })
    expect(seen.context?.flash).toEqual({ kind: 'notice', message: 'Added bo@b.co.' })
    await kernel.resolvePage('/cart', { flash: 'made-up' })
    expect(seen.context?.flash).toBeNull()
    await kernel.resolvePage('/cart')
    expect(seen.context?.flash).toBeNull()
  })

  it('says the site’s address: its own when set, else as the request names it', async () => {
    const one = shop()
    const kernel = await bootKernel({ plugins: [one.definition] })
    await kernel.resolvePage(
      '/cart',
      {},
      request({}, { host: 'shop.example', 'x-forwarded-proto': 'https' }),
    )
    expect(one.seen.context?.origin).toBe('https://shop.example')
    // A forwarded host counts only behind a proxy the site trusts.
    await kernel.resolvePage(
      '/cart',
      {},
      request({}, { host: 'inner:3000', 'x-forwarded-host': 'evil.example' }),
    )
    expect(one.seen.context?.origin).toBe('http://inner:3000')
    await kernel.resolvePage('/cart')
    expect(one.seen.context?.origin).toBe('http://localhost')

    const proxied = shop()
    const behind = await bootKernel({ plugins: [proxied.definition], trustProxy: true })
    // Through the proxy beside the site: its word.
    await fromConnection('127.0.0.1', () =>
      behind.resolvePage(
        '/cart',
        {},
        request(
          {},
          { host: 'inner:3000', 'x-forwarded-host': 'shop.example', 'x-forwarded-proto': 'https' },
        ),
      ),
    )
    expect(proxied.seen.context?.origin).toBe('https://shop.example')

    const set = shop()
    const named = await bootKernel({
      plugins: [set.definition],
      settings: { 'site.url': 'https://www.example.com/' },
    })
    await named.resolvePage('/cart', {}, request({}, { host: 'anything.example' }))
    expect(set.seen.context?.origin).toBe('https://www.example.com')
  })
})

describe('what content pages show, for a page cache', () => {
  it('is named: an entry, a type’s entries, a term', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const { content } = kernel
    const news = await content.createTerm('core.category', { name: 'News' })
    const post = await content.create('core.post', { title: 'Hello', status: 'published' })
    await content.setEntryTerms(post.id, 'core.category', { ids: [news.id] })
    expect((await kernel.resolveContent('/hello', {}, null))?.tags).toEqual([`entry:${post.id}`])
    expect((await kernel.resolveContent('/', {}, null))?.tags).toEqual(['type:core.post'])
    const archive = await kernel.resolveContent('/category/news', {}, null)
    expect(archive?.tags).toEqual(expect.arrayContaining(['type:core.post', `term:${news.id}`]))
  })
})
