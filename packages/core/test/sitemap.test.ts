import type { SitemapEntry } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import type { Kernel } from '../src/kernel'
import { bucketsFor } from '../src/sitemap'
import { bootKernel, ORIGIN, plugin } from './helpers'

declare module '@otwdesign/sdk' {
  interface ContentTypes {
    'shop.product': true
    'shop.note': true
  }
  interface Taxonomies {
    'shop.kind': true
    'shop.tag': true
  }
}

/** A shop: products with pages and an archive, notes without pages, kinds with pages, tags without. */
const shop = (filter?: (entries: SitemapEntry[], type: string) => unknown) =>
  plugin('shop', {
    setup(cms) {
      cms.content.type('product', {
        labels: { singular: 'Product', plural: 'Products' },
        public: true,
        hasArchive: true,
      })
      cms.content.type('note', { labels: { singular: 'Note', plural: 'Notes' } })
      cms.content.taxonomy('kind', {
        labels: { singular: 'Kind', plural: 'Kinds' },
        types: ['shop.product'],
      })
      cms.content.taxonomy('tag', {
        labels: { singular: 'Tag', plural: 'Tags' },
        types: ['shop.product'],
        public: false,
      })
      if (filter) {
        cms.hooks.addFilter(
          'sitemap.entries',
          (entries, { type }) => filter(entries, type) as SitemapEntry[],
        )
      }
    },
  })

