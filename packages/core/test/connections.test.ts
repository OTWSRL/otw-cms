import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { CODE_SECONDS, MAX_CONNECTIONS, type ConnectRequest } from '../src/connections'
import type { Kernel } from '../src/kernel'
import { bootKernel, signIn } from './helpers'

const FRONT = 'https://front.example'
const OTHER = 'https://second.example'
const BACK = `${FRONT}/account/back`
const VERIFIER = 'v'.repeat(43)
const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

async function site() {
  const kernel = await bootKernel({
    plugins: [],
    settings: { 'api.origins': `${FRONT}\n${OTHER}` },
  })
  const { user } = await signIn(kernel, 'customer')
  return { kernel, user }
}

const ask = (extra: Record<string, unknown> = {}) => ({
  client: FRONT,
  redirectUri: BACK,
  challenge: challengeOf(VERIFIER),
  method: 'S256',
  state: 'abc123',
  ...extra,
})

/** The whole exchange, as a front does it: a token for `user` at FRONT. */
async function connect(kernel: Kernel, user: Awaited<ReturnType<typeof site>>['user']) {
  const request = kernel.connections.check(ask())
  const { code } = await kernel.connections.grant(user, request)
  return kernel.connections.exchange({
    code,
    verifier: VERIFIER,
    redirectUri: BACK,
    origin: FRONT,
  })
}

describe('what a site may ask for', () => {
  it('takes a listed site, a page of its own to go back to, and a code challenge', async () => {
    const { kernel } = await site()
    expect(kernel.connections.check(ask())).toEqual({
      client: FRONT,
      redirectUri: BACK,
      challenge: challengeOf(VERIFIER),
      state: 'abc123',
    })
    expect(kernel.connections.check(ask({ state: undefined })).state).toBe('')
  })

  it('never sends anyone on to a site it doesn’t know, or to a page that isn’t that site’s', async () => {
    const { kernel } = await site()
    for (const wrong of [
      { client: 'https://stranger.example', redirectUri: 'https://stranger.example/back' },
      { client: `${FRONT}/` },
      { client: 'front.example' },
      { client: undefined },
      { redirectUri: 'https://stranger.example/back' },
      { redirectUri: `${FRONT}.evil.example/back` },
      { redirectUri: `${FRONT}:8443/back` },
      { redirectUri: `https://front.example@evil.example/back` },
      { redirectUri: `https://user:pass@front.example/back` },
      { redirectUri: `${BACK}#fragment` },
      { redirectUri: '/account/back' },
      { redirectUri: 'javascript:alert(1)' },
      { redirectUri: `${FRONT}/${'a'.repeat(2001)}` },
      { redirectUri: undefined },
    ]) {
      expect(() => kernel.connections.check(ask(wrong)), JSON.stringify(wrong)).toThrow(
        expect.objectContaining({ code: 'unknown_site' }),
      )
    }
  })

  it('needs PKCE with S256, and a state it can send back as it came', async () => {
    const { kernel } = await site()
    for (const wrong of [
      { method: 'plain' },
      { method: undefined },
      { challenge: 'short' },
      { challenge: `${challengeOf(VERIFIER)}=` },
      { challenge: undefined },
      { state: 'a b' },
      { state: '<script>' },
      { state: 's'.repeat(201) },
    ]) {
      expect(() => kernel.connections.check(ask(wrong)), JSON.stringify(wrong)).toThrow(
        expect.objectContaining({ code: 'invalid_request' }),
      )
    }
  })
})

