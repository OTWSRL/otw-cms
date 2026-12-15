import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { ControlError, createControlServer } from '../src/serve/control.ts'
import { isIP } from 'node:net'
import { addressHeaderName, fromConnection, readAddress, UNKNOWN_VISITOR } from '@otwdesign/core'
import {
  addressProblem,
  addressProblemNotice,
  createProxy,
  forwardedHeaders,
  proxyOptionsFromEnv,
  RELEASE_ADDRESS_ENV,
} from '../src/serve/proxy.ts'

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  )
})

async function listen(server: Server): Promise<number> {
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

/** A release stand-in that echoes what reached it. */
const release = (name: string) =>
  listen(
    createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        response.writeHead(201, { 'content-type': 'application/json', 'x-release': name })
        response.end(
          JSON.stringify({
            url: request.url,
            method: request.method,
            host: request.headers.host,
            forwardedFor: request.headers['x-forwarded-for'],
            forwardedHost: request.headers['x-forwarded-host'],
            body,
            realIp: request.headers['x-real-ip'] ?? null,
          }),
        )
      })
    }),
  )

describe('createProxy', () => {
  it('forwards to the live release, then to the next one, keeping the visitor’s Host', async () => {
    const [blue, green] = [await release('blue'), await release('green')]
    let target: number | null = blue
    const port = await listen(createProxy(() => target))

    const first = await fetch(`http://127.0.0.1:${port}/admin?x=1`, {
      method: 'POST',
      body: 'hello',
    })
    expect(first.status).toBe(201)
    expect(first.headers.get('x-release')).toBe('blue')
    expect(await first.json()).toEqual({
      url: '/admin?x=1',
      method: 'POST',
      // The visitor's Host (the proxy's address), not the release's port.
      host: `127.0.0.1:${port}`,
      // A connection from this machine may be a proxy's: nobody is named as the visitor.
      forwardedFor: UNKNOWN_VISITOR,
      forwardedHost: `127.0.0.1:${port}`,
      body: 'hello',
      realIp: UNKNOWN_VISITOR,
    })

    target = green
    expect((await fetch(`http://127.0.0.1:${port}/`)).headers.get('x-release')).toBe('green')
  })

  it('asks visitors to retry while no release is live', async () => {
    const port = await listen(createProxy(() => null))
    const response = await fetch(`http://127.0.0.1:${port}/shop`)
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('10')
    // The proxy's own page: no other site's frame shows it.
    expect(response.headers.get('x-frame-options')).toBe('DENY')
    expect(await response.text()).toContain('This site is being updated.')
  })

  it('answers 502 when the release is gone', async () => {
    const gone = await listen(createServer())
    servers.pop()!.close()
    const port = await listen(createProxy(() => gone))
    const response = await fetch(`http://127.0.0.1:${port}/`)
    expect(response.status).toBe(502)
    expect(response.headers.get('x-frame-options')).toBe('DENY')
  })
})

