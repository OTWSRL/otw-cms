import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createSafeFetch, isPublicAddress, PrivateAddressError } from '../src/safe-fetch'

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise((resolve) => {
          server.closeAllConnections()
          server.close(resolve)
        }),
    ),
  )
})

/** A server on this machine, which only a fetch allowed onto private networks may reach. */
async function local(handler: Parameters<typeof createServer>[1]) {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

describe('which addresses are the open internet', () => {
  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '93.184.216.34',
    '172.15.255.255',
    '172.32.0.1',
    '100.63.255.255',
    '100.128.0.1',
    '2606:4700:4700::1111',
    '2a00:1450:4001:81b::200e',
    '::ffff:8.8.8.8',
    '::ffff:808:808',
  ])('%s is', (address) => {
    expect(isPublicAddress(address)).toBe(true)
  })

  it.each([
    // This machine, and "any address".
    '127.0.0.1',
    '127.255.255.254',
    '0.0.0.0',
    '0.1.2.3',
    '::1',
    '::',
    // Private networks.
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    // A cloud's metadata service, and the rest of link-local.
    '169.254.169.254',
    '169.254.0.1',
    'fe80::1',
    // Carrier-grade NAT, benchmarking, documentation, protocol assignments, the old 6to4 relay.
    '100.64.0.1',
    '100.127.255.255',
    '198.18.0.1',
    '198.19.255.255',
    '192.0.0.1',
    '192.0.2.1',
    '198.51.100.1',
    '203.0.113.1',
    '192.88.99.1',
    // Multicast, reserved, broadcast.
    '224.0.0.1',
    '239.255.255.255',
    '240.0.0.1',
    '255.255.255.255',
    // IPv6: unique-local, site-local, multicast, documentation, and the unassigned.
    'fc00::1',
    'fd12:3456:789a::1',
    'fec0::1',
    'ff02::1',
    '2001:db8::1',
    '3fff::1',
    '4000::1',
    // An IPv4 address inside an IPv6 one is judged as that IPv4 address, in every such form.
    '::ffff:10.0.0.5',
    '::ffff:a00:5',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:0:10.0.0.5',
    '::10.0.0.5',
    '64:ff9b::a00:5',
    '64:ff9b:1::a00:5',
    '2002:a00:5::1',
    '2002:7f00:1::',
    '2001:0:a00:5::1',
    // Not an address at all.
    'localhost',
    '',
    '1.2.3',
    '256.1.1.1',
    '1.2.3.4.5',
    ':::',
    '12345::',
  ])('%s is not', (address) => {
    expect(isPublicAddress(address)).toBe(false)
  })
})

