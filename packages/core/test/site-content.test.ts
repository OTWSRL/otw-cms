import type { ContentResolution } from '../src/site-content'
import type { User } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import { TemplateStore } from '../src/content-templates'
import type { Kernel } from '../src/kernel'
import { bootKernel, plugin, signIn } from './helpers'

declare module '@otwdesign/sdk' {
  interface ContentTypes {
    'school.course': true
  }
  interface Taxonomies {
    'school.level': true
  }
}

const school = plugin('school', {
  setup(cms) {
    cms.content.type('course', {
      labels: { singular: 'Course', plural: 'Courses' },
      public: true,
      hasArchive: true,
    })
    cms.content.taxonomy('level', {
      labels: { singular: 'Level', plural: 'Levels' },
      types: ['school.course'],
    })
  },
})

async function site(options: Parameters<typeof bootKernel>[0] = { plugins: [school] }) {
  const kernel = await bootKernel(options)
  return { kernel, content: kernel.content }
}

/** What a path shows, in brief: the view, whose, and the entry's title or the list's titles. */
async function at(kernel: Kernel, path: string, user: User | null = null, query = {}) {
  const found = await kernel.resolveContent(path, query, user)
  return found && summary(found)
}

function summary(found: ContentResolution) {
  return found.view === 'single'
    ? `${found.name}: ${found.props.entry.title}${found.props.preview ? ' (preview)' : ''}`
    : `${found.view} ${found.name}: ${found.props.items.map((item) => item.entry.title).join(', ')}`
}