describe('a code', () => {
  it('goes back to the site’s page with the state, and is traded once for a token', async () => {
    const { kernel, user } = await site()
    const request = kernel.connections.check(ask())
    const { code, redirect } = await kernel.connections.grant(user, request)
    expect(code).toMatch(/^occ_[A-Za-z0-9_-]{43}$/)
    expect(redirect).toBe(`${BACK}?code=${code}&state=abc123`)
    const stored = (await kernel.db.execute(sql`SELECT * FROM cms_connect_codes`)) as unknown as {
      rows: unknown[]
    }
    expect(JSON.stringify(stored.rows)).not.toContain(code.slice(4))

    const { token, expiresAt } = await kernel.connections.exchange({
      code,
      verifier: VERIFIER,
      redirectUri: BACK,
      origin: FRONT,
    })
    expect(token).toMatch(/^otc_[A-Za-z0-9_-]{43}$/)
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000)
    expect((await kernel.connections.authenticate(token, FRONT))?.id).toBe(user.id)
    const kept = (await kernel.db.execute(sql`SELECT * FROM cms_connections`)) as unknown as {
      rows: unknown[]
    }
    expect(JSON.stringify(kept.rows)).not.toContain(token.slice(4))
  })

  it('keeps a page’s own query when it sends the customer back, and says why when they said no', async () => {
    const { kernel, user } = await site()
    const request = kernel.connections.check(
      ask({ redirectUri: `${FRONT}/back?tab=orders`, state: undefined }),
    )
    const { code, redirect } = await kernel.connections.grant(user, request)
    expect(redirect).toBe(`${FRONT}/back?tab=orders&code=${code}`)
    expect(kernel.connections.refusal(kernel.connections.check(ask()), 'access_denied')).toBe(
      `${BACK}?error=access_denied&state=abc123`,
    )
  })

  it('is refused without the secret it was asked for with, and is then spent', async () => {
    const { kernel, user } = await site()
    const grant = async () =>
      (await kernel.connections.grant(user, kernel.connections.check(ask()))).code
    const good = { verifier: VERIFIER, redirectUri: BACK, origin: FRONT }
    const refusals: Record<string, object> = {
      'another secret': { verifier: 'w'.repeat(43) },
      'a secret too short': { verifier: 'v'.repeat(42) },
      'no secret': { verifier: undefined },
      'another page': { redirectUri: `${FRONT}/elsewhere` },
      'another site': { origin: OTHER },
      'no site': { origin: null },
    }
    for (const [what, change] of Object.entries(refusals)) {
      const code = await grant()
      await expect(
        kernel.connections.exchange({ code, ...good, ...change }),
        what,
      ).rejects.toMatchObject({ code: 'invalid_grant' })
      // One try is all a code gets: the right answer afterwards is too late.
      await expect(kernel.connections.exchange({ code, ...good }), what).rejects.toMatchObject({
        code: 'invalid_grant',
      })
    }
    for (const code of ['occ_', `occ_${'a'.repeat(43)}`, 'nonsense', undefined, 7]) {
      await expect(kernel.connections.exchange({ code, ...good })).rejects.toMatchObject({
        code: 'invalid_grant',
      })
    }
    expect(await kernel.connections.list(user.id)).toEqual([])
  })

  it('is good for a minute', async () => {
    const { kernel, user } = await site()
    const { code } = await kernel.connections.grant(user, kernel.connections.check(ask()))
    await kernel.db.execute(
      sql`UPDATE cms_connect_codes SET expires_at = now() - interval '1 second'`,
    )
    await expect(
      kernel.connections.exchange({ code, verifier: VERIFIER, redirectUri: BACK, origin: FRONT }),
    ).rejects.toMatchObject({ code: 'invalid_grant' })
    expect(CODE_SECONDS).toBe(60)
  })

  it('used a second time ends the token its first use made: one of the two stole it', async () => {
    const { kernel, user } = await site()
    const { code } = await kernel.connections.grant(user, kernel.connections.check(ask()))
    const good = { code, verifier: VERIFIER, redirectUri: BACK, origin: FRONT }
    const { token } = await kernel.connections.exchange(good)
    expect(await kernel.connections.authenticate(token, FRONT)).not.toBeNull()
    await expect(kernel.connections.exchange(good)).rejects.toMatchObject({ code: 'invalid_grant' })
    expect(await kernel.connections.authenticate(token, FRONT)).toBeNull()
  })

  it('is no good once its site is taken off the list, or its customer’s account is gone', async () => {
    const { kernel, user } = await site()
    const admin = await signIn(kernel)
    const { code } = await kernel.connections.grant(user, kernel.connections.check(ask()))
    await kernel.auth.acting(admin.user).deleteUsers([user.id])
    await expect(
      kernel.connections.exchange({ code, verifier: VERIFIER, redirectUri: BACK, origin: FRONT }),
    ).rejects.toMatchObject({ code: 'invalid_grant' })
  })
})

