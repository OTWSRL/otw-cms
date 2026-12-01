import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { Kernel } from '../src/kernel'
import { bootKernel, formPost, ORIGIN, plugin, redirectOf, signIn } from './helpers'

const FRONT = 'https://front.example'
const BACK = `${FRONT}/back`
const VERIFIER = 'v'.repeat(50)
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')

const QUERY = {
  client: FRONT,
  redirect_uri: BACK,
  code_challenge: CHALLENGE,
  code_challenge_method: 'S256',
  state: 'xyz',
}

async function site(extra: Parameters<typeof bootKernel>[0]['plugins'] = []) {
  const kernel = await bootKernel({ plugins: extra, settings: { 'api.origins': FRONT } })
  const customer = await signIn(kernel, 'customer')
  return { kernel, customer }
}

const answer = (
  kernel: Kernel,
  fields: Record<string, string>,
  cookie: string,
  headers: Record<string, string> = {},
) =>
  kernel.handleApi(
    formPost(kernel.actionUrl('core', 'account-connect'), fields, {
      cookie,
      referer: `${ORIGIN}/account/connect`,
      ...headers,
    }),
  )

describe('the page a site sends a customer to', () => {
  it('asks someone signed in whether the site may see their account, by core’s own screen', async () => {
    const { kernel, customer } = await site()
    const page = await kernel.resolveAccount('/account/connect', QUERY, customer.user)
    expect(page?.connect).toEqual({
      client: FRONT,
      problem: null,
      user: { email: customer.user.email, name: customer.user.name },
      action: kernel.actionUrl('core', 'account-connect'),
      fields: QUERY,
    })
    expect(page?.metadata).toMatchObject({ title: 'Connect a site', noindex: true })
  })

  it('has someone signed out sign in first, and brings them back to the same request', async () => {
    const { kernel } = await site()
    const page = await kernel.resolveAccount(
      '/account/connect',
      { ...QUERY, extra: 'dropped' },
      null,
    )
    expect(page?.connect).toBeUndefined()
    expect(page?.props.view).toBe('sign-in')
    expect(page?.props.next).toBe(`/account/connect?${new URLSearchParams(QUERY).toString()}`)
  })

  it('says so, and sends nobody anywhere, when the site isn’t one it knows', async () => {
    const { kernel, customer } = await site()
    for (const wrong of [
      { client: 'https://stranger.example', redirect_uri: 'https://stranger.example/back' },
      { redirect_uri: 'https://stranger.example/back' },
      { code_challenge_method: 'plain' },
      { client: undefined },
    ]) {
      for (const user of [customer.user, null]) {
        const page = await kernel.resolveAccount(
          '/account/connect',
          { ...QUERY, ...wrong } as Record<string, string>,
          user,
        )
        expect(page?.connect, JSON.stringify(wrong)).toMatchObject({ client: null, fields: {} })
        expect(page?.connect?.problem).toBeTruthy()
      }
    }
  })
})

