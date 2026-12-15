import { PGlite } from '@electric-sql/pglite'
import { defineAdmin, definePlugin } from '@otwdesign/sdk'
import { drizzle } from 'drizzle-orm/pglite'
import { fromConnection } from '@otwdesign/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bootSite } from '../src/runtime/boot'
import { forgetProxySettingsSaid } from '../src/runtime/settings'

const recipes = definePlugin({
  id: 'recipes',
  version: '1.0.0',
  setup(cms) {
    cms.routes.page({ name: 'recipe', path: '/recipes/:slug', component: () => null })
  },
})

let client: PGlite | undefined
afterEach(() => client?.close())

describe('bootSite', () => {
  it('moves plugin pages to the paths the site gives them', async () => {
    client = new PGlite()
    const site = { plugins: [recipes], routes: { 'recipes.recipe': '/cook/:slug' } }
    const kernel = await bootSite(site, drizzle(client), { env: {} })
    expect(kernel.url('recipes.recipe', { slug: 'soup' })).toBe('/cook/soup')
    expect(await kernel.resolvePage('/cook/soup')).not.toBeNull()
    expect(await kernel.resolvePage('/recipes/soup')).toBeNull()
  })

  it("boots the plugins' admin entries where the site module has them, and only there", async () => {
    const admin = defineAdmin(recipes, (cms) => {
      cms.admin.page({
        name: 'recipes',
        path: '/',
        title: 'Recipes',
        capability: 'core.access_admin',
        component: () => null,
      })
    })
    client = new PGlite()
    const db = drizzle(client)
    const withAdmin = await bootSite({ plugins: [recipes], admin: [admin] }, db, { env: {} })
    expect(withAdmin.adminUrl('recipes.recipes')).toBe('/admin/recipes')
    const storefront = await bootSite({ plugins: [recipes] }, db, { env: {} })
    expect(() => storefront.adminUrl('recipes.recipes')).toThrow('Unknown route')
  })

  it('hands the kernel what the environment says of the proxy in front, and says what is wrong once', async () => {
    const coupons = definePlugin({
      id: 'coupons',
      version: '1.0.0',
      setup(cms) {
        cms.routes.api({
          method: 'GET',
          path: '/try',
          rateLimit: { limit: 2, windowSeconds: 3600 },
          handler: () => Response.json({ ok: true }),
        })
      },
    })
    const ask = (kernel: Awaited<ReturnType<typeof bootSite>>, visitor: string) =>
      fromConnection('10.0.0.1', () =>
        kernel.handleApi(
          new Request('http://site.test/api/p/coupons/try', { headers: { 'x-real-ip': visitor } }),
        ),
      ).then((response) => response.status)
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // The header named: each visitor behind the proxy is counted apart, and nothing is said.
      forgetProxySettingsSaid()
      client = new PGlite()
      const named = await bootSite({ plugins: [coupons] }, drizzle(client), {
        env: { CMS_TRUST_PROXY: '1', CMS_ADDRESS_HEADER: 'x-real-ip' },
      })
      expect([await ask(named, '203.0.113.7'), await ask(named, '203.0.113.7')]).toEqual([200, 200])
      expect(await ask(named, '203.0.113.7')).toBe(429)
      expect(await ask(named, '203.0.113.8')).toBe(200)
      expect(said).not.toHaveBeenCalled()
      await client.close()

      // No header named: everyone is the proxy. Said by the boot, once, and not again by the
      // kernel it starts (a site has one kernel for each of its route bundles).
      forgetProxySettingsSaid()
      client = new PGlite()
      const unnamed = await bootSite({ plugins: [coupons] }, drizzle(client), {
        env: { CMS_TRUST_PROXY: '1' },
      })
      const startLines = () =>
        said.mock.calls
          .map(([line]) => String(line))
          .filter((line) => line.includes('The site is behind a proxy it trusts'))
      expect(startLines()).toHaveLength(1)
      await bootSite({ plugins: [coupons] }, drizzle(new PGlite()), {
        env: { CMS_TRUST_PROXY: '1' },
      })
      expect(startLines()).toHaveLength(1)
      await ask(unnamed, '203.0.113.7')
      await ask(unnamed, '203.0.113.8')
      expect(await ask(unnamed, '203.0.113.9')).toBe(429)
    } finally {
      said.mockRestore()
      forgetProxySettingsSaid()
    }
  })

  it('hands the kernel what the environment says stands in front: nothing, cms serve, or Vercel', async () => {
    const orders = definePlugin({
      id: 'orders',
      version: '1.0.0',
      setup(cms) {
        // Names a real plugin would declare to TypeScript; here they are only strings.
        cms.auth.capability('orders.view' as never, { label: 'View orders' })
        cms.auth.scope('orders.orders:read' as never, {
          label: 'Read orders',
          capability: 'orders.view' as never,
        })
        cms.routes.api({
          method: 'GET',
          path: '/list',
          scope: 'orders.orders:read' as never,
          rateLimit: { limit: 2, windowSeconds: 3600 },
          handler: () => Response.json({ ok: true }),
        })
      },
    })
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    // This test closes the databases it opens itself.
    client = undefined
    const clients: PGlite[] = []
    /** A site started with `env`, and whether a key good "only from the server" can be made there. */
    const started = async (env: Record<string, string>) => {
      forgetProxySettingsSaid()
      const pglite = new PGlite()
      clients.push(pglite)
      const kernel = await bootSite({ plugins: [orders] }, drizzle(pglite), { env })
      const owner = await kernel.auth.createUser({
        email: 'owner@site.test',
        role: 'administrator',
        password: 'correct horse battery staple',
      })
      const make = (allowedAddresses: string[]) =>
        kernel.apiKeys.create(owner, {
          name: 'Job',
          scopes: ['orders.orders:read'],
          allowedAddresses,
        })
      const ask = (key: string | null, connection: string, headers: Record<string, string> = {}) =>
        fromConnection(connection, () =>
          kernel.handleApi(
            new Request('http://site.test/api/p/orders/list', {
              headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers },
            }),
          ),
        ).then((response) => response.status)
      return { make, ask }
    }
    try {
      // Told nothing: such a key can't be made.
      const untold = await started({})
      await expect(untold.make(['127.0.0.1'])).rejects.toThrow('CMS_DIRECT=1')

      // CMS_DIRECT=1: made, and good from the server itself; said back at the start.
      const direct = await started({ CMS_DIRECT: '1' })
      const job = await direct.make(['127.0.0.1'])
      expect(await direct.ask(job.key, '127.0.0.1')).toBe(200)
      expect(await direct.ask(job.key, '127.0.0.1', { 'x-real-ip': '203.0.113.7' })).toBe(403)
      expect(said.mock.calls.map(([line]) => String(line)).join('\n')).toContain(
        '[cms] CMS_DIRECT=1: the site takes it that nothing stands in front of it',
      )

      // Under cms serve that was told the same: its header's word for a local caller is good.
      const serve = {
        CMS_SUPERVISOR_URL: 'http://127.0.0.1:9',
        CMS_SUPERVISOR_TOKEN: 'token',
        CMS_TRUST_PROXY: '1',
        CMS_ADDRESS_HEADER: 'x-real-ip',
      }
      const vouched = await started({ ...serve, CMS_DIRECT: '1' })
      const local = await vouched.make(['127.0.0.1'])
      expect(await vouched.ask(local.key, '127.0.0.1', { 'x-real-ip': '127.0.0.1' })).toBe(200)
      expect(await vouched.ask(local.key, '127.0.0.1', { 'x-real-ip': '100::1' })).toBe(403)
      // And under one that was told nothing, no header's word for this server is.
      const plain = await started({ ...serve, CMS_DIRECT: '' })
      await expect(plain.make(['127.0.0.1'])).rejects.toThrow('Behind a proxy')

      // VERCEL=1 where requests arrive straight from the internet: counted by the connection,
      // whatever X-Forwarded-For each one writes.
      const notVercel = await started({ VERCEL: '1' })
      const guest = (n: number) =>
        notVercel.ask(null, '198.51.100.20', { 'x-forwarded-for': `192.0.2.${n}` })
      expect([await guest(1), await guest(2), await guest(3)]).toEqual([200, 200, 429])
    } finally {
      said.mockRestore()
      forgetProxySettingsSaid()
      await Promise.all(clients.map((each) => each.close()))
    }
  })
})
