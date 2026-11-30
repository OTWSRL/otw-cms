import { ENTRY_COUNT_CAP } from '@otwdesign/sdk'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { Kernel } from '../src/kernel'
import { bootKernel } from './helpers'

/** More published posts than the cap, added as a big import would add them. */
async function many(kernel: Kernel, total = ENTRY_COUNT_CAP + 50) {
  await kernel.db.execute(sql`
    INSERT INTO cms_entries (type, status, slug, title, published_at, created_at)
    SELECT 'core.post', 'published', 'bulk-' || g,
           'Post ' || CASE WHEN g % 2 = 0 THEN 'even ' ELSE 'odd ' END || g,
           now() - make_interval(mins => g), now() - make_interval(mins => g)
      FROM generate_series(1, ${total}::int) AS g
  `)
  return total
}

describe('how a list counts its matches', () => {
  it('counts every match unless told otherwise, from the kept totals when they answer', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const { content } = kernel
    const total = await many(kernel)
    await content.create('core.post', { title: 'A draft' })
    const all = await content.list({ type: 'core.post', limit: 5 })
    expect(all.total).toBe(total + 1)
    expect(all.entries).toHaveLength(5)
    expect((await content.list({ type: 'core.post', status: 'published', limit: 1 })).total).toBe(
      total,
    )
    expect((await content.list({ type: 'core.post', status: 'draft', limit: 1 })).total).toBe(1)
    // Past the last page there is no row for the total to ride on; it's still right.
    const past = await content.list({ type: 'core.post', limit: 5, offset: total + 100 })
    expect(past).toEqual({ entries: [], total: total + 1 })
    // A search is counted, not read from the totals: half the titles say even.
    expect((await content.list({ type: 'core.post', search: 'even', limit: 1 })).total).toBe(
      Math.floor(total / 2),
    )
  }, 60_000)

  it('stops at the cap when asked to, which says "more than"', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const { content } = kernel
    const total = await many(kernel)
    // Every title has the word: more matches than the cap.
    const search = await content.list({
      type: 'core.post',
      search: 'post',
      limit: 3,
      count: 'capped',
    })
    expect(search.total).toBe(ENTRY_COUNT_CAP + 1)
    expect(search.entries.map((entry) => entry.title)).toEqual([
      'Post odd 1',
      'Post even 2',
      'Post odd 3',
    ])
    // The same search counted to the end.
    expect((await content.list({ type: 'core.post', search: 'post', limit: 1 })).total).toBe(total)
    // Under the cap it's the number itself.
    const few = await content.list({
      type: 'core.post',
      search: `odd ${total - 1}`,
      limit: 5,
      count: 'capped',
    })
    expect(few.total).toBe(1)
    // What the kept totals answer is exact either way: it costs nothing to say.
    expect((await content.list({ type: 'core.post', limit: 1, count: 'capped' })).total).toBe(total)
  }, 60_000)

  it('doesn’t count when asked not to', async () => {
    const kernel = await bootKernel({ plugins: [] })
    await many(kernel, 30)
    const page = await kernel.content.list({ type: 'core.post', limit: 20, count: 'none' })
    expect(page.total).toBe(20)
    expect(page.entries).toHaveLength(20)
    const found = await kernel.content.list({
      type: 'core.post',
      search: 'even',
      limit: 4,
      count: 'none',
    })
    expect(found.total).toBe(4)
    await expect(
      kernel.content.list({ type: 'core.post', count: 'roughly' as never }),
    ).rejects.toThrow('Count entries')
  })

  it('orders a search, a term and a custom field as it orders everything else', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const { content } = kernel
    await many(kernel, 40)
    const titles = async (query: object) =>
      (await content.list({ type: 'core.post', limit: 3, ...query })).entries.map(
        (entry) => entry.title,
      )
    expect(await titles({ search: 'even' })).toEqual(['Post even 2', 'Post even 4', 'Post even 6'])
    expect(await titles({ search: 'even', order: 'asc' })).toEqual([
      'Post even 40',
      'Post even 38',
      'Post even 36',
    ])
    expect(await titles({ search: 'even', orderBy: 'title' })).toEqual([
      'Post even 10',
      'Post even 12',
      'Post even 14',
    ])
    expect(await titles({ search: 'even', offset: 3 })).toEqual([
      'Post even 8',
      'Post even 10',
      'Post even 12',
    ])
  })
})

describe('a public archive on a big site', () => {
  it('ends at the cap, newest first, whatever page is asked for', async () => {
    const kernel = await bootKernel({ plugins: [] })
    await many(kernel)
    const first = await kernel.resolveContent('/', {}, null)
    const perPage = first?.view !== 'single' ? first!.props.items.length : 0
    expect(first?.view !== 'single' && first?.props.total).toBe(ENTRY_COUNT_CAP)
    expect(first?.view !== 'single' && first?.props.pages).toBe(ENTRY_COUNT_CAP / perPage)
    const last = await kernel.resolveContent('/', { page: String(ENTRY_COUNT_CAP / perPage) }, null)
    expect(last?.view !== 'single' && last?.props.items).toHaveLength(perPage)
    const beyond = await kernel.resolveContent(
      '/',
      { page: String(ENTRY_COUNT_CAP / perPage + 1) },
      null,
    )
    expect(beyond?.view !== 'single' && beyond?.props.items).toEqual([])
    expect(beyond?.view !== 'single' && beyond?.props.pages).toBe(ENTRY_COUNT_CAP / perPage)
  }, 60_000)
})

