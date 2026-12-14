import { createHash } from 'node:crypto'
import type { ApiRoute, User } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import type { Kernel } from '../src/kernel'
import { bootKernel, ORIGIN, plugin, signIn } from './helpers'

const FRONT = 'https://front.example'
const OTHER = 'https://second.example'
const BACK = `${FRONT}/back`
const VERIFIER = 'v'.repeat(64)
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')

/** A shop with something of the customer's own, something any listed site may ask, and staff's. */
const shop = plugin('shop', {
  setup(cms) {
    const seen = async (
      _request: Request,
      context: { user(): Promise<User | null>; connection: { client: string } | null },
    ) =>
      Response.json({
        user: (await context.user())?.email ?? null,
        connection: context.connection,
      })
    cms.routes.api({
      method: 'GET',
      path: '/mine',
      cors: { origins: 'listed' },
      customer: true,
      handler: seen,
    })
    cms.routes.api({ method: 'GET', path: '/listed', cors: { origins: 'listed' }, handler: seen })
    cms.routes.api({ method: 'GET', path: '/plain', handler: seen })
  },
})

async function site(addressFromProxy = false) {
  const kernel = await bootKernel({
    plugins: [shop],
    settings: { 'api.origins': `${FRONT}\n${OTHER}` },
    addressFromProxy,
    // The header the proxy in these tests writes.
    addressHeader: 'x-real-ip',
  })
  const customer = await signIn(kernel, 'customer')
  return { kernel, customer }
}

const code = async (kernel: Kernel, user: User) =>
  (
    await kernel.connections.grant(
      user,
      kernel.connections.check({
        client: FRONT,
        redirectUri: BACK,
        challenge: CHALLENGE,
        method: 'S256',
      }),
    )
  ).code