describe('what the proxy tells a release about who is asking', () => {
  // What a request can carry about where it comes from. A release behind this proxy believes
  // these headers (limits on sign-in, on guesses and on forms count visitors by them), so they
  // must be the proxy's own word, or an outer proxy's: never the visitor's.
  const carried = {
    host: 'shop.example',
    cookie: 'a=b',
    'x-real-ip': '9.9.9.9',
    'x-forwarded-for': '8.8.8.8',
    'x-forwarded-host': 'evil.example',
    'x-forwarded-proto': 'https',
    forwarded: 'for=7.7.7.7;host=evil.example',
  }

  it('is the connection’s own address for a visitor, whatever the visitor wrote', () => {
    const told = forwardedHeaders(carried, '203.0.113.7', false)
    expect(told['x-real-ip']).toBe('203.0.113.7')
    expect(told['x-forwarded-for']).toBe('203.0.113.7')
    // The site's address is the one asked for, over the proxy's own plain HTTP.
    expect(told['x-forwarded-host']).toBe('shop.example')
    expect(told['x-forwarded-proto']).toBe('http')
    expect(told.forwarded).toBeUndefined()
    // The rest of the request is the visitor's to send.
    expect(told.host).toBe('shop.example')
    expect(told.cookie).toBe('a=b')
    // A fresh address in every request is one visitor all the same.
    for (const written of ['1.1.1.1', '2.2.2.2', 'not an address', '']) {
      expect(forwardedHeaders({ ...carried, 'x-real-ip': written }, '203.0.113.7', false)).toEqual(
        told,
      )
    }
  })

  it('is what a proxy on this machine says in the header the operator names', () => {
    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      // As nginx and Caddy send it when they set both: what the visitor wrote first, then the
      // address they saw, and that address again.
      const told = forwardedHeaders(
        { ...carried, 'x-forwarded-for': '6.6.6.6, 203.0.113.7', 'x-real-ip': '203.0.113.7' },
        peer,
        false,
        'x-real-ip',
      )
      // One address, said once in each header: nothing of the visitor's own goes on.
      expect(told['x-forwarded-for'], peer).toBe('203.0.113.7')
      expect(told['x-real-ip'], peer).toBe('203.0.113.7')
      expect(told['x-forwarded-host'], peer).toBe('evil.example')
      expect(told['x-forwarded-proto'], peer).toBe('https')
      // `Forwarded` says the same things a third way, and is read by nothing here: dropped.
      expect(told.forwarded, peer).toBeUndefined()
    }
  })

  it('is nobody while a proxy’s header isn’t named: the proxy’s address is never sent on as a visitor’s', () => {
    // A proxy writes one of the two headers and lets the other by as the visitor wrote it, or
    // is a tunnel that writes neither. Which, nothing here can tell, so neither is believed.
    // And the proxy's own address is not the visitor's: sent on in X-Real-IP it would open a
    // key that is good "only from the server" to everyone. The address for nobody goes on.
    for (const sent of [
      {},
      { 'x-real-ip': '203.0.113.7' },
      { 'x-forwarded-for': '6.6.6.6, 203.0.113.7' },
      { 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '6.6.6.6, 203.0.113.7' },
      { 'x-real-ip': '198.51.100.2', 'x-forwarded-for': '9.9.2.1' },
      { 'x-real-ip': '9.9.3.1', 'x-forwarded-for': '127.0.0.1' },
    ]) {
      const told = forwardedHeaders({ host: 'shop.example', ...sent }, '127.0.0.1', false)
      expect(told['x-real-ip'], JSON.stringify(sent)).toBe(UNKNOWN_VISITOR)
      expect(told['x-forwarded-for']).toBe(UNKNOWN_VISITOR)
      expect(told['x-forwarded-host']).toBe('shop.example')
      expect(told['x-forwarded-proto']).toBe('http')
      // The same from a proxy elsewhere the operator vouched for.
      const far = forwardedHeaders({ host: 'shop.example', ...sent }, '10.0.0.5', true)
      expect(far['x-real-ip']).toBe(UNKNOWN_VISITOR)
      expect(far['x-forwarded-for']).toBe(UNKNOWN_VISITOR)
    }
  })

  it('names nobody in a way a release older than the rule keeps shut too', () => {
    // The release behind this proxy may be the one on record from before an update, or one an
    // administrator rolled back to. Such a release takes X-Real-IP for the visitor's address
    // and, where the header is missing, falls back to its connection: this proxy, on this
    // machine, which a key good "only from the server" lets in. So the header is never left
    // out, and what stands for nobody is an address no list of an owner's holds: not this
    // machine's, not a private network's, and routed nowhere.
    const told = forwardedHeaders(
      { host: 'shop.example', 'x-forwarded-for': '6.6.6.6' },
      '127.0.0.1',
      false,
    )
    const address = String(told['x-real-ip'])
    expect(isIP(address)).toBe(6)
    expect(address).toBe('100::1')
    expect(address).not.toMatch(/^(::1|::ffff:|f[cde]|127\.|10\.|192\.168\.|172\.)/i)
    // The proxy's own page headers aside, both address headers say the same.
    expect(told['x-forwarded-for']).toBe(address)
  })

  it('reaches a release as the visitor only where the proxy knew the visitor', () => {
    // What a release makes of what this proxy writes, with the settings `cms serve` gives it.
    const read = (told: Record<string, string | string[]>) =>
      fromConnection('127.0.0.1', () =>
        readAddress(
          new Headers(told as Record<string, string>),
          RELEASE_ADDRESS_ENV.CMS_TRUST_PROXY === '1',
          addressHeaderName(RELEASE_ADDRESS_ENV.CMS_ADDRESS_HEADER),
        ),
      )
    const sent = { host: 'shop.example', 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '6.6.6.6' }
    // A visitor's own connection, whatever they wrote.
    expect(read(forwardedHeaders(sent, '198.51.100.4', false))).toMatchObject({
      address: '198.51.100.4',
      visitor: true,
    })
    // A proxy on this machine whose header is named.
    expect(read(forwardedHeaders(sent, '127.0.0.1', false, 'x-real-ip'))).toMatchObject({
      address: '203.0.113.7',
      visitor: true,
    })
    // The same proxy with no header named, or without the named one: the address for nobody
    // arrives, which a release reads as no visitor: counted as this machine, and let into
    // nothing that allows by address.
    expect(forwardedHeaders(sent, '127.0.0.1', false)['x-real-ip']).toBe(UNKNOWN_VISITOR)
    expect(read(forwardedHeaders(sent, '127.0.0.1', false))).toMatchObject({
      address: '127.0.0.1',
      visitor: false,
    })
    expect(read(forwardedHeaders(sent, '127.0.0.1', false, 'cf-connecting-ip'))).toMatchObject({
      address: '127.0.0.1',
      visitor: false,
    })
  })

  it('knows what stands between a request and its visitor, for the operator to put right', () => {
    const host = { host: 'shop.example' }
    const problem = (
      headers: Record<string, string>,
      peer: string,
      outerProxy: boolean,
      named: string | null,
    ) => addressProblem({ ...host, ...headers }, peer, outerProxy, named)

    // A proxy on this machine, by any header proxies write, and none named.
    for (const header of ['x-real-ip', 'x-forwarded-for', 'forwarded', 'via', 'cf-connecting-ip']) {
      expect(problem({ [header]: '203.0.113.7' }, '127.0.0.1', false, null), header).toBe('unnamed')
    }
    // A script on this machine sends none of them: nothing to say.
    expect(problem({}, '127.0.0.1', false, null)).toBeNull()
    // Once the operator has said a proxy is in front, every request is that proxy's.
    expect(problem({}, '10.0.0.5', true, null)).toBe('unnamed')
    expect(problem({ 'cf-connecting-ip': '203.0.113.7' }, '10.0.0.5', true, null)).toBe('unnamed')

    // A header is named and the request came without it, or with something that isn't an
    // address in it: a proxy that writes another one.
    expect(problem({ 'x-forwarded-for': '203.0.113.7' }, '127.0.0.1', false, 'x-real-ip')).toBe(
      'missing',
    )
    expect(problem({ 'x-real-ip': 'unix:' }, '127.0.0.1', false, 'x-real-ip')).toBe('missing')
    expect(problem({}, '10.0.0.5', true, 'cf-connecting-ip')).toBe('missing')
    // The shortest proxy block writes the site's address and nothing of the visitor's.
    expect(problem({ 'x-forwarded-host': 'shop.example' }, '127.0.0.1', false, 'x-real-ip')).toBe(
      'missing',
    )
    expect(problem({ 'x-forwarded-proto': 'https' }, '127.0.0.1', false, null)).toBe('unnamed')
    expect(problem({ 'x-forwarded-host': 'shop.example' }, '10.0.0.5', false, null)).toBe(
      'untrusted',
    )
    // A request from this machine with nothing of a proxy's is a script's own: no problem.
    expect(problem({}, '127.0.0.1', false, 'x-real-ip')).toBeNull()
    // Named and there: in order.
    expect(problem({ 'x-real-ip': '203.0.113.7' }, '127.0.0.1', false, 'x-real-ip')).toBeNull()
    expect(
      problem({ 'x-forwarded-for': '6.6.6.6, 203.0.113.7' }, '10.0.0.5', true, 'x-forwarded-for'),
    ).toBeNull()

    // From another machine nobody vouched for: a proxy's headers, named or not, are not read.
    expect(problem({ 'x-forwarded-for': '203.0.113.7' }, '10.0.0.5', false, null)).toBe('untrusted')
    expect(problem({ 'x-real-ip': '203.0.113.7' }, '10.0.0.5', false, 'x-real-ip')).toBe(
      'untrusted',
    )
    expect(
      problem({ 'cf-connecting-ip': '203.0.113.7' }, '10.0.0.5', false, 'cf-connecting-ip'),
    ).toBe('untrusted')
    expect(problem({ 'x-edge-ip': '203.0.113.7' }, '10.0.0.5', false, 'x-edge-ip')).toBe(
      'untrusted',
    )
    // A plain visitor.
    expect(problem({}, '203.0.113.7', false, null)).toBeNull()
    expect(problem({}, '203.0.113.7', false, 'x-real-ip')).toBeNull()

    // Each is said in words an operator can act on, with no one header pushed as the answer.
    expect(addressProblemNotice('unnamed', '127.0.0.1', null)).toMatch(
      /CMS_ADDRESS_HEADER names no header.*x-forwarded-for.*x-real-ip/,
    )
    expect(addressProblemNotice('missing', '127.0.0.1', 'x-real-ip')).toContain(
      'without the header CMS_ADDRESS_HEADER names (x-real-ip)',
    )
    expect(addressProblemNotice('untrusted', '10.0.0.5', null)).toContain(
      'set CMS_TRUST_PROXY=1 in the environment of cms serve',
    )
  })

  it('reads its own settings from the environment of cms serve, and says what is wrong in them', () => {
    expect(proxyOptionsFromEnv({})).toEqual({ outerProxy: false, addressHeader: null, notices: [] })
    expect(proxyOptionsFromEnv({ CMS_ADDRESS_HEADER: ' X-Real-IP ' })).toEqual({
      outerProxy: false,
      addressHeader: 'x-real-ip',
      notices: [],
    })
    expect(
      proxyOptionsFromEnv({ CMS_TRUST_PROXY: 'true', CMS_ADDRESS_HEADER: 'x-forwarded-for' }),
    ).toEqual({ outerProxy: true, addressHeader: 'x-forwarded-for', notices: [] })
    // A proxy vouched for and no header named: said at start, before any request.
    expect(proxyOptionsFromEnv({ CMS_TRUST_PROXY: '1' }).notices).toEqual([
      expect.stringContaining('CMS_ADDRESS_HEADER names no header'),
    ])
    // A yes that isn't read as one, and a name that isn't one.
    expect(proxyOptionsFromEnv({ CMS_TRUST_PROXY: 'yes' })).toEqual({
      outerProxy: false,
      addressHeader: null,
      notices: [expect.stringContaining('CMS_TRUST_PROXY holds “yes”, which is not read as yes')],
    })
    expect(proxyOptionsFromEnv({ CMS_ADDRESS_HEADER: 'x real ip' })).toEqual({
      outerProxy: false,
      addressHeader: null,
      notices: [expect.stringContaining('CMS_ADDRESS_HEADER isn’t a header’s name')],
    })
  })

  it('tells each release that this proxy says who is asking, in X-Real-IP', () => {
    // A release that isn't told counts every visitor of the site as one.
    expect(RELEASE_ADDRESS_ENV).toEqual({
      CMS_TRUST_PROXY: '1',
      CMS_ADDRESS_HEADER: 'x-real-ip',
      CMS_DIRECT: '',
    })
  })

  it('is the one header the operator names, whatever else a request carries', () => {
    const sent = {
      host: 'shop.example',
      'x-real-ip': '198.51.100.2',
      'x-forwarded-for': '9.9.2.1',
      'cf-connecting-ip': '203.0.113.9',
    }
    const by = (named: string) => forwardedHeaders(sent, '127.0.0.1', false, named)['x-real-ip']
    expect(by('x-real-ip')).toBe('198.51.100.2')
    expect(by('x-forwarded-for')).toBe('9.9.2.1')
    expect(by('cf-connecting-ip')).toBe('203.0.113.9')
    // Named and missing: the request came some other way. Nobody is named to the release.
    expect(by('fly-client-ip')).toBe(UNKNOWN_VISITOR)
    // And a visitor's own connection is believed over anything it carries, named or not.
    expect(forwardedHeaders(sent, '203.0.113.7', false, 'x-real-ip')['x-real-ip']).toBe(
      '203.0.113.7',
    )
  })

  it('is what a proxy elsewhere says, once the operator has said one of theirs is in front', () => {
    const sent = { ...carried, 'x-forwarded-for': '203.0.113.7', 'x-real-ip': '203.0.113.7' }
    const told = forwardedHeaders(sent, '10.0.0.5', true, 'x-real-ip')
    expect(told['x-real-ip']).toBe('203.0.113.7')
    expect(told['x-forwarded-for']).toBe('203.0.113.7')
    // Without that word, the same connection is a visitor's like any other.
    expect(forwardedHeaders(sent, '10.0.0.5', false)['x-real-ip']).toBe('10.0.0.5')
    expect(forwardedHeaders(sent, '192.168.1.9', false)['x-forwarded-for']).toBe('192.168.1.9')
  })

  it('says each kind of problem, and says it again only while it lasts and ten minutes on', async () => {
    const live = await release('one')
    const warned: string[] = []
    let clock = 1_000_000
    const port = await listen(
      createProxy(() => live, { warn: (message) => warned.push(message), now: () => clock }),
    )
    const get = (headers: Record<string, string>) =>
      fetch(`http://127.0.0.1:${port}/`, { headers }).then((response) => response.json())
    // The test's own connection is from this machine: a script's, until it carries a proxy's word.
    expect((await get({})).realIp).toBe(UNKNOWN_VISITOR)
    expect(warned).toEqual([])
    const first = await get({ 'x-forwarded-for': '203.0.113.7' })
    expect(first.realIp).toBe(UNKNOWN_VISITOR)
    await get({ 'x-real-ip': '203.0.113.8' })
    await get({ via: '1.1 edge' })
    await get({ 'x-forwarded-proto': 'https' })
    expect(warned).toEqual([expect.stringContaining('CMS_ADDRESS_HEADER names no header')])
    // Still so ten minutes later: said again, once.
    clock += 10 * 60_000
    await get({ 'x-forwarded-host': 'shop.example' })
    await get({ 'x-forwarded-for': '203.0.113.7' })
    expect(warned).toHaveLength(2)
  })

  it('says when the named header isn’t on a proxy’s request, and names the visitor when it is', async () => {
    const live = await release('one')
    const warned: string[] = []
    const port = await listen(
      createProxy(() => live, {
        addressHeader: 'x-real-ip',
        warn: (message) => warned.push(message),
      }),
    )
    const get = (headers: Record<string, string>) =>
      fetch(`http://127.0.0.1:${port}/`, { headers }).then((response) => response.json())
    expect((await get({ 'x-real-ip': '203.0.113.7' })).realIp).toBe('203.0.113.7')
    // A health check from this machine carries nothing of a proxy's: nobody's problem, and it
    // doesn't use up the line a proxy's missing header is said in.
    expect((await get({})).realIp).toBe(UNKNOWN_VISITOR)
    expect(warned).toEqual([])
    expect((await get({ 'x-forwarded-for': '203.0.113.8' })).realIp).toBe(UNKNOWN_VISITOR)
    await get({ 'x-forwarded-proto': 'https' })
    expect(warned).toEqual([
      expect.stringContaining('without the header CMS_ADDRESS_HEADER names (x-real-ip)'),
    ])
  })
})

