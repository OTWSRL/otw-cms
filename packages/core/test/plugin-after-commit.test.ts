import type { PluginContext } from '@otwdesign/sdk'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { bootKernel, memoryLogger, plugin } from './helpers'

function shop() {
  const state = { cms: undefined as PluginContext | undefined }
  const definition = plugin('shop', {
    setup(cms) {
      state.cms = cms
      cms.routes.page({
        name: 'cart',
        path: '/cart',
        load: () => ({ lines: 2 }),
        metadata: ({ data }) => {
          described++
          return { title: `Cart (${data.lines})`, canonical: '/cart' }
        },
        component: () => null,
      })
    },
  })
  let described = 0
  return { definition, cms: () => state.cms!, described: () => described }
}

describe('cms.afterCommit()', () => {
  it('runs once the outermost transaction commits, in order, and at once outside one', async () => {
    const { definition, cms } = shop()
    await bootKernel({ plugins: [definition] })
    const ran: string[] = []
    await cms().afterCommit(() => void ran.push('outside'))
    expect(ran).toEqual(['outside'])
    await cms().transaction(async () => {
      await cms().afterCommit(() => void ran.push('first'))
      await cms().transaction(async () => {
        await cms().afterCommit(async () => void ran.push('nested'))
      })
      expect(ran).toEqual(['outside'])
    })
    expect(ran).toEqual(['outside', 'first', 'nested'])
  })

  it('never runs for a transaction that rolls back', async () => {
    const { definition, cms } = shop()
    await bootKernel({ plugins: [definition] })
    const ran: string[] = []
    await expect(
      cms().transaction(async () => {
        await cms().afterCommit(() => void ran.push('never'))
        throw new Error('undo')
      }),
    ).rejects.toThrow('undo')
    expect(ran).toEqual([])
  })

  it('logs what it throws under the plugin, and the saved data stays saved', async () => {
    const { definition, cms } = shop()
    const logger = memoryLogger()
    const kernel = await bootKernel({ plugins: [definition], logger })
    await expect(
      cms().transaction(async () => {
        await cms().db.execute(sql`CREATE TABLE shop_done (id int)`)
        await cms().afterCommit(() => {
          throw new Error('the cache is down')
        })
      }),
    ).resolves.toBeUndefined()
    await expect(kernel.db.execute(sql`SELECT * FROM shop_done`)).resolves.toBeDefined()
    expect(logger.entries).toContainEqual(
      expect.objectContaining({
        level: 'error',
        message: 'What a plugin ran after its transaction threw',
        context: expect.objectContaining({ plugin: 'shop' }),
      }),
    )
  })
})

describe('cms.routes.origin()', () => {
  it('is the site’s own address once it has one', async () => {
    const { definition, cms } = shop()
    await bootKernel({ plugins: [definition] })
    expect(cms().routes.origin()).toBeNull()
    const set = shop()
    await bootKernel({
      plugins: [set.definition],
      settings: { 'site.url': 'https://example.com/blog/' },
    })
    expect(set.cms().routes.origin()).toBe('https://example.com')
  })
})

describe('a plugin page’s metadata', () => {
  it('is worked out once, however often the render asks', async () => {
    const { definition, described } = shop()
    const kernel = await bootKernel({ plugins: [definition] })
    const page = await kernel.resolvePage('/cart')
    expect(await page!.metadata()).toEqual({ title: 'Cart (2)', canonical: '/cart' })
    expect(await page!.metadata()).toEqual({ title: 'Cart (2)', canonical: '/cart' })
    expect(described()).toBe(1)
  })
})

describe('content pages’ one address', () => {
  it('is the entry’s permalink, and each page of an archive its own', async () => {
    const kernel = await bootKernel({ plugins: [] })
    for (let i = 1; i <= 12; i++) {
      await kernel.content.create('core.post', { title: `Post ${i}`, status: 'published' })
    }
    const single = await kernel.resolveContent('/post-3', { utm_source: 'mail' }, null)
    expect(single?.metadata.canonical).toBe('/post-3')
    expect((await kernel.resolveContent('/', {}, null))?.metadata.canonical).toBe('/')
    expect((await kernel.resolveContent('/', { page: '2' }, null))?.metadata.canonical).toBe(
      '/?page=2',
    )
  })
})