const trade = (
  kernel: Kernel,
  body: unknown,
  headers: Record<string, string> = { origin: FRONT },
) =>
  kernel.handleApi(
    new Request(`${ORIGIN}/api/p/core/connect/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  )

/** A token for the customer at FRONT, as the front's page gets one. */
async function tokenFor(kernel: Kernel, user: User): Promise<string> {
  const response = await trade(kernel, {
    code: await code(kernel, user),
    code_verifier: VERIFIER,
    redirect_uri: BACK,
  })
  return ((await response.json()) as { access_token: string }).access_token
}

const get = (kernel: Kernel, path: string, headers: Record<string, string>) =>
  kernel.handleApi(new Request(`${ORIGIN}${path}`, { headers }))

const asked = async (kernel: Kernel, path: string, headers: Record<string, string>) =>
  (await (await get(kernel, path, headers)).json()) as {
    user: string | null
    connection: { client: string } | null
  }

describe('trading a code for a token', () => {
  it('answers the site’s page with a token it can read, kept by nothing on the way', async () => {
    const { kernel, customer } = await site()
    const response = await trade(kernel, {
      code: await code(kernel, customer.user),
      code_verifier: VERIFIER,
      redirect_uri: BACK,
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe(FRONT)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = (await response.json()) as Record<string, unknown>
    expect(body.access_token).toMatch(/^otc_[A-Za-z0-9_-]{43}$/)
    expect(body.token_type).toBe('Bearer')
    expect(body.expires_in).toBeGreaterThan(29 * 86_400)
  })

  it('lets a browser ask first, from a listed site', async () => {
    const { kernel } = await site()
    const preflight = await kernel.handleApi(
      new Request(`${ORIGIN}/api/p/core/connect/token`, {
        method: 'OPTIONS',
        headers: { origin: FRONT, 'access-control-request-method': 'POST' },
      }),
    )
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe(FRONT)
  })

  it('refuses a code that isn’t good, without saying which part was wrong', async () => {
    const { kernel, customer } = await site()
    const good = async () => ({
      code: await code(kernel, customer.user),
      code_verifier: VERIFIER,
      redirect_uri: BACK,
    })
    for (const change of [
      { code_verifier: 'w'.repeat(64) },
      { redirect_uri: `${FRONT}/elsewhere` },
      { code: `occ_${'a'.repeat(43)}` },
      { code: undefined },
    ]) {
      const response = await trade(kernel, { ...(await good()), ...change })
      expect(response.status, JSON.stringify(change)).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid_grant' })
    }
    // From another listed site, or from no browser at all: the code was this site's.
    expect((await trade(kernel, await good(), { origin: OTHER })).status).toBe(400)
    expect((await trade(kernel, await good(), {})).status).toBe(400)
    // From a site that isn't listed, the request doesn't get as far as the code.
    expect((await trade(kernel, await good(), { origin: 'https://evil.example' })).status).toBe(403)
  })

  it('takes a small JSON object and nothing else', async () => {
    const { kernel } = await site()
    for (const body of ['not json', '[]', '"code"', JSON.stringify({ code: 'x'.repeat(5000) })]) {
      const response = await trade(kernel, body)
      expect(response.status, body.slice(0, 20)).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid_request' })
    }
  })
})

describe('a connected site’s token', () => {
  it('speaks for its customer on a route that takes it, from that site’s page', async () => {
    const { kernel, customer } = await site()
    const token = await tokenFor(kernel, customer.user)
    const headers = { origin: FRONT, authorization: `Bearer ${token}` }
    expect(await asked(kernel, '/api/p/shop/mine', headers)).toEqual({
      user: customer.user.email,
      connection: { client: FRONT },
    })
    expect(await asked(kernel, '/api/p/core/connect/me', headers)).toEqual({
      id: customer.user.id,
      email: customer.user.email,
      name: customer.user.name,
    })
  })

  it('opens nothing from anywhere else: another listed site, no browser, the shop’s own pages', async () => {
    const { kernel, customer } = await site()
    const token = await tokenFor(kernel, customer.user)
    const authorization = `Bearer ${token}`
    const elsewhere = await get(kernel, '/api/p/shop/mine', { origin: OTHER, authorization })
    expect(elsewhere.status).toBe(401)
    expect(elsewhere.headers.get('www-authenticate')).toBe('Bearer')
    // Without a browser's Origin, or from the shop itself, a token is not looked at.
    expect(await asked(kernel, '/api/p/shop/mine', { authorization })).toEqual({
      user: null,
      connection: null,
    })
    expect(await asked(kernel, '/api/p/shop/mine', { origin: ORIGIN, authorization })).toEqual({
      user: null,
      connection: null,
    })
  })

  it('opens only the routes that say they take one', async () => {
    const { kernel, customer } = await site()
    const token = await tokenFor(kernel, customer.user)
    const headers = { origin: FRONT, authorization: `Bearer ${token}` }
    expect(await asked(kernel, '/api/p/shop/listed', headers)).toEqual({
      user: null,
      connection: null,
    })
    expect(await asked(kernel, '/api/p/shop/plain', headers)).toEqual({
      user: null,
      connection: null,
    })
  })

  it('is turned away when it isn’t good, and an address that keeps sending wrong ones is slowed', async () => {
    const { kernel, customer } = await site(true)
    const token = await tokenFor(kernel, customer.user)
    const wrong = `otc_${'b'.repeat(43)}`
    const from = (address: string, sent: string) =>
      get(kernel, '/api/p/shop/mine', {
        origin: FRONT,
        authorization: `Bearer ${sent}`,
        'x-real-ip': address,
      })
    for (let n = 0; n < 20; n++) expect((await from('198.51.100.7', wrong)).status).toBe(401)
    expect((await from('198.51.100.7', wrong)).status).toBe(429)
    expect((await from('198.51.100.7', token)).status).toBe(200)
  })

  it('ends when the site signs out, and when the customer signs out everywhere', async () => {
    const { kernel, customer } = await site()
    const first = await tokenFor(kernel, customer.user)
    const headers = (token: string) => ({ origin: FRONT, authorization: `Bearer ${token}` })
    const revoked = await kernel.handleApi(
      new Request(`${ORIGIN}/api/p/core/connect/revoke`, {
        method: 'POST',
        headers: headers(first),
      }),
    )
    expect(await revoked.json()).toEqual({ revoked: true })
    expect((await get(kernel, '/api/p/shop/mine', headers(first))).status).toBe(401)

    const second = await tokenFor(kernel, customer.user)
    const waiting = await code(kernel, customer.user)
    await kernel.auth.signOutEverywhere(customer.user.id)
    expect((await get(kernel, '/api/p/shop/mine', headers(second))).status).toBe(401)
    // A code that was on its way to the site is no good either.
    const late = await trade(kernel, { code: waiting, code_verifier: VERIFIER, redirect_uri: BACK })
    expect(late.status).toBe(400)
  })
})

describe('declaring a route for customers’ tokens', () => {
  const boot = (route: Partial<ApiRoute>) =>
    bootKernel({
      plugins: [
        plugin('shop', {
          setup(cms) {
            cms.routes.api({
              method: 'GET',
              path: '/x',
              handler: () => Response.json({}),
              ...route,
            })
          },
        }),
      ],
    })

  it('needs cors for listed sites: a token comes from another site’s page', async () => {
    await boot({ customer: true, cors: { origins: 'listed' } })
    await boot({ customer: false })
    await expect(boot({ customer: true })).rejects.toThrow(/customers' tokens/)
    await expect(boot({ customer: true, cors: { origins: 'any' } })).rejects.toThrow(
      /customers' tokens/,
    )
    await expect(boot({ customer: 'yes' as never, cors: { origins: 'listed' } })).rejects.toThrow(
      /customers' tokens/,
    )
  })
})