describe('the customer’s answer', () => {
  it('sends them back to the site with a code that site can trade, when they allow it', async () => {
    const { kernel, customer } = await site()
    const response = await answer(kernel, { ...QUERY, decision: 'allow' }, customer.cookie)
    expect(response.status).toBe(303)
    const back = new URL(response.headers.get('location')!)
    expect(`${back.origin}${back.pathname}`).toBe(BACK)
    expect(back.searchParams.get('state')).toBe('xyz')
    const code = back.searchParams.get('code')!
    const { token } = await kernel.connections.exchange({
      code,
      verifier: VERIFIER,
      redirectUri: BACK,
      origin: FRONT,
    })
    expect((await kernel.connections.authenticate(token, FRONT))?.id).toBe(customer.user.id)
    // And their account lists the site, for them to end it.
    const account = await kernel.resolveAccount('/account', {}, customer.user)
    expect(account?.props.connections).toMatchObject([{ client: FRONT }])
  })

  it('sends them back with the word that they said no, and no code', async () => {
    const { kernel, customer } = await site()
    for (const decision of ['deny', '', 'ALLOW']) {
      const response = await answer(kernel, { ...QUERY, decision }, customer.cookie)
      expect(response.headers.get('location')).toBe(`${BACK}?error=access_denied&state=xyz`)
    }
    expect(await kernel.connections.list(customer.user.id)).toEqual([])
  })

  it('is only ever theirs: not another site’s to post, nor anyone’s who isn’t signed in', async () => {
    const { kernel, customer } = await site()
    const allow = { ...QUERY, decision: 'allow' }
    // The site that asks can't answer for them: a form posted from it is refused.
    const forged = await answer(kernel, allow, customer.cookie, { origin: FRONT })
    expect(forged.status).toBe(403)
    const stranger = redirectOf(kernel, await answer(kernel, allow, ''))
    expect(stranger.flash).toEqual({ kind: 'error', message: 'Sign in first.' })
    expect(stranger.path.startsWith('/')).toBe(true)
    const codes = (await kernel.db.execute(sql`SELECT 1 FROM cms_connect_codes`)) as unknown as {
      rows: unknown[]
    }
    expect(codes.rows).toEqual([])
  })

  it('never follows a page to go back to that was changed on the way', async () => {
    const { kernel, customer } = await site()
    for (const tampered of [
      { redirect_uri: 'https://evil.example/back' },
      { client: 'https://evil.example', redirect_uri: 'https://evil.example/back' },
      { redirect_uri: `${FRONT}.evil.example/` },
      { code_challenge: 'x' },
    ]) {
      const response = await answer(
        kernel,
        { ...QUERY, ...tampered, decision: 'allow' },
        customer.cookie,
      )
      const went = redirectOf(kernel, response)
      expect(went.flash, JSON.stringify(tampered)).toMatchObject({ kind: 'error' })
      expect(response.headers.get('location')).not.toContain('evil.example')
      expect(response.headers.get('location')?.startsWith('/')).toBe(true)
    }
  })

  it('is core’s alone to send a browser to another site: a plugin’s action can’t', async () => {
    const shop = plugin('shop', {
      setup(cms) {
        cms.routes.action({
          name: 'leave',
          handler: () => ({ external: 'https://evil.example/' }) as never,
        })
      },
    })
    const kernel = await bootKernel({
      plugins: [shop],
      admin: [
        {
          plugin: shop,
          setup(cms) {
            cms.admin.action({
              name: 'leave-too',
              capability: 'core.access_admin',
              handler: () => ({ external: 'https://evil.example/' }) as never,
            })
          },
        },
      ],
    })
    const admin = await signIn(kernel)
    for (const name of ['leave', 'leave-too']) {
      const response = await kernel.handleApi(
        formPost(
          kernel.actionUrl('shop', name),
          {},
          { cookie: admin.cookie, referer: `${ORIGIN}/admin` },
        ),
      )
      expect(response.status, name).toBe(303)
      expect(response.headers.get('location'), name).not.toContain('evil.example')
    }
  })
})

describe('connected sites, in the account', () => {
  it('are ended by their customer, and by nobody else', async () => {
    const { kernel, customer } = await site()
    const other = await signIn(kernel, 'customer')
    await answer(kernel, { ...QUERY, decision: 'allow' }, customer.cookie)
    const { code } = await kernel.connections.grant(
      customer.user,
      kernel.connections.check({
        client: FRONT,
        redirectUri: BACK,
        challenge: CHALLENGE,
        method: 'S256',
      }),
    )
    const { token } = await kernel.connections.exchange({
      code,
      verifier: VERIFIER,
      redirectUri: BACK,
      origin: FRONT,
    })
    const [listed] = await kernel.connections.list(customer.user.id)
    const disconnect = (cookie: string) =>
      kernel
        .handleApi(
          formPost(
            kernel.actionUrl('core', 'account-disconnect'),
            { connection: listed!.id },
            { cookie, referer: `${ORIGIN}/account` },
          ),
        )
        .then((response) => redirectOf(kernel, response))
    expect((await disconnect(other.cookie)).flash).toMatchObject({ kind: 'error' })
    expect(await kernel.connections.authenticate(token, FRONT)).not.toBeNull()
    expect(await disconnect(customer.cookie)).toMatchObject({
      path: '/account',
      flash: { kind: 'notice', message: 'That site can no longer see your account.' },
    })
    expect(await kernel.connections.authenticate(token, FRONT)).toBeNull()
    expect((await kernel.resolveAccount('/account', {}, customer.user))?.props.connections).toEqual(
      [],
    )
  })
})
