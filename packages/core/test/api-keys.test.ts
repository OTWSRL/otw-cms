import { createHash } from 'node:crypto'
import type { ApiKey, User } from '@otwdesign/sdk'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { MAX_KEYS_PER_USER } from '../src/api-keys'
import { fromConnection } from '../src/client-address'
import type { Kernel } from '../src/kernel'
import {
  bootKernel,
  createDb,
  formPost,
  memoryLogger,
  ORIGIN,
  plugin,
  redirectOf,
  signIn,
} from './helpers'

declare module '@otwdesign/sdk' {
  interface Capabilities {
    'shop.view_orders': true
    'shop.manage_orders': true
  }
  interface Scopes {
    'shop.orders:read': true
    'shop.orders:write': true
  }
}

/** A shop with orders to read and change by key, and a route that takes no keys. */
const shop = plugin('shop', {
  setup(cms) {
    cms.auth.capability('shop.view_orders', { label: 'View orders', roles: ['editor'] })
    cms.auth.capability('shop.manage_orders', { label: 'Manage orders' })
    cms.auth.grant('editor', ['core.manage_api_keys'])
    // Sees orders, but may not have keys.
    cms.auth.role('clerk', { label: 'Clerk', capabilities: ['core.access_admin'] })
    cms.auth.grant('clerk', ['shop.view_orders'])
    cms.auth.scope('shop.orders:read', { label: 'Read orders', capability: 'shop.view_orders' })
    cms.auth.scope('shop.orders:write', {
      label: 'Change orders',
      capability: 'shop.manage_orders',
    })
    const who = async (context: { user(): Promise<User | null>; key: unknown }) => {
      const user = await context.user()
      return Response.json({ user: user?.email ?? null, key: context.key })
    }
    cms.routes.api({
      method: 'GET',
      path: '/orders',
      scope: 'shop.orders:read',
      handler: async (_request, context) => {
        const user = await context.user()
        if (!user || !cms.auth.can(user, 'shop.view_orders')) {
          return Response.json({ error: 'No' }, { status: 401 })
        }
        return who(context)
      },
    })
    cms.routes.api({
      method: 'POST',
      path: '/orders',
      scope: 'shop.orders:write',
      handler: (_request, context) => who(context),
    })
    cms.routes.api({ method: 'GET', path: '/open', handler: (_request, context) => who(context) })
  },
})

const URL_OF = (path: string) => `${ORIGIN}/api/p/shop${path}`

const call = (
  kernel: Kernel,
  path: string,
  key: string | null,
  init: { method?: string; headers?: Record<string, string> } = {},
) =>
  kernel.handleApi(
    new Request(URL_OF(path), {
      method: init.method ?? 'GET',
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...init.headers },
    }),
  )

async function site(options: Parameters<typeof bootKernel>[0] = { plugins: [shop] }) {
  const kernel = await bootKernel(options)
  const admin = await signIn(kernel)
  const make = async (by: User = admin.user, scopes = ['shop.orders:read'], extra = {}) =>
    kernel.apiKeys.create(by, { name: 'Sync', scopes, ...extra })
  return { kernel, admin, make }
}

