import { ForbiddenError, PageRedirect } from '@otwdesign/sdk'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Next's interrupts throw, as they do in a real render; the test reads which was thrown.
const navigation = vi.hoisted(() => ({
  redirect: vi.fn((location: string) => {
    throw new Error(`redirect ${location}`)
  }),
  permanentRedirect: vi.fn((location: string) => {
    throw new Error(`moved for good to ${location}`)
  }),
  forbidden: vi.fn(() => {
    throw new Error('forbidden')
  }),
  notFound: vi.fn(() => {
    throw new Error('not found')
  }),
}))
const runtime = vi.hoisted(() => ({
  getCurrentUser: vi.fn(async () => null),
  resolvePage: vi.fn(),
  siteTemplates: vi.fn(async (): Promise<object | undefined> => undefined),
}))
vi.mock('next/navigation', () => navigation)
const sent = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('next/headers', () => ({
  headers: async () => sent.headers,
  cookies: async () => ({ get: () => undefined }),
}))
vi.mock('../src/runtime/session', () => ({
  getCurrentUser: runtime.getCurrentUser,
  signInCookies: async () => ({ signIn: null, device: null }),
}))
vi.mock('../src/runtime/kernel', () => ({
  getKernel: async () => ({
    resolvePage: runtime.resolvePage,
    resolveAccount: async () => null,
    resolveContent: async () => null,
  }),
}))
vi.mock('../src/site-registry', () => ({
  currentSite: () => ({ plugins: [] }),
  siteTemplates: runtime.siteTemplates,
}))

const { SitePage, generateSiteMetadata } = await import('../src/site/page')
const { expectPageFacts, takePageFacts } = await import('../src/page-facts')