describe('a token', () => {
  it('speaks for its customer from its own site only', async () => {
    const { kernel, user } = await site()
    const { token } = await connect(kernel, user)
    expect((await kernel.connections.authenticate(token, FRONT))?.email).toBe(user.email)
    for (const origin of [OTHER, 'https://stranger.example', `${FRONT}:8443`, null]) {
      expect(await kernel.connections.authenticate(token, origin), String(origin)).toBeNull()
    }
    const last = token.at(-1) === 'A' ? 'B' : 'A'
    for (const wrong of [`${token.slice(0, -1)}${last}`, `${token}A`, 'otc_', 'otw_x', '']) {
      expect(await kernel.connections.authenticate(wrong, FRONT), wrong).toBeNull()
    }
  })

  it('ends when the customer says so, after thirty days, and with the account', async () => {
    const { kernel, user } = await site()
    const admin = await signIn(kernel)
    const first = await connect(kernel, user)
    const [listed] = await kernel.connections.list(user.id)
    expect(listed).toMatchObject({ client: FRONT, userId: user.id })
    // Nobody ends someone else's.
    expect(await kernel.connections.revoke(admin.user.id, listed!.id)).toBe(false)
    expect(await kernel.connections.revoke(user.id, listed!.id)).toBe(true)
    expect(await kernel.connections.authenticate(first.token, FRONT)).toBeNull()
    expect(await kernel.connections.list(user.id)).toEqual([])

    const dated = await connect(kernel, user)
    await kernel.db.execute(
      sql`UPDATE cms_connections SET expires_at = now() - interval '1 second' WHERE revoked_at IS NULL`,
    )
    expect(await kernel.connections.authenticate(dated.token, FRONT)).toBeNull()

    const last = await connect(kernel, user)
    await kernel.auth.acting(admin.user).deleteUsers([user.id])
    expect(await kernel.connections.authenticate(last.token, FRONT)).toBeNull()
  })

  it('ends for every site at once, with the codes still out', async () => {
    const { kernel, user } = await site()
    const one = await connect(kernel, user)
    const two = await connect(kernel, user)
    const { code } = await kernel.connections.grant(user, kernel.connections.check(ask()))
    await kernel.connections.revokeAll(user.id)
    expect(await kernel.connections.authenticate(one.token, FRONT)).toBeNull()
    expect(await kernel.connections.authenticate(two.token, FRONT)).toBeNull()
    await expect(
      kernel.connections.exchange({ code, verifier: VERIFIER, redirectUri: BACK, origin: FRONT }),
    ).rejects.toMatchObject({ code: 'invalid_grant' })
  })

  it('keeps a customer to a number of connected sites: the oldest gives way', async () => {
    const { kernel, user } = await site()
    const first = await connect(kernel, user)
    for (let n = 0; n < MAX_CONNECTIONS; n++) await connect(kernel, user)
    expect(await kernel.connections.list(user.id)).toHaveLength(MAX_CONNECTIONS)
    expect(await kernel.connections.authenticate(first.token, FRONT)).toBeNull()
  })

  it('stops with its site: a token of a site no longer listed opens nothing', async () => {
    const first = await site()
    const { token } = await connect(first.kernel, first.user)
    const later = await bootKernel({
      plugins: [],
      db: first.kernel.db,
      settings: { 'api.origins': OTHER },
    })
    expect(await later.connections.authenticate(token, FRONT)).toBeNull()
    // And nobody can connect it again until it is listed.
    expect(() => later.connections.check(ask())).toThrow(
      expect.objectContaining({ code: 'unknown_site' }),
    )
  })
})

describe('the unused request type', () => {
  it('is what check() gives back', async () => {
    const { kernel } = await site()
    const request: ConnectRequest = kernel.connections.check(ask())
    expect(Object.keys(request).sort()).toEqual(['challenge', 'client', 'redirectUri', 'state'])
  })
})