describe('an API key', () => {
  it('is shown once: the site keeps its hash and how it starts, nothing more', async () => {
    const { kernel, admin, make } = await site()
    const { key, record } = await make()
    expect(key).toMatch(/^otw_[A-Za-z0-9_-]{43}$/)
    expect(record).toMatchObject({
      userId: admin.user.id,
      name: 'Sync',
      prefix: key.slice(0, 12),
      scopes: ['shop.orders:read'],
      allowedAddresses: [],
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: null,
    })
    const stored = (await kernel.db.execute(sql`SELECT * FROM cms_api_keys`)) as unknown as {
      rows: Record<string, unknown>[]
    }
    expect(JSON.stringify(stored.rows)).not.toContain(key.slice(12))
    expect(stored.rows[0]!.key_hash).toBe(createHash('sha256').update(key).digest('hex'))
    expect(JSON.stringify(await kernel.apiKeys.list(admin.user.id))).not.toContain(key.slice(12))
    // Two keys are never the same.
    expect((await make()).key).not.toBe(key)
  })

  it('acts as its owner on a route that takes its scope, with no cookie and no Origin', async () => {
    const { kernel, admin, make } = await site()
    const { key, record } = await make(admin.user, ['shop.orders:read', 'shop.orders:write'])
    const read = await call(kernel, '/orders', key)
    expect(read.status).toBe(200)
    expect(await read.json()).toEqual({
      user: admin.user.email,
      key: { id: record.id, name: 'Sync', scopes: ['shop.orders:read', 'shop.orders:write'] },
    })
    const written = await call(kernel, '/orders', key, { method: 'POST' })
    expect(await written.json()).toMatchObject({ user: admin.user.email })
    const [listed] = await kernel.apiKeys.list(admin.user.id)
    expect(listed!.lastUsedAt).toBeInstanceOf(Date)
  })

  it('speaks for its owner even beside someone else’s session cookie', async () => {
    const { kernel, admin, make } = await site()
    const editor = await signIn(kernel, 'editor')
    const { key } = await make()
    const response = await call(kernel, '/orders', key, { headers: { cookie: editor.cookie } })
    expect((await response.json()).user).toBe(admin.user.email)
  })

  it('opens nothing on a route that takes no keys, and isn’t read from the address', async () => {
    const { kernel, make } = await site()
    const { key } = await make()
    expect(await (await call(kernel, '/open', key)).json()).toEqual({ user: null, key: null })
    const inAddress = await call(kernel, `/orders?key=${key}&access_token=${key}`, null)
    expect(inAddress.status).toBe(401)
  })

  it('is refused, with nothing run, when it is wrong in any way', async () => {
    const { kernel, make } = await site()
    const { key } = await make()
    const last = key.at(-1) === 'A' ? 'B' : 'A'
    for (const wrong of [
      `${key.slice(0, -1)}${last}`,
      key.toLowerCase() === key ? key.toUpperCase() : key.toLowerCase(),
      `${key}A`,
      key.slice(0, -1),
      `otw_${'a'.repeat(43)}`,
      'otw_x',
    ]) {
      const response = await call(kernel, '/orders', wrong)
      expect(response.status, wrong).toBe(401)
      expect(response.headers.get('www-authenticate')).toBe('Bearer')
      expect(await response.json()).toEqual({ error: 'That API key isn’t valid.' })
    }
    // Not a key of this site's at all: the route answers as for a stranger.
    expect((await call(kernel, '/orders', 'sk_live_something')).status).toBe(401)
    expect((await call(kernel, '/orders', 'otw_')).status).toBe(401)
    expect(
      (await call(kernel, '/orders', null, { headers: { authorization: `Basic ${key}` } })).status,
    ).toBe(401)
  })

  it('does only what its scopes say', async () => {
    const { kernel, make } = await site()
    const { key } = await make()
    const response = await call(kernel, '/orders', key, { method: 'POST' })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'That API key isn’t allowed to do this.' })
  })

  it('stops when it is revoked, when its day has passed, and with its owner’s account', async () => {
    const { kernel, admin, make } = await site()
    const editor = await signIn(kernel, 'editor')
    const revoked = await make()
    expect(await kernel.apiKeys.revoke(admin.user.id, revoked.record.id)).toBe(true)
    expect((await call(kernel, '/orders', revoked.key)).status).toBe(401)
    expect(await kernel.apiKeys.revoke(admin.user.id, revoked.record.id)).toBe(false)

    const dated = await make(admin.user, ['shop.orders:read'], {
      expiresAt: new Date(Date.now() + 60_000),
    })
    expect((await call(kernel, '/orders', dated.key)).status).toBe(200)
    await kernel.db.execute(
      sql`UPDATE cms_api_keys SET expires_at = now() - interval '1 second' WHERE id = ${dated.record.id}::uuid`,
    )
    expect((await call(kernel, '/orders', dated.key)).status).toBe(401)

    const theirs = await make(editor.user)
    expect((await call(kernel, '/orders', theirs.key)).status).toBe(200)
    await kernel.auth.acting(admin.user).deleteUsers([editor.user.id])
    expect((await call(kernel, '/orders', theirs.key)).status).toBe(401)
  })

  it('never does more than its owner may today: a demotion reaches their keys at once', async () => {
    const { kernel, make } = await site()
    const editor = await signIn(kernel, 'editor')
    const { key } = await make(editor.user)
    expect((await call(kernel, '/orders', key)).status).toBe(200)
    await kernel.auth.setRole(editor.user.id, 'author')
    const response = await call(kernel, '/orders', key)
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({
      error: 'That API key’s owner is no longer allowed to do this.',
    })
    await kernel.auth.setRole(editor.user.id, 'editor')
    expect((await call(kernel, '/orders', key)).status).toBe(200)
    // Still allowed to see orders, no longer allowed keys: the key they had stops too.
    await kernel.auth.setRole(editor.user.id, 'clerk')
    expect((await call(kernel, '/orders', key)).status).toBe(403)
  })

  it('works only from the addresses it names, when it names any', async () => {
    const { kernel, admin, make } = await site({
      plugins: [shop],
      addressFromProxy: true,
      addressHeader: 'x-real-ip',
    })
    const { key } = await make(admin.user, ['shop.orders:read'], {
      allowedAddresses: ['203.0.113.0/24', '2001:db8::1'],
    })
    const from = (address: string | null) =>
      call(kernel, '/orders', key, { headers: address ? { 'x-real-ip': address } : {} })
    expect((await from('203.0.113.9')).status).toBe(200)
    expect((await from('2001:db8::1')).status).toBe(200)
    for (const elsewhere of ['203.0.114.9', '2001:db8::2', null]) {
      const response = await from(elsewhere)
      expect(response.status, String(elsewhere)).toBe(403)
      expect(await response.json()).toEqual({
        error: 'That API key can’t be used from this address.',
      })
    }
  })

  it('is never let in by the proxy’s own address: its list is asked about the visitor, or nobody', async () => {
    // A key good "only from the server and its network", as an owner makes one for a job that
    // runs beside the site, and from one office. Behind a proxy every request's connection is
    // the proxy's, and the proxy is on that network: taken for the visitor's address, it
    // would let in everyone who comes through the proxy.
    const through = (kernel: Kernel, key: string, headers: Record<string, string> = {}) =>
      fromConnection('10.0.0.5', () => call(kernel, '/orders', key, { headers }))

    // The site trusts a proxy and nobody named its header: nothing says who the visitor is.
    const logger = memoryLogger()
    const unnamed = await madeBefore({ addressFromProxy: true, logger })
    const sent: Record<string, string>[] = [
      {},
      { 'x-real-ip': '203.0.113.9' },
      { 'x-forwarded-for': '203.0.113.9' },
    ]
    for (const headers of sent) {
      const response = await through(unnamed.kernel, unnamed.key, headers)
      expect(response.status, JSON.stringify(headers)).toBe(403)
      expect(await response.json()).toEqual({
        error: 'That API key can’t be used from this address.',
      })
    }
    // Said, so the holder of an honest key learns why it stopped: once, not at every request.
    const said = logger.entries.filter((entry) =>
      entry.message.includes('An API key that is only good from some addresses was refused'),
    )
    expect(said).toHaveLength(1)
    expect(said[0]!.level).toBe('error')
    expect(said[0]!.message).toContain('CMS_ADDRESS_HEADER names no header')
    // A key with no list is good from anywhere, as before.
    const admin = await signIn(unnamed.kernel)
    const open = await unnamed.kernel.apiKeys.create(admin.user, {
      name: 'Open',
      scopes: ['shop.orders:read'],
    })
    expect((await through(unnamed.kernel, open.key)).status).toBe(200)

    // A header named, and a request that came without it: the same, and the log says which.
    const quiet = memoryLogger()
    const named = await madeBefore({
      addressFromProxy: true,
      addressHeader: 'x-real-ip',
      logger: quiet,
    })
    expect((await through(named.kernel, named.key)).status).toBe(403)
    expect(
      (await through(named.kernel, named.key, { 'x-forwarded-for': '203.0.113.9' })).status,
    ).toBe(403)
    expect(
      quiet.entries.filter((entry) => entry.message.includes('was refused')).map((e) => e.message),
    ).toEqual([expect.stringContaining('(x-real-ip) held no address')])
    // What the proxy says in that header is the visitor: let in where the list names them.
    expect((await through(named.kernel, named.key, { 'x-real-ip': '203.0.113.9' })).status).toBe(
      200,
    )
    expect((await through(named.kernel, named.key, { 'x-real-ip': '198.51.100.1' })).status).toBe(
      403,
    )

    // X-Forwarded-For named, behind a proxy that doesn't write it: the framework fills the
    // header in with the proxy's own address, which is no visitor's.
    const forwarded = await madeBefore({ addressFromProxy: true, addressHeader: 'x-forwarded-for' })
    const filled = (headers: Record<string, string>, forwardedFor: boolean | null) =>
      forwardedFor === null
        ? call(forwarded.kernel, '/orders', forwarded.key, { headers })
        : fromConnection(
            '10.0.0.5',
            () => call(forwarded.kernel, '/orders', forwarded.key, { headers }),
            {
              forwardedFor,
            },
          )
    expect((await filled({ 'x-forwarded-for': '10.0.0.5' }, false)).status).toBe(403)
    // A caller who writes the header at a proxy that passes nothing on arrives "without" too.
    expect((await filled({ 'x-forwarded-for': '203.0.113.9' }, false)).status).toBe(403)
    // Nobody noted how the request arrived (another runtime, the first request of a site whose
    // instrumentation never asked): the header may be anyone's, and lets nobody in.
    expect((await filled({ 'x-forwarded-for': '203.0.113.9' }, null)).status).toBe(403)
    // The same header written by the proxy, for a visitor on the list.
    expect((await filled({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }, true)).status).toBe(200)

    // And where the site trusts no proxy a named header is not read: the visitor wrote it.
    const alone = await site({ plugins: [shop], addressHeader: 'x-real-ip' })
    const fourth = await alone.make(alone.admin.user, ['shop.orders:read'], {
      allowedAddresses: ['203.0.113.9'],
    })
    const forged = await fromConnection('198.51.100.1', () =>
      call(alone.kernel, '/orders', fourth.key, { headers: { 'x-real-ip': '203.0.113.9' } }),
    )
    expect(forged.status).toBe(403)
  })
})