const props = (slug: string[], query: Record<string, string> = {}) => ({
  params: Promise.resolve({ slug }),
  searchParams: Promise.resolve(query),
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('a plugin page on the site', () => {
  it('looks up who’s asking through the request’s session, when the page asks', async () => {
    runtime.resolvePage.mockResolvedValue(null)
    await expect(SitePage(props(['members']))).rejects.toThrow('not found')
    expect(runtime.resolvePage).toHaveBeenCalledWith(
      '/members',
      {},
      { user: runtime.getCurrentUser, request: expect.any(Function) },
    )
  })

  it('sends a signed-out visitor where the page says, as a redirect', async () => {
    runtime.resolvePage.mockRejectedValue(new PageRedirect('/account?next=%2Fmembers'))
    await expect(SitePage(props(['members']))).rejects.toThrow('redirect /account?next=%2Fmembers')
    await expect(generateSiteMetadata(props(['members']))).rejects.toThrow('redirect')
  })

  it('answers a refusal with a 403, and lets other errors through', async () => {
    runtime.resolvePage.mockRejectedValue(new ForbiddenError())
    await expect(SitePage(props(['drafts']))).rejects.toThrow('forbidden')
    runtime.resolvePage.mockRejectedValue(new Error('the database is down'))
    await expect(SitePage(props(['drafts']))).rejects.toThrow('the database is down')
    expect(navigation.forbidden).toHaveBeenCalledTimes(1)
  })
})

/** A plugin's cart page, as the kernel resolves it. */
const cart = (metadata: object = {}) => ({
  key: 'shop.cart',
  pluginId: 'shop',
  props: { params: {}, searchParams: {}, user: async () => null, data: { lines: 2 } },
  tags: ['shop.cart'],
  personal: true,
  Component: ({ data }: { data: { lines: number } }) => <p>The plugin’s cart: {data.lines}</p>,
  metadata: async () => metadata,
})

describe('a site’s own component for a plugin’s page', () => {
  it('replaces the plugin’s, and is given what the plugin loaded', async () => {
    runtime.resolvePage.mockResolvedValue(cart())
    expect(renderToStaticMarkup((await SitePage(props(['cart']))) as ReactElement)).toBe(
      '<p>The plugin’s cart: 2</p>',
    )
    runtime.siteTemplates.mockResolvedValue({
      pages: {
        'shop.cart': ({ data }: { data: { lines: number } }) => <main>Our cart: {data.lines}</main>,
      },
    })
    expect(renderToStaticMarkup((await SitePage(props(['cart']))) as ReactElement)).toBe(
      '<main>Our cart: 2</main>',
    )
    // Another page's component is nobody else's.
    runtime.siteTemplates.mockResolvedValue({ pages: { 'shop.checkout': () => 'checkout' } })
    expect(renderToStaticMarkup((await SitePage(props(['cart']))) as ReactElement)).toBe(
      '<p>The plugin’s cart: 2</p>',
    )
  })
})

describe('what a plugin’s page says of itself', () => {
  it('is written into the head: its address, robots and how it looks when shared', async () => {
    runtime.resolvePage.mockResolvedValue(
      cart({
        title: 'Cart',
        description: 'What you’re buying',
        canonical: '/cart',
        robots: { index: false },
        openGraph: {
          type: 'product',
          title: 'A chair',
          images: [
            { url: '/uploads/chair.jpg', width: 1200, height: 630, alt: 'A chair' },
            { url: 'https://cdn.example.com/chair.jpg' },
            { url: 'javascript:alert(1)' },
            { url: '//evil.example/x.jpg' },
          ],
        },
      }),
    )
    expect(await generateSiteMetadata(props(['cart']))).toEqual({
      title: 'Cart',
      description: 'What you’re buying',
      alternates: { canonical: '/cart' },
      robots: { index: false, follow: true },
      openGraph: {
        title: 'A chair',
        description: undefined,
        images: [
          { url: '/uploads/chair.jpg', width: 1200, height: 630, alt: 'A chair' },
          {
            url: 'https://cdn.example.com/chair.jpg',
            width: undefined,
            height: undefined,
            alt: undefined,
          },
        ],
      },
    })
  })

  it('leaves out an address that isn’t a path on this site', async () => {
    for (const canonical of ['https://evil.example/cart', '//evil.example', 'cart', '/a b']) {
      runtime.resolvePage.mockResolvedValue(cart({ title: 'Cart', canonical }))
      expect(await generateSiteMetadata(props(['cart']))).toEqual({
        title: 'Cart',
        description: undefined,
      })
    }
  })

  it('writes structured data into the page, where nothing in it can end the script', async () => {
    runtime.resolvePage.mockResolvedValue(
      cart({
        jsonLd: [
          { '@type': 'Product', name: 'Chair </script><img src=x onerror=alert(1)>' },
          { '@type': 'BreadcrumbList' },
        ],
      }),
    )
    const html = renderToStaticMarkup((await SitePage(props(['cart']))) as ReactElement)
    expect(html.match(/<script type="application\/ld\+json">/g)).toHaveLength(2)
    expect(html).not.toContain('</script><img')
    expect(html).toContain('Chair \\u003c/script>\\u003cimg src=x onerror=alert(1)>')
    expect(html).toContain('<p>The plugin’s cart: 2</p>')
  })
})

describe('a product’s page', () => {
  it('says it is one where those who share it look', async () => {
    runtime.resolvePage.mockResolvedValue(cart({ openGraph: { type: 'product', title: 'Chair' } }))
    const html = renderToStaticMarkup((await SitePage(props(['cart']))) as ReactElement)
    expect(html).toContain('<meta property="og:type" content="product"/>')
    runtime.resolvePage.mockResolvedValue(cart({ openGraph: { type: 'article' } }))
    expect(renderToStaticMarkup((await SitePage(props(['cart']))) as ReactElement)).not.toContain(
      'og:type',
    )
  })
})

describe('a page that has moved for good', () => {
  it('is answered with a permanent redirect', async () => {
    runtime.resolvePage.mockRejectedValue(new PageRedirect('/chairs/oak', { permanent: true }))
    await expect(SitePage(props(['oak-chair']))).rejects.toThrow('moved for good to /chairs/oak')
    expect(navigation.redirect).not.toHaveBeenCalled()
  })
})

describe('a page asked for by a proxy that keeps pages', () => {
  it('tells it what the page shows and whether it’s someone’s own', async () => {
    runtime.resolvePage.mockResolvedValue(cart())
    expectPageFacts('fill-1')
    sent.headers = new Headers({ 'x-cms-page-facts': 'fill-1' })
    await SitePage(props(['cart']))
    expect(takePageFacts('fill-1')).toEqual({ tags: ['shop.cart'], personal: true })
  })

  it('tells nobody when the header is a visitor’s own invention', async () => {
    runtime.resolvePage.mockResolvedValue(cart())
    expectPageFacts('fill-2')
    sent.headers = new Headers({ 'x-cms-page-facts': 'made-up' })
    await SitePage(props(['cart']))
    expect(takePageFacts('made-up')).toBeUndefined()
    expect(takePageFacts('fill-2')).toBeUndefined()
  })
})