describe('a guarded fetch', () => {
  const never = async () => {
    throw new Error('asked the network')
  }

  it('refuses an address on a private network before anything is sent', async () => {
    const safeFetch = createSafeFetch({ lookup: never, transport: never })
    for (const url of [
      'http://127.0.0.1/',
      'http://127.0.0.1:5432/',
      'http://10.0.0.5/hook',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://[::ffff:10.0.0.5]/',
      'http://[fd00::1]/',
      // The forms a URL allows for the same addresses: read as the connection would read them.
      'http://2130706433/',
      'http://0x7f.0.0.1/',
      'http://127.1/',
      'http://0177.0.0.1/',
      'http://0/',
    ]) {
      await expect(safeFetch(url), url).rejects.toBeInstanceOf(PrivateAddressError)
    }
  })

  it('refuses a name that leads to a private address, even beside a public one', async () => {
    const answers: Record<string, string[]> = {
      'inside.example': ['10.0.0.5'],
      'both.example': ['93.184.216.34', '127.0.0.1'],
      'metadata.example': ['169.254.169.254'],
      'six.example': ['::ffff:10.0.0.5'],
    }
    const safeFetch = createSafeFetch({
      lookup: async (host) => answers[host] ?? [],
      transport: never,
    })
    for (const host of Object.keys(answers)) {
      await expect(safeFetch(`https://${host}/hook`), host).rejects.toBeInstanceOf(
        PrivateAddressError,
      )
    }
    // A name with no address is a failure to reach it, not a refusal.
    await expect(safeFetch('https://nowhere.example/')).rejects.not.toBeInstanceOf(
      PrivateAddressError,
    )
  })

  it('only speaks http and https, to an address without a user name', async () => {
    const safeFetch = createSafeFetch({ lookup: never, transport: never })
    await expect(safeFetch('file:///etc/passwd')).rejects.toThrow(/http/)
    await expect(safeFetch('ftp://93.184.216.34/')).rejects.toThrow(/http/)
    await expect(safeFetch('https://user:pass@93.184.216.34/')).rejects.toThrow(/user name/)
    await expect(safeFetch('not an address')).rejects.toThrow(/http/)
  })

  it('connects to the address it checked, asking the name once', async () => {
    let asked = 0
    const seen: { host?: string; path?: string } = {}
    const port = await local((request, response) => {
      seen.host = request.headers.host
      seen.path = request.url
      response.end('hello')
    })
    const safeFetch = createSafeFetch({
      allowPrivate: true,
      lookup: async () => {
        asked++
        // A second answer would be the rebinding: the name is never asked again.
        return asked === 1 ? ['127.0.0.1'] : ['203.0.113.9']
      },
    })
    const response = await safeFetch(`http://hooks.example:${port}/in?x=1`, { method: 'POST' })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('hello')
    expect(seen).toEqual({ host: `hooks.example:${port}`, path: '/in?x=1' })
    expect(asked).toBe(1)
  })

  it('sends the method, headers and body, and hands back the status and headers', async () => {
    const got: { method?: string; type?: string; body?: string } = {}
    const port = await local((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        got.method = request.method
        got.type = request.headers['content-type']
        got.body = Buffer.concat(chunks).toString()
        response.writeHead(202, { 'x-seen': 'yes' }).end()
      })
    })
    const safeFetch = createSafeFetch({ allowPrivate: true })
    const response = await safeFetch(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}',
    })
    expect(response.status).toBe(202)
    expect(response.headers.get('x-seen')).toBe('yes')
    expect(got).toEqual({ method: 'POST', type: 'application/json', body: '{"a":1}' })
  })

  it('never follows a redirect: it could lead inside', async () => {
    let inside = 0
    const target = await local((_request, response) => {
      inside++
      response.end('secret')
    })
    const port = await local((_request, response) => {
      response.writeHead(302, { location: `http://127.0.0.1:${target}/` }).end()
    })
    const safeFetch = createSafeFetch({ allowPrivate: true })
    const response = await safeFetch(`http://127.0.0.1:${port}/`)
    expect(response.status).toBe(302)
    expect(inside).toBe(0)
  })

  it('stops reading an answer past the size it was given', async () => {
    const port = await local((_request, response) => {
      response.end('x'.repeat(5000))
    })
    const safeFetch = createSafeFetch({ allowPrivate: true })
    const small = await safeFetch(`http://127.0.0.1:${port}/`, { maxBytes: 5000 })
    expect((await small.text()).length).toBe(5000)
    const big = await safeFetch(`http://127.0.0.1:${port}/`, { maxBytes: 4999 })
    await expect(big.text()).rejects.toThrow(/larger than/)
  })

  it('gives up when the signal says so', async () => {
    const port = await local(() => {
      // Never answers.
    })
    const safeFetch = createSafeFetch({ allowPrivate: true })
    await expect(
      safeFetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(100) }),
    ).rejects.toThrow()
  })

  it('reaches a private address only where the deploy allows it', async () => {
    const port = await local((_request, response) => response.end('ok'))
    const url = `http://127.0.0.1:${port}/`
    await expect(createSafeFetch({})(url)).rejects.toBeInstanceOf(PrivateAddressError)
    expect((await createSafeFetch({ allowPrivate: true })(url)).status).toBe(200)
  })
})