const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}${path}`, { headers })

/** The addresses in a file (or the files in the index), as written. */
async function locs(response: Response): Promise<string[]> {
  return [...(await response.text()).matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1]!)
}

const index = async (kernel: Kernel) => locs(await kernel.sitemap(get('/sitemap.xml')))
const file = async (kernel: Kernel, path: string) => {
  const response = await kernel.sitemap(get(`/sitemaps/${path}`), path.split('/'))
  return response.status === 200 ? (await locs(response)).sort() : response.status
}

describe('the sitemap', () => {
  it('names a file for the site’s pages, and one for each type and taxonomy with something in it', async () => {
    const kernel = await bootKernel({ plugins: [shop()] })
    expect(await index(kernel)).toEqual([`${ORIGIN}/sitemaps/pages.xml`])
    const mug = await kernel.content.create('shop.product', { title: 'Mug', status: 'published' })
    await kernel.content.create('core.post', { title: 'Hello', status: 'published' })
    await kernel.content.create('shop.note', { title: 'Memo', status: 'published' })
    const cups = await kernel.content.createTerm('shop.kind', { name: 'Cups' })
    await kernel.content.createTerm('shop.tag', { name: 'New' })
    await kernel.content.setEntryTerms(mug.id, 'shop.kind', { ids: [cups.id] })
    // A count is kept ten minutes, so a new site tells of what it had when it was first asked.
    const later = await bootKernel({ plugins: [shop()], db: kernel.db })
    expect((await index(later)).sort()).toEqual([
      `${ORIGIN}/sitemaps/content/core.post/all.xml`,
      `${ORIGIN}/sitemaps/content/shop.product/all.xml`,
      `${ORIGIN}/sitemaps/pages.xml`,
      // The post went into the default category.
      `${ORIGIN}/sitemaps/terms/core.category/all.xml`,
      `${ORIGIN}/sitemaps/terms/shop.kind/all.xml`,
    ])
  })

  it('lists the home page and the archives, then each type’s published entries at their addresses', async () => {
    const kernel = await bootKernel({ plugins: [shop()] })
    const { content } = kernel
    const about = await content.create('core.page', { title: 'About', status: 'published' })
    await content.create('core.page', { title: 'Team', parentId: about.id, status: 'published' })
    await content.create('shop.product', { title: 'Mug', status: 'published' })
    await content.create('shop.product', { title: 'Unfinished' })
    await content.create('shop.product', { title: 'Staff only', status: 'private' })
    await content.create('shop.product', {
      title: 'Next year',
      status: 'scheduled',
      publishedAt: new Date(Date.now() + 86_400_000),
    })
    const gone = await content.create('shop.product', { title: 'Gone', status: 'published' })
    await content.trash(gone.id)
    expect(await file(kernel, 'pages.xml')).toEqual([`${ORIGIN}/`, `${ORIGIN}/products`])
    expect(await file(kernel, 'content/core.page/all.xml')).toEqual([
      `${ORIGIN}/about`,
      `${ORIGIN}/about/team`,
    ])
    expect(await file(kernel, 'content/shop.product/all.xml')).toEqual([`${ORIGIN}/product/mug`])
  })

  it('says when each entry last changed', async () => {
    const kernel = await bootKernel({ plugins: [shop()] })
    const mug = await kernel.content.create('shop.product', { title: 'Mug', status: 'published' })
    const response = await kernel.sitemap(get('/x'), ['content', 'shop.product', 'all.xml'])
    expect(response.headers.get('content-type')).toBe('application/xml; charset=utf-8')
    expect(response.headers.get('x-robots-tag')).toBe('noindex, follow')
    expect(await response.text()).toContain(
      `<url><loc>${ORIGIN}/product/mug</loc><lastmod>${mug.updatedAt.toISOString()}</lastmod></url>`,
    )
  })

  it('lists the static home page once, as the site’s address', async () => {
    const first = await bootKernel({ plugins: [] })
    const home = await first.content.create('core.page', { title: 'Welcome', status: 'published' })
    await first.content.create('core.page', { title: 'About', status: 'published' })
    const kernel = await bootKernel({
      plugins: [],
      db: first.db,
      settings: { 'reading.show_on_front': 'page', 'reading.page_on_front': home.id },
    })
    expect(await file(kernel, 'pages.xml')).toEqual([`${ORIGIN}/`])
    expect(await file(kernel, 'content/core.page/all.xml')).toEqual([`${ORIGIN}/about`])
  })

  it('leaves out a page under a parent that isn’t published', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const draft = await kernel.content.create('core.page', { title: 'Soon' })
    await kernel.content.create('core.page', {
      title: 'Details',
      parentId: draft.id,
      status: 'published',
    })
    expect(await file(kernel, 'content/core.page/all.xml')).toEqual([])
  })

  it('lists a taxonomy’s terms that have something published filed under them', async () => {
    const kernel = await bootKernel({ plugins: [shop()] })
    const { content } = kernel
    const mug = await content.create('shop.product', { title: 'Mug', status: 'published' })
    const draft = await content.create('shop.product', { title: 'Plate' })
    const cups = await content.createTerm('shop.kind', { name: 'Cups' })
    const plates = await content.createTerm('shop.kind', { name: 'Plates' })
    await content.createTerm('shop.kind', { name: 'Bowls' })
    const fresh = await content.createTerm('shop.tag', { name: 'New' })
    await content.setEntryTerms(mug.id, 'shop.kind', { ids: [cups.id] })
    await content.setEntryTerms(mug.id, 'shop.tag', { ids: [fresh.id] })
    await content.setEntryTerms(draft.id, 'shop.kind', { ids: [plates.id] })
    expect(await file(kernel, 'terms/shop.kind/all.xml')).toEqual([`${ORIGIN}/kind/cups`])
    // A taxonomy without pages has no file.
    expect(await file(kernel, 'terms/shop.tag/all.xml')).toBe(404)
  })

  it('has no file for a type without pages, an unknown type, or a name that isn’t a file’s', async () => {
    const kernel = await bootKernel({ plugins: [shop()] })
    await kernel.content.create('shop.note', { title: 'Memo', status: 'published' })
    for (const path of [
      'content/shop.note/all.xml',
      'content/shop.nothing/all.xml',
      'content/shop.product/all',
      'content/shop.product/ALL.xml',
      'content/shop.product/g.xml',
      'content/shop.product/0000.xml',
      "content/shop.product/0' OR true--.xml",
      'content/shop.product',
      'content/shop.product/all.xml/more',
      'users/core.user/all.xml',
      'pages.xml/all.xml',
      'nothing.xml',
    ]) {
      expect(await file(kernel, path), path).toBe(404)
    }
  })

  it('cuts a type’s entries into slices by id: every entry is in exactly one', async () => {
    const kernel = await bootKernel({ plugins: [shop()] })
    for (let n = 0; n < 40; n++) {
      await kernel.content.create('shop.product', { title: `Mug ${n}`, status: 'published' })
    }
    const all = await file(kernel, 'content/shop.product/all.xml')
    expect(all).toHaveLength(40)
    for (const digits of [1, 2]) {
      const slices: string[] = []
      for (let n = 0; n < 16 ** digits; n++) {
        const name = n.toString(16).padStart(digits, '0')
        slices.push(...((await file(kernel, `content/shop.product/${name}.xml`)) as string[]))
      }
      expect(slices.sort()).toEqual(all)
    }
  })

  it('cuts finer as a type grows, and never names more files than an index may', () => {
    expect(bucketsFor(1)).toEqual(['all'])
    expect(bucketsFor(10_000)).toEqual(['all'])
    expect(bucketsFor(10_001)).toHaveLength(16)
    expect(bucketsFor(10_001).slice(0, 3)).toEqual(['0', '1', '2'])
    expect(bucketsFor(160_001)).toHaveLength(256)
    expect(bucketsFor(1_000_000).at(-1)).toBe('ff')
    expect(bucketsFor(2_560_001)).toHaveLength(4096)
    expect(bucketsFor(1_000_000_000)).toHaveLength(4096)
  })

  it('lets a plugin take entries out, and lists only paths on the site of what it puts in', async () => {
    const kernel = await bootKernel({
      plugins: [
        shop((entries, type) =>
          type === 'shop.product'
            ? [
                ...entries.filter((entry) => !entry.path.endsWith('/hidden')),
                { id: 'x', path: 'https://evil.example/', lastModified: null },
                { id: 'x', path: '//evil.example/', lastModified: null },
                { id: 'x', path: '/\\evil.example', lastModified: null },
                { id: 'x', path: '/a b', lastModified: null },
                { id: 'x', path: 7, lastModified: null },
                null,
                { id: 'x', path: '/extra?a=1&b=<2>', lastModified: new Date('nonsense') },
              ]
            : entries,
        ),
      ],
    })
    await kernel.content.create('shop.product', { title: 'Mug', status: 'published' })
    await kernel.content.create('shop.product', { title: 'Hidden', status: 'published' })
    await kernel.content.create('core.post', { title: 'Hidden', status: 'published' })
    const response = await kernel.sitemap(get('/x'), ['content', 'shop.product', 'all.xml'])
    const body = await response.text()
    expect([...body.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1]).sort()).toEqual([
      `${ORIGIN}/extra?a=1&amp;b=&lt;2&gt;`,
      `${ORIGIN}/product/mug`,
    ])
    // A date that isn't one is left unsaid.
    expect(body).toContain(`<url><loc>${ORIGIN}/extra?a=1&amp;b=&lt;2&gt;</loc></url>`)
    expect(await file(kernel, 'content/core.post/all.xml')).toEqual([`${ORIGIN}/hidden`])
  })

  it('lists a plugin’s own pages beside the home page and the archives', async () => {
    const changed = new Date('2026-11-30T10:00:00Z')
    const kernel = await bootKernel({
      plugins: [
        plugin('store', {
          setup(cms) {
            cms.hooks.addFilter('sitemap.pages', (pages) => [
              ...pages,
              { path: '/shop', lastModified: changed },
              { path: '//evil.example/', lastModified: null },
              { path: 'shop', lastModified: null },
            ])
          },
        }),
      ],
    })
    const response = await kernel.sitemap(get('/x'), ['pages.xml'])
    const body = await response.text()
    expect(body).toContain(`<url><loc>${ORIGIN}/</loc></url>`)
    expect(body).toContain(
      `<url><loc>${ORIGIN}/shop</loc><lastmod>2026-11-30T10:00:00.000Z</lastmod></url>`,
    )
    expect(body.match(/<loc>/g)).toHaveLength(2)
  })

  it('lists nothing of a type whose filter answers with something that isn’t a list', async () => {
    const kernel = await bootKernel({ plugins: [shop(() => 'everything')] })
    await kernel.content.create('shop.product', { title: 'Mug', status: 'published' })
    expect(await file(kernel, 'content/shop.product/all.xml')).toEqual([])
  })

  it('writes addresses on the site’s own address when Settings has one', async () => {
    const kernel = await bootKernel({
      plugins: [shop()],
      settings: { 'site.url': 'https://shop.example/' },
    })
    await kernel.content.create('shop.product', { title: 'Mug', status: 'published' })
    expect(await index(kernel)).toContain('https://shop.example/sitemaps/pages.xml')
    expect(await file(kernel, 'content/shop.product/all.xml')).toEqual([
      'https://shop.example/product/mug',
    ])
  })

  it('doesn’t take the site’s address from a header a visitor wrote', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const forged = { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' }
    expect(await locs(await kernel.sitemap(get('/sitemap.xml', forged)))).toEqual([
      `${ORIGIN}/sitemaps/pages.xml`,
    ])
    expect(await kernel.robots(get('/robots.txt', forged)).text()).toContain(
      `Sitemap: ${ORIGIN}/sitemap.xml`,
    )
  })
})

describe('robots.txt', () => {
  it('keeps crawlers out of the admin and the API, and names the sitemap', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const response = kernel.robots(get('/robots.txt'))
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(await response.text()).toBe(
      `User-agent: *\nDisallow: /admin\nDisallow: /api/\n\nSitemap: ${ORIGIN}/sitemap.xml\n`,
    )
  })
})
