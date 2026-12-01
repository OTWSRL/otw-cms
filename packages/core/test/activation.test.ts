import type { PluginDefinition } from '@otwdesign/sdk'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createKernel, type KernelOptions } from '../src/kernel'
import { CORE_VERSION } from '../src/version'
import { createDb, formPost, memoryLogger, ORIGIN, plugin, redirectOf, signIn } from './helpers'

const base = plugin('commerce', { name: 'Commerce' })
const addon = plugin('stripe', { name: 'Stripe', requires: { commerce: '^1.0.0' } })
const broken = plugin('broken', {
  name: 'Broken',
  setup() {
    throw new Error('boom')
  },
})

/** Several boots on one database, like several requests or instances of the app. */
function site(plugins: PluginDefinition[], extra: Partial<KernelOptions> = {}) {
  const db = createDb()
  const changes: number[] = []
  const boot = (overrides: Partial<KernelOptions> = {}) =>
    createKernel({
      db,
      plugins,
      logger: memoryLogger(),
      passwordHashing: 'fast',
      onChange: () => void changes.push(Date.now()),
      // A site that knows its address: these tests count the changes plugins make, and a
      // site with none makes one more, the first time its administrator uses the admin.
      settings: { 'site.url': ORIGIN },
      ...extra,
      ...overrides,
    })
  return { boot, changes }
}

const post = (name: string, plugin: string, cookie: string) =>
  formPost(`/api/p/core/actions/${name}`, { plugin }, { cookie })

describe('plugin activation', () => {
  it('starts with every installed plugin active and keeps the choice in the database', async () => {
    const { boot } = site([base, addon])
    const kernel = await boot()
    expect(kernel.activation).toBe('database')
    expect(kernel.active).toEqual(['commerce', 'stripe'])
    expect(kernel.plugins().map(({ id, status }) => ({ id, status }))).toEqual([
      { id: 'commerce', status: 'active' },
      { id: 'stripe', status: 'active' },
    ])
  })

  it('starts plugins installed after the first boot inactive, as WordPress does', async () => {
    const db = createDb()
    const boot = (plugins: PluginDefinition[]) =>
      createKernel({ db, plugins, logger: memoryLogger(), strict: true })
    await boot([base])
    expect((await boot([base, addon])).active).toEqual(['commerce'])
  })

  it('starts a site’s first plugin inactive too, when the site began with none', async () => {
    // As a new site from create-otw-cms, which has no plugins until one is added.
    const { boot } = site([])
    expect((await boot()).active).toEqual([])
    const later = await boot({ plugins: [base] })
    expect(later.active).toEqual([])
    expect(later.plugins().map((each) => [each.id, each.status])).toEqual([
      ['commerce', 'inactive'],
    ])
  })

  it('takes a site from before first boots were recorded as one that has booted', async () => {
    const { boot } = site([base])
    const kernel = await boot()
    // An older site: plugins on record, and no record of a first boot.
    await kernel.db.execute(sql`DELETE FROM cms_options WHERE key = 'core.plugins_initialized'`)
    expect((await boot({ plugins: [base, addon] })).active).toEqual(['commerce'])
    // And it's recorded now: deleting every row wouldn't switch everything on again.
    await kernel.db.execute(sql`DELETE FROM cms_plugins`)
    expect((await boot({ plugins: [base, addon] })).active).toEqual([])
  })

  it('deactivates and reactivates in dependency order, invalidating running kernels', async () => {
    const { boot, changes } = site([base, addon])
    const kernel = await boot()
    const { cookie } = await signIn(kernel)

    const blocked = await kernel.handleApi(post('deactivate-plugin', 'commerce', cookie))
    expect(redirectOf(kernel, blocked).flash).toEqual({
      kind: 'error',
      message: 'Stripe requires it. Deactivate that first.',
    })
    expect(await kernel.isCurrent()).toBe(true)

    for (const id of ['stripe', 'commerce']) {
      const response = await kernel.handleApi(post('deactivate-plugin', id, cookie))
      expect(redirectOf(kernel, response).flash?.kind).toBe('notice')
    }
    expect(changes).toHaveLength(2)
    expect(await kernel.isCurrent()).toBe(false)
    expect((await boot()).active).toEqual([])

    const early = await kernel.handleApi(post('activate-plugin', 'stripe', cookie))
    expect(redirectOf(kernel, early).flash).toEqual({
      kind: 'error',
      message: 'Activate Commerce first.',
    })

    for (const id of ['commerce', 'stripe']) {
      const response = await kernel.handleApi(post('activate-plugin', id, cookie))
      expect(redirectOf(kernel, response).flash).toEqual({
        kind: 'notice',
        message: `${id === 'commerce' ? 'Commerce' : 'Stripe'} activated.`,
      })
    }
    expect((await boot()).active).toEqual(['commerce', 'stripe'])
  })

  it('keeps a plugin off when it fails to boot during activation', async () => {
    const { boot, changes } = site([base, broken], { active: undefined })
    const first = await boot({ strict: false })
    const { cookie } = await signIn(first)
    // Recovery mode kept the site up; switch the broken plugin off, then try to turn it on.
    expect(first.plugins().find((p) => p.id === 'broken')).toMatchObject({
      status: 'failed',
      reason: 'Plugin "broken" failed during setup: boom',
    })
    await first.handleApi(post('deactivate-plugin', 'broken', cookie))

    const kernel = await boot({ strict: false })
    const response = await kernel.handleApi(post('activate-plugin', 'broken', cookie))
    expect(redirectOf(kernel, response).flash).toEqual({
      kind: 'error',
      message: 'Broken could not be activated. Plugin "broken" failed during setup: boom',
    })
    expect(changes).toHaveLength(1)
    expect((await boot({ strict: false })).plugins().find((p) => p.id === 'broken')?.status).toBe(
      'inactive',
    )
  })

  it('explains blockers on the plugins screen', async () => {
    const { boot } = site([base, addon])
    await boot()
    // Installed after the first boot, so it starts inactive.
    const future = plugin('future', { requires: { core: '^9.0.0' } })
    const kernel = await boot({ plugins: [base, addon, future] })
    const blockers = Object.fromEntries(kernel.plugins().map((p) => [p.id, p.blockers]))
    expect(blockers).toEqual({
      commerce: ['Stripe requires it. Deactivate that first.'],
      stripe: [],
      future: [`Requires core ^9.0.0; this site runs ${CORE_VERSION}.`],
    })
  })

  it('refuses changes when activation is pinned by configuration', async () => {
    const { boot } = site([base, addon], { active: ['commerce'] })
    const kernel = await boot()
    expect(kernel.activation).toBe('pinned')
    const { cookie } = await signIn(kernel)
    const response = await kernel.handleApi(post('activate-plugin', 'stripe', cookie))
    expect(redirectOf(kernel, response).flash?.message).toMatch(/site configuration/)
  })

  it('is limited to users who may manage plugins', async () => {
    const { boot } = site([base])
    const kernel = await boot()
    const { cookie } = await signIn(kernel, 'customer')
    expect((await kernel.handleApi(post('deactivate-plugin', 'commerce', cookie))).status).toBe(403)
  })
})