describe('createControlServer', () => {
  const TOKEN = 'a'.repeat(64)
  const control = () =>
    listen(
      createControlServer(TOKEN, {
        'GET /status': () => ({ channel: 'serve' }),
        'POST /update': (body) => ({ notice: `Updating ${JSON.stringify(body)}` }),
        'POST /busy': () => {
          throw new ControlError(409, 'An update is already running.')
        },
        'POST /broken': () => {
          throw new Error('boom')
        },
      }),
    )
  const call = (port: number, route: string, init: RequestInit = {}, token = TOKEN) => {
    const [method, path] = route.split(' ')
    return fetch(`http://127.0.0.1:${port}${path}`, {
      ...init,
      method,
      headers: { authorization: `Bearer ${token}`, ...init.headers },
    })
  }

  it('answers routes for the token only', async () => {
    const port = await control()
    expect(await (await call(port, 'GET /status')).json()).toEqual({ channel: 'serve' })
    expect((await call(port, 'GET /status', {}, 'b'.repeat(64))).status).toBe(401)
    expect((await call(port, 'GET /status', {}, '')).status).toBe(401)
    expect((await fetch(`http://127.0.0.1:${port}/status`)).status).toBe(401)
    expect((await call(port, 'GET /nope')).status).toBe(404)
  })

  it('passes JSON bodies, and turns errors into answers', async () => {
    const port = await control()
    const update = await call(port, 'POST /update', { body: '{"packages":["@acme/forum"]}' })
    expect(await update.json()).toEqual({ notice: 'Updating {"packages":["@acme/forum"]}' })
    const busy = await call(port, 'POST /busy')
    expect([busy.status, await busy.json()]).toEqual([
      409,
      { error: 'An update is already running.' },
    ])
    expect((await call(port, 'POST /broken')).status).toBe(500)
    expect((await call(port, 'POST /update', { body: '{oops' })).status).toBe(400)
    expect((await call(port, 'POST /update', { body: 'x'.repeat(70_000) })).status).toBe(413)
  })
})