describe('site content', () => {
  it('finds pages by path, then posts by slug, as WordPress does with Post name permalinks', async () => {
    const { kernel, content } = await site()
    const about = await content.create('core.page', { title: 'About', status: 'published' })
    await content.create('core.page', { title: 'Team', parentId: about.id, status: 'published' })
    await content.create('core.post', { title: 'About', status: 'published' })
    await content.create('core.post', { title: 'Hello', status: 'published' })
    await content.create('core.post', { title: 'Draft' })
    expect(await at(kernel, '/about')).toBe('core.page: About')
    expect(await at(kernel, '/about/team')).toBe('core.page: Team')
    expect(await at(kernel, '/hello')).toBe('core.post: Hello')
    expect(await at(kernel, '/team')).toBeNull()
    expect(await at(kernel, '/draft')).toBeNull()
    expect(await at(kernel, '/nothing/here')).toBeNull()
  })

  it('shows private entries only to those who may read them, and drafts only in preview', async () => {
    const { kernel, content } = await site()
    const author = await signIn(kernel, 'author')
    const editor = await signIn(kernel, 'editor')
    await content.create('core.post', { title: 'Secret', status: 'private' })
    const draft = await content.create('core.post', { title: 'Mine', authorId: author.user.id })
    expect(await at(kernel, '/secret')).toBeNull()
    expect(await at(kernel, '/secret', author.user)).toBeNull()
    expect(await at(kernel, '/secret', editor.user)).toBe('core.post: Secret')
    const preview = { preview: draft.id }
    expect(await at(kernel, '/', author.user, preview)).toBe('core.post: Mine (preview)')
    expect(await at(kernel, '/', editor.user, preview)).toBe('core.post: Mine (preview)')
    expect(await at(kernel, '/', null, preview)).toBeNull()
    expect(await at(kernel, '/', author.user, { preview: 'nope' })).toBeNull()
    const found = await kernel.resolveContent('/', preview, author.user)
    expect(found?.metadata.noindex).toBe(true)
  })

  it('keeps a scheduled entry off the site until it’s published, but for a preview', async () => {
    const { kernel, content } = await site()
    const author = await signIn(kernel, 'author')
    const editor = await signIn(kernel, 'editor')
    const publishedAt = new Date(Date.now() + 3_600_000)
    const post = await content.create('core.post', {
      title: 'Tomorrow',
      status: 'published',
      publishedAt,
      authorId: author.user.id,
    })
    const page = await content.create('core.page', {
      title: 'Soon',
      status: 'published',
      publishedAt,
    })
    await content.create('core.page', { title: 'Inside', status: 'published', parentId: page.id })
    await content.create('core.post', { title: 'Today', status: 'published' })
    expect(post.status).toBe('scheduled')

    // Not at its address, for visitors or its author; not under it; not in the list of posts.
    expect(await at(kernel, '/tomorrow')).toBeNull()
    expect(await at(kernel, '/tomorrow', author.user)).toBeNull()
    expect(await at(kernel, '/tomorrow', editor.user)).toBeNull()
    expect(await at(kernel, '/soon')).toBeNull()
    expect(await at(kernel, '/soon/inside')).toBeNull()
    expect(await at(kernel, '/')).toBe('archive core.post: Today')
    expect((await content.permalinks([post])).get(post.id)).toBeNull()

    const preview = { preview: post.id }
    expect(await at(kernel, '/', author.user, preview)).toBe('core.post: Tomorrow (preview)')
    expect(await at(kernel, '/', null, preview)).toBeNull()
  })

  it('lists the latest posts on the home page, a page at a time', async () => {
    const { kernel, content } = await site({
      plugins: [],
      settings: { 'reading.posts_per_page': '2' },
    })
    for (const [title, day] of [
      ['One', 1],
      ['Two', 2],
      ['Three', 3],
    ] as const) {
      await content.create('core.post', {
        title,
        status: 'published',
        publishedAt: new Date(Date.UTC(2026, 0, day)),
      })
    }
    expect(await at(kernel, '/')).toBe('archive core.post: Three, Two')
    const second = await kernel.resolveContent('/', { page: '2' }, null)
    expect(second && summary(second)).toBe('archive core.post: One')
    expect(second?.view !== 'single' && second?.props.pageUrl(1)).toBe('/')
    expect(second?.view !== 'single' && [second?.props.page, second?.props.pages]).toEqual([2, 2])
  })

  it('shows a static homepage and a posts page, as Settings › Reading chooses', async () => {
    const kernel0 = await bootKernel({ plugins: [] })
    const home = await kernel0.content.create('core.page', {
      title: 'Welcome',
      status: 'published',
    })
    const blog = await kernel0.content.create('core.page', { title: 'Blog', status: 'published' })
    await kernel0.content.create('core.post', { title: 'News', status: 'published' })
    const kernel = await bootKernel({
      plugins: [],
      db: kernel0.db,
      settings: {
        'reading.show_on_front': 'page',
        'reading.page_on_front': home.id,
        'reading.page_for_posts': blog.id,
      },
    })
    expect(await at(kernel, '/')).toBe('core.page: Welcome')
    expect(await at(kernel, '/blog')).toBe('archive core.post: News')
    const links = await kernel.content.permalinks([home, blog])
    expect([links.get(home.id), links.get(blog.id)]).toEqual(['/', '/blog'])
    // A homepage that's gone falls back to the latest posts.
    await kernel.content.trash(home.id)
    expect(await at(kernel, '/')).toBe('archive core.post: News')
  })

  it("serves a plugin's type, its archive and its taxonomy's terms", async () => {
    const { kernel, content } = await site()
    const basics = await content.create('school.course', { title: 'Basics', status: 'published' })
    await content.create('school.course', { title: 'Hidden' })
    const beginner = await content.createTerm('school.level', { name: 'Beginner' })
    await content.setEntryTerms(basics.id, 'school.level', { ids: [beginner.id] })
    expect(await at(kernel, '/course/basics')).toBe('school.course: Basics')
    expect(await at(kernel, '/courses')).toBe('archive school.course: Basics')
    expect(await at(kernel, '/level/beginner')).toBe('term school.level: Basics')
    expect(await at(kernel, '/level/expert')).toBeNull()
    expect(content.archiveUrl('school.course')).toBe('/courses')
    expect(content.termUrl(beginner)).toBe('/level/beginner')
    const single = await kernel.resolveContent('/course/basics', {}, null)
    expect(single?.view === 'single' && single.props.terms.map((t) => t.name)).toEqual(['Beginner'])
  })

  it("gives categories' archives their children's posts, as WordPress does", async () => {
    const { kernel, content } = await site({ plugins: [] })
    const news = await content.createTerm('core.category', { name: 'News' })
    const local = await content.createTerm('core.category', { name: 'Local', parentId: news.id })
    const post = await content.create('core.post', { title: 'Fete', status: 'published' })
    await content.setEntryTerms(post.id, 'core.category', { ids: [local.id] })
    expect(await at(kernel, '/category/news')).toBe('term core.category: Fete')
    expect(content.termUrl(local)).toBe('/category/local')
  })

  it('builds permalinks from ancestors, and gives none to drafts or under a draft', async () => {
    const { content } = await site()
    const parent = await content.create('core.page', { title: 'Parent', status: 'published' })
    const child = await content.create('core.page', {
      title: 'Child',
      parentId: parent.id,
      status: 'private',
    })
    const draftParent = await content.create('core.page', { title: 'Later', slug: 'later' })
    const orphan = await content.create('core.page', {
      title: 'Orphan',
      parentId: draftParent.id,
      status: 'published',
    })
    const draft = await content.create('core.post', { title: 'Draft' })
    const course = await content.create('school.course', { title: 'Café', status: 'published' })
    const links = await content.permalinks([parent, child, orphan, draft, course])
    expect(Object.fromEntries(links)).toEqual({
      [parent.id]: '/parent',
      [child.id]: '/parent/child',
      [orphan.id]: null,
      [draft.id]: null,
      [course.id]: '/course/cafe',
    })
    expect(content.previewUrl(draft)).toBe(`/?preview=${draft.id}`)
  })

  it('moves where content lives with the site’s routes, and refuses bad ones', async () => {
    const { kernel, content } = await site({
      plugins: [school],
      routes: {
        'core.post.single': '/blog/:slug',
        'school.course.archive': '/learn',
        'core.category.term': '/topics/:slug',
      },
    })
    const post = await content.create('core.post', { title: 'Hi', status: 'published' })
    await content.create('school.course', { title: 'Art', status: 'published' })
    expect(await at(kernel, '/blog/hi')).toBe('core.post: Hi')
    expect(await at(kernel, '/hi')).toBeNull()
    expect(await at(kernel, '/learn')).toBe('archive school.course: Art')
    expect((await content.permalinks([post])).get(post.id)).toBe('/blog/hi')
    expect(kernel.warnings.some((warning) => warning.includes('routes'))).toBe(false)
    await expect(
      bootKernel({ plugins: [], routes: { 'core.post.single': '/blog/:id' } }),
    ).rejects.toThrow('must be static segments then /:slug')
    await expect(
      bootKernel({ plugins: [], routes: { 'core.post.single': '/admin/:slug' } }),
    ).rejects.toThrow('reserved path')
  })

  it('puts a plugin’s content where the plugin says, unless the site says otherwise', async () => {
    const shop = (paths: { single?: string; archive?: string }, path?: string) =>
      plugin('store', {
        setup(cms) {
          cms.content.type('item', {
            labels: { singular: 'Item', plural: 'Items' },
            public: true,
            hasArchive: true,
            paths,
          })
          cms.content.taxonomy('item_kind', {
            labels: { singular: 'Kind', plural: 'Kinds' },
            types: ['store.item' as never],
            path,
          })
        },
      })
    const given = shop({ single: '/product/:slug', archive: '/shop' }, '/product-category/:slug')
    const { kernel, content } = await site({ plugins: [given] })
    const item = await content.create('store.item' as never, {
      title: 'Oak chair',
      status: 'published',
    })
    const kind = await content.createTerm('store.item_kind' as never, { name: 'Chairs' })
    await content.setEntryTerms(item.id, 'store.item_kind' as never, { ids: [kind.id] })
    expect(await at(kernel, '/product/oak-chair')).toBe('store.item: Oak chair')
    expect(await at(kernel, '/item/oak-chair')).toBeNull()
    expect(await at(kernel, '/shop')).toBe('archive store.item: Oak chair')
    expect(await at(kernel, '/items')).toBeNull()
    expect(await at(kernel, '/product-category/chairs')).toBe('term store.item_kind: Oak chair')
    expect((await content.permalinks([item])).get(item.id)).toBe('/product/oak-chair')
    expect(content.termUrl(kind)).toBe('/product-category/chairs')
    expect(content.archiveUrl('store.item' as never)).toBe('/shop')

    // The site's own routes still win.
    const moved = await site({
      plugins: [given],
      routes: { 'store.item.single': '/buy/:slug', 'store.item_kind.term': '/kinds/:slug' },
    })
    const again = await moved.content.create('store.item' as never, {
      title: 'Desk',
      status: 'published',
    })
    expect((await moved.content.permalinks([again])).get(again.id)).toBe('/buy/desk')
    expect(await at(moved.kernel, '/shop')).toBe('archive store.item: Desk')

    // A plugin's paths are held to the same rules as a site's.
    await expect(site({ plugins: [shop({ single: '/product/:id' })] })).rejects.toThrow(
      'must be static segments then /:slug',
    )
    await expect(site({ plugins: [shop({ archive: '/admin' })] })).rejects.toThrow('reserved path')
    await expect(site({ plugins: [shop({ archive: 'shop' })] })).rejects.toThrow('starts with "/"')
    await expect(site({ plugins: [shop({}, '/api/:slug')] })).rejects.toThrow('reserved path')
  })

  it('lets a template read its own data, say more about the page, and list for itself', async () => {
    let listed = 0
    const shelf = plugin('shelf', {
      setup(cms) {
        cms.content.type('book', {
          labels: { singular: 'Book', plural: 'Books' },
          public: true,
          hasArchive: true,
        })
        cms.content.template<{ letters: number; size: unknown }>({
          view: 'single',
          for: 'shelf.book' as never,
          load: ({ entry, searchParams }) => ({
            letters: entry.title.length,
            size: searchParams.size,
          }),
          metadata: ({ entry, data }) => ({
            title: `${entry.title}, ${data.letters} letters`,
            robots: { index: true, follow: true },
            openGraph: { type: 'product' },
            jsonLd: { '@type': 'Book', name: entry.title },
          }),
          tags: ({ entry }) => [`shelf.book:${entry.id}`],
          component: () => null,
        })
        cms.content.template<{ order: unknown }>({
          view: 'archive',
          for: 'shelf.book' as never,
          list: false,
          load: ({ searchParams, items }) => {
            listed += items.length
            return { order: searchParams.orderby }
          },
          tags: () => ['shelf.books'],
          component: () => null,
        })
      },
    })
    const { kernel, content } = await site({ plugins: [shelf] })
    const book = await content.create('shelf.book' as never, { title: 'Dune', status: 'published' })

    const page = (await kernel.resolveContent('/book/dune', { size: 'large' }, null))!
    expect(page.props).toMatchObject({
      data: { letters: 4, size: 'large' },
      searchParams: { size: 'large' },
    })
    // The entry's own title and address stand where the template says nothing; what it says, it adds.
    expect(page.metadata).toMatchObject({ title: 'Dune', canonical: '/book/dune', noindex: false })
    expect(page.page).toEqual({
      title: 'Dune, 4 letters',
      robots: { index: true, follow: true },
      openGraph: { type: 'product' },
      jsonLd: { '@type': 'Book', name: 'Dune' },
    })
    expect(page.tags).toEqual([`entry:${book.id}`, `shelf.book:${book.id}`])

    // The archive reads no entries: its template lists from wherever it keeps them.
    const archive = (await kernel.resolveContent('/books', { orderby: 'price', page: '3' }, null))!
    expect(archive.view).toBe('archive')
    expect(archive.props).toMatchObject({
      items: [],
      total: 0,
      path: '/books',
      page: 3,
      data: { order: 'price' },
      searchParams: { orderby: 'price', page: '3' },
    })
    expect(listed).toBe(0)
    expect(archive.tags).toEqual(['type:shelf.book', 'shelf.books'])
    expect(archive.page).toBeNull()

    // A draft's preview is the template's too, and stays hidden whatever the template says.
    const admin = await kernel.auth.createUser({
      email: 'admin@example.com',
      name: 'Admin',
      role: 'administrator',
      password: 'a strong test password',
    })
    const draft = await content.create('shelf.book' as never, { title: 'Draft' })
    const preview = (await kernel.resolveContent('/', { preview: draft.id }, admin))!
    expect(preview.props).toMatchObject({ preview: true, data: { letters: 5 } })
    expect(preview.metadata.noindex).toBe(true)
  })

  it('leaves a page without a plugin template the CMS’s alone', async () => {
    const { kernel, content } = await site()
    await content.create('core.post', { title: 'Hi', status: 'published' })
    const page = (await kernel.resolveContent('/hi', { utm: 'x' }, null))!
    expect(page.props).toMatchObject({ data: undefined, searchParams: { utm: 'x' } })
    expect(page.page).toBeNull()
    const home = (await kernel.resolveContent('/', {}, null))!
    expect(home.props).toMatchObject({ path: '/', searchParams: {} })
  })

  it('holds a template’s tags to its own plugin', async () => {
    const loose = plugin('loose', {
      setup(cms) {
        cms.content.template({
          view: 'single',
          for: 'core.post',
          tags: ({ entry }) => [`entry:${entry.id}`],
          component: () => null,
        })
      },
    })
    const { kernel, content } = await site({ plugins: [loose] })
    await content.create('core.post', { title: 'Hi', status: 'published' })
    await expect(kernel.resolveContent('/hi', {}, null)).rejects.toThrow('starts with "loose."')
    // And what it registers is held to being what it says it is.
    const store = new TemplateStore(() => {})
    expect(() =>
      store.register('bad', {
        view: 'single',
        for: 'core.post',
        load: 'not a function' as never,
        component: () => null,
      }),
    ).toThrow('a load that isn’t a function')
  })

  it('uses the highest-priority plugin template, registered in setup()', async () => {
    const plain = () => 'plain'
    const fancy = () => 'fancy'
    const themes = plugin('themes', {
      setup(cms) {
        cms.content.template({ view: 'single', for: 'core.post', component: fancy, priority: 20 })
        cms.content.template({ view: 'single', for: 'core.post', component: plain })
      },
    })
    const kernel = await bootKernel({ plugins: [themes] })
    expect(kernel.contentTemplate('single', 'core.post')).toBe(fancy)
    expect(kernel.contentTemplate('archive', 'core.post')).toBeUndefined()
  })
})
