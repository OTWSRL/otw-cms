import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { ControlError, createControlServer } from '../src/serve/control.ts'
import { createProxy, forwardedHeaders } from '../src/serve/proxy.ts'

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
      forwardedFor: '127.0.0.1',
      forwardedHost: `127.0.0.1:${port}`,
      body: 'hello',
    })

    target = green
    expect((await fetch(`http://127.0.0.1:${port}/`)).headers.get('x-release')).toBe('green')
  })

  it('asks visitors to retry while no release is live', async () => {
    const port = await listen(createProxy(() => null))
    const response = await fetch(`http://127.0.0.1:${port}/shop`)
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('10')
    expect(await response.text()).toContain('This site is being updated.')
  })

  it('answers 502 when the release is gone', async () => {
    const gone = await listen(createServer())
    servers.pop()!.close()
    const port = await listen(createProxy(() => gone))
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(502)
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

  it('is what an outer proxy saw, when the connection comes from this machine', () => {
    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      // As nginx and Caddy send it when they set both: what the visitor wrote first, then the
      // address they saw, and that address again.
      const told = forwardedHeaders(
        { ...carried, 'x-forwarded-for': '6.6.6.6, 203.0.113.7', 'x-real-ip': '203.0.113.7' },
        peer,
        false,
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

  it('is an outer proxy’s one header, when one is all it sends', () => {
    const real = forwardedHeaders(
      { host: 'shop.example', 'x-real-ip': '203.0.113.7' },
      '::1',
      false,
    )
    expect([real['x-real-ip'], real['x-forwarded-for']]).toEqual(['203.0.113.7', '203.0.113.7'])
    const chain = forwardedHeaders(
      { host: 'shop.example', 'x-forwarded-for': '6.6.6.6, 203.0.113.7' },
      '::1',
      false,
    )
    expect([chain['x-real-ip'], chain['x-forwarded-for']]).toEqual(['203.0.113.7', '203.0.113.7'])
  })

  it('is the proxy’s own address where its two headers name different visitors', () => {
    // The outer proxy wrote one and let the other by as the visitor wrote it. Which, nobody
    // here can tell: neither is passed on, and such requests are counted together.
    for (const sent of [
      { 'x-real-ip': '198.51.100.2', 'x-forwarded-for': '9.9.2.1' },
      { 'x-real-ip': '9.9.3.1', 'x-forwarded-for': '6.6.6.6, 198.51.100.2' },
    ]) {
      const told = forwardedHeaders({ host: 'shop.example', ...sent }, '127.0.0.1', false)
      expect([told['x-real-ip'], told['x-forwarded-for']]).toEqual(['127.0.0.1', '127.0.0.1'])
    }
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
    // Named and missing: the request came some other way. The proxy's own address.
    expect(by('fly-client-ip')).toBe('127.0.0.1')
    // And a visitor's own connection is believed over anything it carries, named or not.
    expect(forwardedHeaders(sent, '203.0.113.7', false, 'x-real-ip')['x-real-ip']).toBe(
      '203.0.113.7',
    )
  })

  it('is what a proxy elsewhere says, once the operator has said one of theirs is in front', () => {
    const sent = { ...carried, 'x-forwarded-for': '203.0.113.7', 'x-real-ip': '203.0.113.7' }
    const told = forwardedHeaders(sent, '10.0.0.5', true)
    expect(told['x-real-ip']).toBe('203.0.113.7')
    expect(told['x-forwarded-for']).toBe('203.0.113.7')
    // Without that word, the same connection is a visitor's like any other.
    expect(forwardedHeaders(sent, '10.0.0.5', false)['x-real-ip']).toBe('10.0.0.5')
    expect(forwardedHeaders(sent, '192.168.1.9', false)['x-forwarded-for']).toBe('192.168.1.9')
  })

  it('says the connection’s address when an outer proxy names none', () => {
    const told = forwardedHeaders({ host: 'shop.example' }, '127.0.0.1', false)
    expect(told['x-forwarded-for']).toBe('127.0.0.1')
    expect(told['x-real-ip']).toBe('127.0.0.1')
    expect(told['x-forwarded-host']).toBe('shop.example')
    expect(told['x-forwarded-proto']).toBe('http')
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
