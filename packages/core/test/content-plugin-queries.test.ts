import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { Kernel } from '../src/kernel'
import { bootKernel } from './helpers'

/** Posts that a shop keeps a price, a SKU and a stock count for, in a table of its own. */
async function shop() {
  const kernel = await bootKernel({ plugins: [] })
  await kernel.db.execute(sql`
    CREATE TABLE shop_products (
      entry_id uuid PRIMARY KEY REFERENCES cms_entries (id) ON DELETE CASCADE,
      price integer NOT NULL, sku text NOT NULL, stock integer NOT NULL
    )
  `)
  const add = async (title: string, price: number | null, sku = '', stock = 1) => {
    const entry = await kernel.content.create('core.post', { title, status: 'published' })
    if (price !== null) {
      await kernel.db.execute(
        sql`INSERT INTO shop_products VALUES (${entry.id}, ${price}, ${sku}, ${stock})`,
      )
    }
    return entry
  }
  await add('Chair', 4000, 'CH-1', 3)
  await add('Lamp', 1500, 'LA-9', 0)
  await add('Desk', 9000, 'DE-4', 2)
  await add('Leaflet', null)
  return kernel
}

const titles = async (kernel: Kernel, query: object) =>
  (await kernel.content.list({ type: 'core.post', ...query })).entries.map((entry) => entry.title)

const byPrice = {
  by: sql`sp.price`,
  join: { table: sql`shop_products AS sp`, on: sql`sp.entry_id = cms_entries.id` },
}
const inStock = sql`cms_entries.id IN (SELECT entry_id FROM shop_products WHERE stock > 0)`

describe('a plugin’s own order for a list of entries', () => {
  it('sorts by its table’s value, lowest first unless told, entries without one last or first', async () => {
    const kernel = await shop()
    expect(await titles(kernel, { sort: byPrice })).toEqual(['Lamp', 'Chair', 'Desk', 'Leaflet'])
    expect(await titles(kernel, { sort: byPrice, order: 'desc' })).toEqual([
      'Leaflet',
      'Desk',
      'Chair',
      'Lamp',
    ])
    expect(await titles(kernel, { sort: byPrice, limit: 2, offset: 1 })).toEqual(['Chair', 'Desk'])
    // The total is still every entry's: the table adds none and hides none.
    expect((await kernel.content.list({ type: 'core.post', sort: byPrice, limit: 1 })).total).toBe(
      4,
    )
  })

  it('orders a search and a filter the same way', async () => {
    const kernel = await shop()
    expect(await titles(kernel, { sort: byPrice, where: inStock })).toEqual(['Chair', 'Desk'])
    expect(await titles(kernel, { sort: byPrice, order: 'desc', where: inStock })).toEqual([
      'Desk',
      'Chair',
    ])
    expect(await titles(kernel, { sort: byPrice, search: 'chair lamp'.split(' ')[1] })).toEqual([
      'Lamp',
    ])
  })
})

describe('a plugin’s own condition on a list of entries', () => {
  it('narrows the list, and its total, with the rest of the query', async () => {
    const kernel = await shop()
    const list = await kernel.content.list({ type: 'core.post', where: inStock })
    expect(list.total).toBe(2)
    expect(list.entries.map((entry) => entry.title).sort()).toEqual(['Chair', 'Desk'])
    expect(await titles(kernel, { where: inStock, search: 'desk' })).toEqual(['Desk'])
    expect(
      (await kernel.content.list({ type: 'core.post', where: inStock, count: 'capped' })).total,
    ).toBe(2)
    expect(
      (await kernel.content.list({ type: 'core.post', where: inStock, status: 'draft' })).total,
    ).toBe(0)
  })
})

describe('what a plugin finds for a search as well', () => {
  it('is found beside the words, such as a SKU', async () => {
    const kernel = await shop()
    const bySku = (text: string) =>
      sql`cms_entries.id IN (SELECT entry_id FROM shop_products WHERE sku = ${text})`
    expect(await titles(kernel, { search: 'LA-9' })).toEqual([])
    expect(await titles(kernel, { search: 'LA-9', searchAlso: bySku('LA-9') })).toEqual(['Lamp'])
    // A word that is in a title still finds it, and a SKU's own entry beside it.
    expect((await titles(kernel, { search: 'chair', searchAlso: bySku('DE-4') })).sort()).toEqual([
      'Chair',
      'Desk',
    ])
    // Without words there is no search for it to add to.
    expect(await titles(kernel, { searchAlso: bySku('LA-9') })).toHaveLength(4)
  })
})

describe('what isn’t SQL', () => {
  it('is refused: text put together would be someone’s input in the query', async () => {
    const kernel = await shop()
    const list = (query: object) => kernel.content.list({ type: 'core.post', ...query } as never)
    await expect(list({ where: "status = 'published'" })).rejects.toThrow('where takes SQL')
    await expect(list({ searchAlso: 'sku = 1' })).rejects.toThrow('searchAlso takes SQL')
    await expect(list({ sort: { by: 'price' } })).rejects.toThrow('sort takes SQL')
    await expect(
      list({ sort: { by: sql`sp.price`, join: { table: 'shop_products', on: sql`true` } } }),
    ).rejects.toThrow('sort takes SQL')
    await expect(list({ sort: byPrice, orderBy: 'tree' })).rejects.toThrow('own order')
  })
})