/** The list of a key good from the server, its network and one office. */
const LISTED = ['127.0.0.1', '::1', '10.0.0.0/8', '203.0.113.9']

/**
 * A site with a key whose list names this server and a private network, made while the site
 * was told nothing stood in front of it (or on 1.25.0), and started again as `options` say.
 */
async function madeBefore(options: Omit<Parameters<typeof bootKernel>[0], 'plugins' | 'db'>) {
  const db = createDb()
  const before = await site({ plugins: [shop], db, directConnections: true })
  const { key } = await before.make(before.admin.user, ['shop.orders:read'], {
    allowedAddresses: LISTED,
  })
  return { kernel: await bootKernel({ plugins: [shop], db, ...options }), key }
}

describe('a list that names this server or a private network', () => {
  // Such an address is where a proxy connects from, with every caller behind it, and what a
  // visitor writes into a header to seem to be the server. The site can't know what stands in
  // front of it; it can know what it was told, and whose word an address is.
  const NEAR = ['127.0.0.1', '::1', '10.0.0.0/8', '192.168.1.20', '172.16.0.0/12', 'fd00::/8']
  const from = (kernel: Kernel, key: string, address: string, headers = {}) =>
    fromConnection(address, () => call(kernel, '/orders', key, { headers }))
  const refusals = (logger: ReturnType<typeof memoryLogger>) =>
    logger.entries.filter((entry) => entry.message.includes('was refused')).map((e) => e.message)

  it('can’t be made where the site was told nothing of what stands in front of it', async () => {
    const { admin, make } = await site()
    for (const near of [
      ...NEAR,
      '169.254.1.1',
      '100.64.0.0/10',
      '::ffff:127.0.0.1',
      // Ranges that take such addresses in: everything, and IPv4's written inside IPv6.
      '0.0.0.0/0',
      '::/0',
      '8.0.0.0/5',
      '::ffff:0:0/96',
      '::ffff:a00:0/104',
    ]) {
      await expect(
        make(admin.user, ['shop.orders:read'], { allowedAddresses: [near] }),
        near,
      ).rejects.toMatchObject({
        code: 'invalid_input',
        message: expect.stringContaining('is, or takes in, this server or a private network'),
      })
    }
    // The message says how to tell it, and where that would be untrue.
    await expect(
      make(admin.user, ['shop.orders:read'], { allowedAddresses: ['203.0.113.7', '10.1.2.3'] }),
    ).rejects.toThrow(
      /“10\.1\.2\.3”.*wasn’t told what stands in front of it.*no proxy, load balancer, tunnel or container’s published port.*CMS_DIRECT=1.*under cms serve, in its environment.*Behind a proxy such an address is never taken/,
    )
    // An address of the internet's is a caller's own whatever stands in front, or nobody's:
    // such a list lets no proxy's address in.
    const open = await make(admin.user, ['shop.orders:read'], {
      allowedAddresses: ['203.0.113.0/24', '2001:db8::1', '172.32.0.1', '100.128.0.1'],
    })
    expect(open.record.allowedAddresses).toHaveLength(4)
  })

  it('can be made where the site was told nothing stands in front: by its operator, or by cms serve', async () => {
    for (const told of [
      { directConnections: true },
      // `cms serve`, told the same, starts its release so.
      { addressFromProxy: true, addressHeader: 'x-real-ip', nearFromProxy: true },
    ]) {
      const { admin, make } = await site({ plugins: [shop], ...told })
      const { record } = await make(admin.user, ['shop.orders:read'], { allowedAddresses: NEAR })
      expect(record.allowedAddresses, JSON.stringify(told)).toEqual(NEAR)
    }
  })

  it('can’t be made behind a proxy, whose header is the only word for such an address', async () => {
    for (const told of [
      { addressFromProxy: true, addressHeader: 'x-real-ip' },
      { addressFromProxy: true },
      // Two answers to one question: the proxy is believed.
      { addressFromProxy: true, addressHeader: 'x-real-ip', directConnections: true },
      // The CMS's own proxy vouches only where the site is behind one.
      { nearFromProxy: true },
    ]) {
      const { admin, make } = await site({ plugins: [shop], ...told })
      await expect(
        make(admin.user, ['shop.orders:read'], { allowedAddresses: ['127.0.0.1'] }),
        JSON.stringify(told),
      ).rejects.toMatchObject({ code: 'invalid_input' })
    }
    const { admin, make } = await site({
      plugins: [shop],
      addressFromProxy: true,
      addressHeader: 'x-real-ip',
    })
    await expect(
      make(admin.user, ['shop.orders:read'], { allowedAddresses: ['10.0.0.0/8'] }),
    ).rejects.toThrow(
      /“10\.0\.0\.0\/8” is, or takes in, this server or a private network\. Behind a proxy the site takes no such address from the proxy’s header: a visitor can write it where the proxy passes the header on\. List the callers’ public addresses\..*Under cms serve.*CMS_DIRECT=1 in its environment/,
    )
    // Public addresses are listed there as anywhere.
    const { record } = await make(admin.user, ['shop.orders:read'], {
      allowedAddresses: ['203.0.113.0/24'],
    })
    expect(record.allowedAddresses).toEqual(['203.0.113.0/24'])
  })

  it('lets nobody in by such an address where the site was told nothing, a key made before included', async () => {
    const logger = memoryLogger()
    const { kernel: untold, key } = await madeBefore({ logger })
    for (const near of ['127.0.0.1', '10.0.0.5', '::ffff:10.0.0.5']) {
      const response = await from(untold, key, near)
      expect(response.status, near).toBe(403)
      expect(await response.json()).toEqual({
        error: 'That API key can’t be used from this address.',
      })
    }
    // An address of the internet's that the list names is the caller's own: let in.
    expect((await from(untold, key, '203.0.113.9')).status).toBe(200)
    expect((await from(untold, key, '203.0.113.10')).status).toBe(403)
    // The owner is told why their key stopped, once, with how to put it right.
    const said = refusals(logger)
    expect(said).toHaveLength(1)
    expect(said[0]).toContain(
      'the request came from 127.0.0.1, this server or a private network. The site wasn’t told what stands in front of it',
    )
    expect(said[0]).toContain('CMS_DIRECT=1')
    // A key with no list was never about addresses.
    const admin = await signIn(untold)
    const free = await untold.apiKeys.create(admin.user, {
      name: 'Free',
      scopes: ['shop.orders:read'],
    })
    expect((await from(untold, free.key, '127.0.0.1')).status).toBe(200)
  })

  it('is never taken from a proxy’s header: a visitor writes it where the proxy only passes the header on', async () => {
    // The operator named X-Real-IP, and their proxy writes X-Forwarded-For and passes the
    // other on. A stranger then writes the header himself.
    const logger = memoryLogger()
    const { kernel, key } = await madeBefore({
      addressFromProxy: true,
      addressHeader: 'x-real-ip',
      logger,
    })
    for (const written of [
      '127.0.0.1',
      '::1',
      '10.3.3.3',
      '::ffff:127.0.0.1',
      '::ffff:a03:303',
      '[::1]:443',
      '127.0.0.1:8080',
    ]) {
      const response = await from(kernel, key, '10.0.0.5', { 'x-real-ip': written })
      expect(response.status, written).toBe(403)
    }
    // An address of the internet's still rests on the proxy setting the header, as the
    // handbook says: the office on the list is let in, by the proxy's word or a stranger's.
    expect((await from(kernel, key, '10.0.0.5', { 'x-real-ip': '203.0.113.9' })).status).toBe(200)
    // The owner is told why, once, and what to do instead.
    const said = refusals(logger)
    expect(said).toHaveLength(1)
    expect(said[0]).toContain(
      'the proxy’s header (x-real-ip) named 127.0.0.1, this server or a private network. Behind a proxy the site takes no such address from the proxy’s header',
    )
    // The same by the last address of X-Forwarded-For.
    const forwarded = await madeBefore({ addressFromProxy: true, addressHeader: 'x-forwarded-for' })
    const sent = (value: string) =>
      from(forwarded.kernel, forwarded.key, '10.0.0.5', { 'x-forwarded-for': value })
    expect((await sent('203.0.113.9, 10.0.0.9')).status).toBe(403)
    expect((await sent('6.6.6.6, 127.0.0.1')).status).toBe(403)
    expect((await sent('127.0.0.1, 203.0.113.9')).status).toBe(200)
  })

  it('is taken from the CMS’s own proxy, told that nothing stands in front of it', async () => {
    // `cms serve` writes X-Real-IP on every request, from the connection it accepted. Told
    // CMS_DIRECT=1 it writes a caller on this machine or its network as that caller; told
    // nothing, it writes the address that stands for nobody.
    const { kernel, key } = await madeBefore({
      addressFromProxy: true,
      addressHeader: 'x-real-ip',
      nearFromProxy: true,
    })
    const by = (written: string) => from(kernel, key, '127.0.0.1', { 'x-real-ip': written })
    expect((await by('127.0.0.1')).status).toBe(200)
    expect((await by('10.3.3.3')).status).toBe(200)
    expect((await by('203.0.113.9')).status).toBe(200)
    expect((await by('192.168.1.1')).status).toBe(403)
    expect((await by('100::1')).status).toBe(403)
    // The release's own connection, with no word of the caller, is nobody.
    expect((await from(kernel, key, '127.0.0.1')).status).toBe(403)
  })

  it('is the caller’s own with nothing in front, unless the request carries a proxy’s headers', async () => {
    // CMS_DIRECT=1 is the operator's word, believed without a check. A request that arrives
    // from this machine or a private network with a proxy's headers contradicts it: a proxy
    // somebody forgot, with every visitor behind it. Such a request is let in nowhere.
    const logger = memoryLogger()
    const { kernel, key } = await madeBefore({ directConnections: true, logger })
    expect((await from(kernel, key, '127.0.0.1')).status).toBe(200)
    expect((await from(kernel, key, '10.0.0.5')).status).toBe(200)
    expect((await from(kernel, key, '192.168.1.1')).status).toBe(403)
    expect(refusals(logger)).toEqual([])
    const carrying: Record<string, string>[] = [
      { 'x-forwarded-for': '203.0.113.7' },
      { 'x-real-ip': '203.0.113.7' },
      { forwarded: 'for=203.0.113.7' },
      { via: '1.1 nginx' },
      { 'cf-connecting-ip': '203.0.113.7' },
      { 'x-azure-clientip': '203.0.113.7' },
    ]
    for (const headers of carrying) {
      for (const near of ['127.0.0.1', '10.0.0.5']) {
        const response = await from(kernel, key, near, headers)
        expect(response.status, `${near} ${JSON.stringify(headers)}`).toBe(403)
      }
    }
    // The framework's own fill is no proxy's header: a request that came without one passes.
    const filled = await fromConnection(
      '127.0.0.1',
      () => call(kernel, '/orders', key, { headers: { 'x-forwarded-for': '127.0.0.1' } }),
      { forwardedFor: false },
    )
    expect(filled.status).toBe(200)
    // From the internet a caller is the address they connect from, whatever they carry: their
    // own office's proxy writes such headers too.
    expect(
      (await from(kernel, key, '203.0.113.9', { 'x-forwarded-for': '10.1.1.1', via: '1.1 office' }))
        .status,
    ).toBe(200)
    // Said to the owner of the key, and to the operator, with what to change.
    expect(refusals(logger)).toEqual([
      expect.stringContaining(
        'CMS_DIRECT=1 says nothing stands in front of the site, and the request came from 127.0.0.1 carrying a proxy’s headers (x-forwarded-for)',
      ),
    ])
    expect(
      logger.entries.some((entry) =>
        entry.message.includes('CMS_DIRECT=1 says nothing stands in front of this site'),
      ),
    ).toBe(true)
  })
})

