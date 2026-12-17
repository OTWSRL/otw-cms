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
    // Through a proxy beside the site, unless another connection is given.
    const ask = (
      kernel: Awaited<ReturnType<typeof bootSite>>,
      visitor: string,
      connection = '127.0.0.1',
    ) =>
      fromConnection(connection, () =>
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
      expect([await ask(named, '1.2.3.7'), await ask(named, '1.2.3.7')]).toEqual([200, 200])
      expect(await ask(named, '1.2.3.7')).toBe(429)
      expect(await ask(named, '1.2.3.8')).toBe(200)
      expect(said).not.toHaveBeenCalled()
      await client.close()

      // Ranges for the proxy: the kernel is handed them, so a CDN in them names its visitors,
      // and a private network isn't the proxy: it is counted as itself, whatever it writes.
      forgetProxySettingsSaid()
      client = new PGlite()
      const ranged = await bootSite({ plugins: [coupons] }, drizzle(client), {
        env: { CMS_TRUST_PROXY: '173.245.48.0/20', CMS_ADDRESS_HEADER: 'x-real-ip' },
      })
      const cdn = '173.245.48.9'
      expect([await ask(ranged, '1.2.3.7', cdn), await ask(ranged, '1.2.3.7', cdn)]).toEqual([
        200, 200,
      ])
      expect(await ask(ranged, '1.2.3.7', cdn)).toBe(429)
      expect(await ask(ranged, '1.2.3.8', cdn)).toBe(200)
      const lan = '10.0.0.1'
      expect([await ask(ranged, '1.2.3.7', lan), await ask(ranged, '1.2.3.8', lan)]).toEqual([
        200, 200,
      ])
      expect(await ask(ranged, '1.2.3.9', lan)).toBe(429)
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
      await ask(unnamed, '1.2.3.7')
      await ask(unnamed, '1.2.3.8')
      expect(await ask(unnamed, '1.2.3.9')).toBe(429)
    } finally {
      said.mockRestore()
      forgetProxySettingsSaid()
    }
  })

  it(
    'hands the kernel what the environment says stands in front, and no setting opens a key to this server',
    { timeout: 60_000 },
    async () => {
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
          // Without a limit of its own: what is asked of it is about the key alone.
          cms.routes.api({
            method: 'GET',
            path: '/stock',
            scope: 'orders.orders:read' as never,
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
        const ask = (
          key: string | null,
          connection: string,
          headers: Record<string, string> = {},
          path = '/stock',
        ) =>
          fromConnection(connection, () =>
            kernel.handleApi(
              new Request(`http://site.test/api/p/orders${path}`, {
                headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers },
              }),
            ),
          ).then((response) => response.status)
        return { make, ask }
      }
      try {
        const serve = {
          CMS_SUPERVISOR_URL: 'http://127.0.0.1:9',
          CMS_SUPERVISOR_TOKEN: 'token',
          CMS_TRUST_PROXY: '1',
          CMS_ADDRESS_HEADER: 'x-real-ip',
        }
        // Whatever the environment says, a key good "only from the server" can't be made, and
        // one good from an office is let in by no address of this machine, said by anything.
        const proxy = { CMS_TRUST_PROXY: '1', CMS_ADDRESS_HEADER: 'x-real-ip' }
        for (const env of [
          {},
          proxy,
          // Under cms serve, with a setting of an earlier draft beside it: not read.
          { ...serve, CMS_DIRECT: '1' },
          { CMS_DIRECT: '1' },
          { VERCEL: '1' },
        ] as Record<string, string>[]) {
          const site = await started(env)
          const told = JSON.stringify(env)
          await expect(site.make(['127.0.0.1']), told).rejects.toThrow(
            'A key’s list takes addresses of the internet only',
          )
          const office = await site.make(['1.2.3.9'])
          expect(await site.ask(office.key, '127.0.0.1'), told).toBe(403)
          expect(await site.ask(office.key, '127.0.0.1', { 'x-real-ip': '127.0.0.1' }), told).toBe(
            403,
          )
          expect(await site.ask(office.key, '10.0.0.5', { 'x-real-ip': '10.0.0.5' }), told).toBe(
            403,
          )
          if (env.CMS_TRUST_PROXY) {
            // Behind a proxy, and under cms serve: the office is who the named header says.
            expect(await site.ask(office.key, '127.0.0.1', { 'x-real-ip': '1.2.3.9' }), told).toBe(
              200,
            )
            expect(await site.ask(office.key, '127.0.0.1', { 'x-real-ip': '100::1' }), told).toBe(
              403,
            )
            // Why, for the operator: under cms serve, its own log and its environment.
            const why = said.mock.calls.map(([line]) => String(line)).join('\n')
            if (env.CMS_SUPERVISOR_URL) {
              expect(why).toContain('because cms serve did not name the visitor')
            }
            expect(
              await site.ask(office.key, '127.0.0.1', { 'x-forwarded-for': '1.2.3.9' }),
              told,
            ).toBe(403)
          } else {
            // With no proxy told of, it is the connection, whatever a header says.
            expect(await site.ask(office.key, '1.2.3.9'), told).toBe(200)
            expect(
              await site.ask(office.key, '5.6.7.20', { 'x-forwarded-for': '1.2.3.9' }),
              told,
            ).toBe(403)
          }
          if (!env.VERCEL) continue
          // VERCEL=1 switches no header on: a visitor is counted by the connection, whatever
          // X-Forwarded-For each request writes, and the start says what to set.
          const guest = (n: number) =>
            site.ask(null, '5.6.7.30', { 'x-forwarded-for': `4.3.2.${n}` }, '/list')
          expect([await guest(1), await guest(2), await guest(3)]).toEqual([200, 200, 429])
          expect(said.mock.calls.map(([line]) => String(line)).join('\n')).toContain(
            '[cms] VERCEL=1, and the site was told of no proxy.',
          )
        }
      } finally {
        said.mockRestore()
        forgetProxySettingsSaid()
        await Promise.all(clients.map((each) => each.close()))
      }
    },
  )
})