describe('term lists without their counts', () => {
  it('leave the counting out, for a checklist or a dropdown', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const { content } = kernel
    const news = await content.createTerm('core.category', { name: 'News' })
    await content.createTerm('core.category', { name: 'Local', parentId: news.id })
    const plain = await content.listTerms({ taxonomy: 'core.category', counts: false })
    expect(plain.counts).toEqual([])
    expect(plain.terms.map((term) => term.name)).toContain('News')
    const tree = await content.listTerms({
      taxonomy: 'core.category',
      orderBy: 'tree',
      counts: false,
    })
    expect(tree.counts).toEqual([])
    expect(tree.depths).toContain(1)
    // With them, as before.
    const counted = await content.listTerms({ taxonomy: 'core.category' })
    expect(counted.counts).toHaveLength(counted.terms.length)
    await expect(
      content.listTerms({ taxonomy: 'core.category', counts: false, hideEmpty: true }),
    ).rejects.toThrow('need the counts')
    await expect(
      content.listTerms({ taxonomy: 'core.category', counts: false, orderBy: 'count' }),
    ).rejects.toThrow('need the counts')
  })
})

describe('a category and its children, from the kept tree', () => {
  it('follows terms as they are made, moved and deleted', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const { content } = kernel
    const news = await content.createTerm('core.category', { name: 'News' })
    const sport = await content.createTerm('core.category', { name: 'Sport' })
    const post = await content.create('core.post', { title: 'Cup final', status: 'published' })
    const inNews = async () =>
      (
        await content.list({ type: 'core.post', terms: { 'core.category': [news.id] } })
      ).entries.map((entry) => entry.title)
    await content.setEntryTerms(post.id, 'core.category', { ids: [sport.id] })
    expect(await inNews()).toEqual([])
    // A child made after the tree was first read.
    const football = await content.createTerm('core.category', {
      name: 'Football',
      parentId: news.id,
    })
    await content.setEntryTerms(post.id, 'core.category', { ids: [football.id] })
    expect(await inNews()).toEqual(['Cup final'])
    // A grandchild, then moved out from under News.
    const cup = await content.createTerm('core.category', { name: 'Cup', parentId: football.id })
    await content.setEntryTerms(post.id, 'core.category', { ids: [cup.id] })
    expect(await inNews()).toEqual(['Cup final'])
    await content.updateTerm(football.id, { parentId: sport.id })
    expect(await inNews()).toEqual([])
    await content.updateTerm(football.id, { parentId: news.id })
    await content.deleteTerm(cup.id)
    expect(await inNews()).toEqual([])
  })

  it('matches nothing for a term that isn’t the taxonomy’s, or isn’t one', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const { content } = kernel
    const news = await content.createTerm('core.category', { name: 'News' })
    const tag = await content.createTerm('core.tag', { name: 'cup' })
    const post = await content.create('core.post', { title: 'Cup final', status: 'published' })
    await content.setEntryTerms(post.id, 'core.category', { ids: [news.id] })
    await content.setEntryTerms(post.id, 'core.tag', { ids: [tag.id] })
    const count = async (terms: object) => (await content.list({ type: 'core.post', terms })).total
    expect(await count({ 'core.category': [news.id] })).toBe(1)
    expect(await count({ 'core.tag': [tag.id] })).toBe(1)
    expect(await count({ 'core.category': [news.id], 'core.tag': [tag.id] })).toBe(1)
    // A tag's id named as a category, and the other way round.
    expect(await count({ 'core.category': [tag.id] })).toBe(0)
    expect(await count({ 'core.tag': [news.id] })).toBe(0)
    expect(await count({ 'core.category': ['00000000-0000-4000-8000-000000000000'] })).toBe(0)
    expect(await count({ 'core.category': ['not-an-id'] })).toBe(0)
  })

  it('sees inside a transaction what it made there, and keeps none of it if it rolls back', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const { content } = kernel
    const news = await content.createTerm('core.category', { name: 'News' })
    const post = await content.create('core.post', { title: 'Cup final', status: 'published' })
    const inNews = async () =>
      (await content.list({ type: 'core.post', terms: { 'core.category': [news.id] } })).total
    expect(await inNews()).toBe(0)
    await expect(
      kernel.transaction(async () => {
        const child = await content.createTerm('core.category', { name: 'Cups', parentId: news.id })
        await content.setEntryTerms(post.id, 'core.category', { ids: [child.id] })
        expect(await inNews()).toBe(1)
        throw new Error('undo')
      }),
    ).rejects.toThrow('undo')
    expect(await inNews()).toBe(0)
  })
})

describe('the indexes a big site reads its lists and slugs from', () => {
  it('are there after the migrations, and slugs stay unique', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const result = (await kernel.db.execute(sql`
      SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'cms_entries'
    `)) as unknown as { rows: { indexname: string; indexdef: string }[] }
    const defs = new Map(result.rows.map((row) => [row.indexname, row.indexdef]))
    expect(defs.get('cms_entries_live_date_idx')).toContain("WHERE (status <> 'trash'::text)")
    expect(defs.get('cms_entries_live_title_idx')).toContain('lower(title)')
    expect(defs.get('cms_entries_slug_key')).toContain('UNIQUE')
    expect(defs.get('cms_entries_slug_key')).toContain('text_pattern_ops')
    expect(defs.get('cms_entries_trashed_idx')).toContain("WHERE (status = 'trash'::text)")
    const a = await kernel.content.create('core.post', { title: 'Same', status: 'published' })
    const b = await kernel.content.create('core.post', { title: 'Same', status: 'published' })
    expect([a.slug, b.slug]).toEqual(['same', 'same-2'])
    await expect(
      kernel.db.execute(sql`UPDATE cms_entries SET slug = 'same' WHERE id = ${b.id}`),
    ).rejects.toThrow()
  })
})
