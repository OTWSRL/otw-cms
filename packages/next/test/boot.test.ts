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
})