describe('making a key', () => {
  it('gives it only what its maker could do themselves', async () => {
    const { kernel, make } = await site()
    const editor = await signIn(kernel, 'editor')
    expect(kernel.apiKeys.givable(editor.user).map((scope) => scope.name)).toEqual([
      'shop.orders:read',
    ])
    await expect(
      make(editor.user, ['shop.orders:read', 'shop.orders:write']),
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(await kernel.apiKeys.list(editor.user.id)).toEqual([])
  })

  it('needs a name, a scope that exists, a day to come and addresses that are addresses', async () => {
    const { admin, make } = await site()
    const refused = [
      make(admin.user, []),
      make(admin.user, ['shop.nothing:read']),
      make(admin.user, [7 as never]),
      make(admin.user, ['shop.orders:read'], { name: ' ' }),
      make(admin.user, ['shop.orders:read'], { name: 'n'.repeat(101) }),
      make(admin.user, ['shop.orders:read'], { expiresAt: new Date(Date.now() - 1000) }),
      make(admin.user, ['shop.orders:read'], { expiresAt: new Date('nonsense') }),
      make(admin.user, ['shop.orders:read'], { allowedAddresses: ['office'] }),
      make(admin.user, ['shop.orders:read'], { allowedAddresses: ['203.0.113.0/33'] }),
      make(admin.user, ['shop.orders:read'], { allowedAddresses: ['203.0.113.0/8/8'] }),
      make(admin.user, ['shop.orders:read'], {
        allowedAddresses: Array.from({ length: 21 }, (_, n) => `203.0.113.${n}`),
      }),
    ]
    for (const attempt of refused) {
      await expect(attempt).rejects.toMatchObject({ code: 'invalid_input' })
    }
  })

  it('stops at a number of keys, counting those still working', async () => {
    const { kernel, admin, make } = await site()
    const made: ApiKey[] = []
    for (let n = 0; n < MAX_KEYS_PER_USER; n++) made.push((await make()).record)
    await expect(make()).rejects.toMatchObject({ code: 'too_many' })
    await kernel.apiKeys.revoke(admin.user.id, made[0]!.id)
    await make()
  })
})

describe('limits on keys', () => {
  it('slows an address that sends wrong keys, and locks nobody out who has a right one', async () => {
    const { kernel, make } = await site({
      plugins: [shop],
      addressFromProxy: true,
      addressHeader: 'x-real-ip',
    })
    const { key } = await make()
    const wrong = `otw_${'b'.repeat(43)}`
    const from = (address: string, sent: string) =>
      call(kernel, '/orders', sent, { headers: { 'x-real-ip': address } })
    for (let n = 0; n < 20; n++) expect((await from('198.51.100.7', wrong)).status).toBe(401)
    const slowed = await from('198.51.100.7', wrong)
    expect(slowed.status).toBe(429)
    expect(Number(slowed.headers.get('retry-after'))).toBeGreaterThan(0)
    // The right key still works from there, and a wrong one from elsewhere is only wrong.
    expect((await from('198.51.100.7', key)).status).toBe(200)
    expect((await from('198.51.100.8', wrong)).status).toBe(401)
  })

  it('counts each key by itself, wherever it is used from', async () => {
    const { kernel, admin, make } = await site({
      plugins: [shop],
      addressFromProxy: true,
      addressHeader: 'x-real-ip',
    })
    const busy = await make()
    const other = await make(admin.user)
    let last = 200
    // 600 a minute, counted in minutes of the clock. A run that begins near the end of one
    // has its count start again part way, so it goes on until one minute has had its 601st:
    // at most two minutes' worth and one.
    for (let n = 0; n < 1201 && last === 200; n++) {
      last = (
        await call(kernel, '/orders', busy.key, {
          headers: { 'x-real-ip': `198.51.100.${n % 250}` },
        })
      ).status
    }
    expect(last).toBe(429)
    expect((await call(kernel, '/orders', other.key)).status).toBe(200)
  })
})

describe('Users › API Keys', () => {
  const post = (
    kernel: Kernel,
    name: string,
    fields: Record<string, string | string[]>,
    cookie: string,
  ) =>
    kernel.handleApi(
      formPost(kernel.actionUrl('core', name), fields, {
        cookie,
        referer: `${ORIGIN}/admin/users/api-keys`,
      }),
    )

  it('hands a new key over as a file, once, and the key in it works', async () => {
    const { kernel, admin } = await site()
    const response = await post(
      kernel,
      'api-key-create',
      { name: 'Stock sync #2', scopes: ['shop.orders:read'], expires: '2099-12-31', addresses: '' },
      admin.cookie,
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="api-key-stock-sync-2.txt"',
    )
    expect(response.headers.get('cache-control')).toBe('no-store')
    const text = await response.text()
    const key = /^otw_[A-Za-z0-9_-]{43}$/m.exec(text)![0]
    expect(text).toContain('May do: shop.orders:read')
    expect(text).toContain('Works until: 2099-12-31')
    expect((await call(kernel, '/orders', key)).status).toBe(200)
    expect(await kernel.apiKeys.list(admin.user.id)).toMatchObject([
      { name: 'Stock sync #2', prefix: key.slice(0, 12) },
    ])
  })

  it('says what is wrong with a form, and makes nothing', async () => {
    const { kernel, admin } = await site()
    const forms: Record<string, string | string[]>[] = [
      { name: '', scopes: ['shop.orders:read'] },
      { name: 'Sync', scopes: [] },
      { name: 'Sync', scopes: ['shop.orders:read'], expires: 'tomorrow' },
      { name: 'Sync', scopes: ['shop.orders:read'], addresses: 'the office' },
    ]
    for (const fields of forms) {
      const refused = redirectOf(kernel, await post(kernel, 'api-key-create', fields, admin.cookie))
      expect(refused.flash, JSON.stringify(fields)).toMatchObject({ kind: 'error' })
    }
    expect(await kernel.apiKeys.list(admin.user.id)).toEqual([])
  })

  it('is for those allowed to make keys, and each revokes their own', async () => {
    const { kernel, admin, make } = await site()
    const author = await signIn(kernel, 'author')
    const editor = await signIn(kernel, 'editor')
    const fields = { name: 'Sync', scopes: ['shop.orders:read'] }
    expect((await post(kernel, 'api-key-create', fields, author.cookie)).status).toBe(403)
    const mine = await make(editor.user)
    const admins = await make(admin.user)
    // An editor can't end an administrator's key; an administrator can end theirs.
    const refused = redirectOf(
      kernel,
      await post(
        kernel,
        'api-key-revoke',
        { key: admins.record.id, owner: admin.user.id },
        editor.cookie,
      ),
    )
    expect(refused.flash).toEqual({ kind: 'error', message: 'That key isn’t yours to revoke.' })
    expect((await call(kernel, '/orders', admins.key)).status).toBe(200)
    // Nor by naming it as one's own.
    await post(kernel, 'api-key-revoke', { key: admins.record.id }, editor.cookie)
    expect((await call(kernel, '/orders', admins.key)).status).toBe(200)

    const done = redirectOf(
      kernel,
      await post(kernel, 'api-key-revoke', { key: mine.record.id }, editor.cookie),
    )
    expect(done.flash).toEqual({
      kind: 'notice',
      message: 'Key revoked. It stopped working at once.',
    })
    expect((await call(kernel, '/orders', mine.key)).status).toBe(401)
    const theirs = await make(editor.user)
    await post(
      kernel,
      'api-key-revoke',
      { key: theirs.record.id, owner: editor.user.id },
      admin.cookie,
    )
    expect((await call(kernel, '/orders', theirs.key)).status).toBe(401)
  })
})

describe('defining scopes', () => {
  const withScope = (name: string, definition: unknown, id = 'shop') =>
    bootKernel({
      plugins: [
        plugin(id, {
          setup(cms) {
            cms.auth.capability('shop.view_orders', { label: 'View orders' })
            cms.auth.scope(name as never, definition as never)
          },
        }),
      ],
    })

  it('takes a name under the plugin, a label and a capability, once', async () => {
    const good = { label: 'Read orders', capability: 'shop.view_orders' }
    const kernel = await withScope('shop.orders:read', good)
    expect(kernel.apiKeys.scopes()).toEqual([
      { name: 'shop.orders:read', pluginId: 'shop', ...good },
    ])
    for (const name of [
      'orders:read',
      'shop.orders',
      'Shop.orders:read',
      'other.orders:read',
      '',
    ]) {
      await expect(withScope(name, good), name).rejects.toThrow()
    }
    await expect(withScope('shop.orders:read', { ...good, label: '' })).rejects.toThrow(/label/)
    await expect(withScope('shop.orders:read', { label: 'Read' })).rejects.toThrow(/capability/)
  })

  it('warns of a route whose scope nobody defined', async () => {
    const kernel = await bootKernel({
      plugins: [
        plugin('shop', {
          setup(cms) {
            cms.routes.api({
              method: 'GET',
              path: '/orders',
              scope: 'shop.orders:read' as never,
              handler: () => Response.json({}),
            })
          },
        }),
      ],
    })
    expect(kernel.warnings).toEqual([
      'API route GET /orders asks for undefined scope "shop.orders:read"; no API key can call it',
    ])
  })
})
