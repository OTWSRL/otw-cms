import { createServer, get as httpGet, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { ControlError, createControlServer } from '../src/serve/control.ts'
import { isIP } from 'node:net'
import {
  addressForList,
  addressHeaderName,
  fromConnection,
  proxyTrust,
  readAddress,
  UNKNOWN_VISITOR,
} from '@otwdesign/core'
import {
  addressProblem,
  addressProblemNotice,
  createProxy,
  forwardedHeaders,
  proxyOptionsFromEnv,
  releaseAddressEnv,
} from '../src/serve/proxy.ts'

// A proxy of the operator's on their network, which `CMS_TRUST_PROXY` lists by its range:
// `1` is this machine only (round eight's m2, finding 1).
const LAN = proxyTrust(['10.0.0.0/8'])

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
      // This test's own connection, from this machine and with nothing of a proxy's: itself.
      forwardedFor: '127.0.0.1',
      forwardedHost: `127.0.0.1:${port}`,
      body: 'hello',
      realIp: '127.0.0.1',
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
  /** What a release makes of what this proxy writes, with the settings `cms serve` gives it. */
  const asRead = (told: Record<string, string | string[]>) =>
    fromConnection('127.0.0.1', () =>
      readAddress(
        new Headers(told as Record<string, string>),
        releaseAddressEnv().CMS_TRUST_PROXY === '1',
        addressHeaderName(releaseAddressEnv().CMS_ADDRESS_HEADER),
      ),
    )

  it('passes the browser’s word on to the release, untouched', () => {
    // The release's door goes by Sec-Fetch-Dest: a proxy that dropped it would have every
    // signed-in form refused there (round six's k1, finding 4).
    const sent = {
      host: 'shop.example',
      'sec-fetch-dest': 'iframe',
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate',
    }
    for (const peer of ['1.2.3.7', '127.0.0.1']) {
      const told = forwardedHeaders(sent, peer, false)
      expect(told['sec-fetch-dest'], peer).toBe('iframe')
      expect(told['sec-fetch-site'], peer).toBe('cross-site')
      expect(told['sec-fetch-mode'], peer).toBe('navigate')
    }
  })

  it('is the connection’s own address for a visitor, whatever the visitor wrote', () => {
    const told = forwardedHeaders(carried, '1.2.3.7', false)
    expect(told['x-real-ip']).toBe('1.2.3.7')
    expect(told['x-forwarded-for']).toBe('1.2.3.7')
    // The site's address is the one asked for, over the proxy's own plain HTTP.
    expect(told['x-forwarded-host']).toBe('shop.example')
    expect(told['x-forwarded-proto']).toBe('http')
    expect(told.forwarded).toBeUndefined()
    // The rest of the request is the visitor's to send.
    expect(told.host).toBe('shop.example')
    expect(told.cookie).toBe('a=b')
    // A fresh address in every request is one visitor all the same.
    for (const written of ['1.1.1.1', '2.2.2.2', 'not an address', '', '127.0.0.1']) {
      expect(forwardedHeaders({ ...carried, 'x-real-ip': written }, '1.2.3.7', false)).toEqual(told)
    }
  })

  it('is what a proxy on this machine says in the header the operator names', () => {
    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      // As nginx and Caddy send it when they set both: what the visitor wrote first, then the
      // address they saw, and that address again.
      const told = forwardedHeaders(
        { ...carried, 'x-forwarded-for': '6.6.6.6, 1.2.3.7', 'x-real-ip': '1.2.3.7' },
        peer,
        false,
        'x-real-ip',
      )
      // One address, said once in each header: nothing of the visitor's own goes on.
      expect(told['x-forwarded-for'], peer).toBe('1.2.3.7')
      expect(told['x-real-ip'], peer).toBe('1.2.3.7')
      expect(told['x-forwarded-host'], peer).toBe('evil.example')
      expect(told['x-forwarded-proto'], peer).toBe('https')
      // `Forwarded` says the same things a third way, and is read by nothing here: dropped.
      expect(told.forwarded, peer).toBeUndefined()
    }
  })

  it('is nobody while a proxy’s header isn’t named: no header is believed without a name', () => {
    // A proxy writes one of the two headers and lets the other by as the visitor wrote it, or
    // is a tunnel that writes neither. Which, nothing here can tell, so neither is believed.
    for (const sent of [
      { 'x-real-ip': '1.2.3.7' },
      { 'x-forwarded-for': '6.6.6.6, 1.2.3.7' },
      { 'x-real-ip': '1.2.3.7', 'x-forwarded-for': '6.6.6.6, 1.2.3.7' },
      { 'x-real-ip': '5.6.7.2', 'x-forwarded-for': '9.9.2.1' },
      { 'x-real-ip': '9.9.3.1', 'x-forwarded-for': '127.0.0.1' },
      { 'x-forwarded-proto': 'https' },
    ]) {
      const told = forwardedHeaders({ host: 'shop.example', ...sent }, '127.0.0.1', false)
      expect(told['x-real-ip'], JSON.stringify(sent)).toBe(UNKNOWN_VISITOR)
      expect(told['x-forwarded-for']).toBe(UNKNOWN_VISITOR)
      expect(told['x-forwarded-host']).toBe('shop.example')
      // The same from a proxy elsewhere the operator vouched for.
      const far = forwardedHeaders(
        { host: 'shop.example', ...sent },
        '10.0.0.5',
        true,
        null,
        false,
        LAN,
      )
      expect(far['x-real-ip']).toBe(UNKNOWN_VISITOR)
      expect(far['x-forwarded-for']).toBe(UNKNOWN_VISITOR)
    }
    // A vouched-for proxy's request that carries nothing at all is still that proxy's.
    expect(
      forwardedHeaders({ host: 'shop.example' }, '10.0.0.5', true, null, false, LAN)['x-real-ip'],
    ).toBe(UNKNOWN_VISITOR)
  })

  it('names a caller on this machine or a private network as itself, which a release lets into nothing', () => {
    // A script or a health check beside the site, an office on the network, a proxy nobody
    // named: each is the address it connects from. Counted by that address, one count for
    // all that a proxy there passes on; and no list of a key's is asked about it.
    for (const peer of ['127.0.0.1', '::1', '10.0.0.5', '172.19.0.3', '192.168.1.9', 'fd00::5']) {
      const told = forwardedHeaders({ host: 'shop.example' }, peer, false)
      expect(told['x-real-ip'], peer).toBe(peer)
      const read = asRead(told)
      expect(read, peer).toMatchObject({ address: peer, visitor: true, said: true })
      expect(addressForList(read), peer).toEqual({ refused: 'near' })
    }
    // From a private network a proxy's headers change nothing of that: they are not read.
    for (const sent of [
      { 'x-forwarded-for': '1.2.3.7' },
      { 'x-real-ip': '127.0.0.1' },
      { 'x-real-ip': '1.2.3.7', via: '1.1 nginx' },
    ]) {
      for (const named of [null, 'x-real-ip', 'x-forwarded-for']) {
        const told = forwardedHeaders({ host: 'shop.example', ...sent }, '10.0.0.5', false, named)
        expect(told['x-real-ip'], JSON.stringify(sent)).toBe('10.0.0.5')
        expect(addressForList(asRead(told))).toEqual({ refused: 'near' })
      }
    }
  })

  it('names nobody in a way a release older than the rule keeps shut too', () => {
    // The release behind this proxy may be the one on record from before an update, or one an
    // administrator rolled back to. Such a release takes X-Real-IP for the visitor's address
    // and, where the header is missing or empty, falls back to its connection: this proxy, on
    // this machine, which a key good "only from the server" lets in. So the header is never
    // left out, and what stands for nobody is an address no list of an owner's holds: not
    // this machine's, not a private network's, and routed nowhere.
    const told = forwardedHeaders(
      { host: 'shop.example', 'x-forwarded-for': '6.6.6.6' },
      '127.0.0.1',
      false,
    )
    const address = String(told['x-real-ip'])
    expect(isIP(address)).toBe(6)
    expect(address).toBe('100::1')
    expect(address).not.toMatch(/^(::1|::ffff:|f[cde]|127\.|10\.|192\.168\.|172\.)/i)
    // Both address headers say the same.
    expect(told['x-forwarded-for']).toBe(address)
  })

  it('names only a visitor that connects from the internet to a release from before 1.26.0', () => {
    // That release has none of today's rules: it takes this machine's address or a private
    // network's from this header for a caller that is really there, and opens a key's list
    // to it. Nothing but a connection's own address is good enough for it.
    const older = (
      headers: Record<string, string>,
      peer: string,
      outerProxy = false,
      named: string | null = null,
    ) => forwardedHeaders({ host: 'shop.example', ...headers }, peer, outerProxy, named, true)
    expect(older({}, '1.2.3.7')['x-real-ip']).toBe('1.2.3.7')
    expect(older(carried, '1.2.3.7')['x-forwarded-for']).toBe('1.2.3.7')
    // This machine and a private network: nobody, with or without a word of a proxy's.
    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '10.0.0.5', '192.168.1.9']) {
      const carrying: Record<string, string>[] = [
        {},
        { 'x-real-ip': '127.0.0.1' },
        { 'x-real-ip': '1.2.3.9' },
        { 'x-forwarded-for': '6.6.6.6, 10.0.0.9' },
      ]
      for (const sent of carrying) {
        for (const named of [null, 'x-real-ip', 'x-forwarded-for']) {
          const told = older(sent, peer, false, named)
          expect(told['x-real-ip'], `${peer} ${JSON.stringify(sent)} ${named}`).toBe(
            UNKNOWN_VISITOR,
          )
          expect(told['x-forwarded-for']).toBe(UNKNOWN_VISITOR)
        }
      }
    }
    // Behind a proxy of the operator's, every connection that proxy uses is nobody, whatever
    // its header says. This is the cost of rolling back. A connection from the internet,
    // past the proxy, is its own caller, as it is to a release of today.
    for (const peer of ['10.0.0.5', '127.0.0.1']) {
      expect(older({ 'x-real-ip': '1.2.3.9' }, peer, true, 'x-real-ip')['x-real-ip'], peer).toBe(
        UNKNOWN_VISITOR,
      )
      expect(older({ 'x-real-ip': '127.0.0.1' }, peer, true, 'x-real-ip')['x-real-ip'], peer).toBe(
        UNKNOWN_VISITOR,
      )
    }
    expect(older({ 'x-real-ip': '127.0.0.1' }, '5.6.7.4', true, 'x-real-ip')['x-real-ip']).toBe(
      '5.6.7.4',
    )
    // The same requests to a release of today, for what the rule takes away.
    expect(
      forwardedHeaders({ 'x-real-ip': '1.2.3.9' }, '10.0.0.5', true, 'x-real-ip', false, LAN)[
        'x-real-ip'
      ],
    ).toBe('1.2.3.9')
  })

  it('never leaves the address out, or empty, or anything that is not one', () => {
    const peers = ['1.2.3.7', '127.0.0.1', '::1', '10.0.0.5', '2a01:4f8::7', 'fd00::5']
    const sent: Record<string, string>[] = [
      {},
      { 'x-real-ip': '' },
      { 'x-real-ip': 'unix:' },
      { 'x-real-ip': '1.2.3.9' },
      { 'x-forwarded-for': ', ' },
      { 'x-forwarded-for': '6.6.6.6,' },
      { 'x-real-ip': '100::1' },
    ]
    for (const peer of peers) {
      for (const headers of sent) {
        for (const outerProxy of [false, true]) {
          for (const named of [null, 'x-real-ip', 'x-forwarded-for']) {
            for (const older of [false, true]) {
              const told = forwardedHeaders(headers, peer, outerProxy, named, older)
              const where = `${peer} ${JSON.stringify(headers)} ${outerProxy} ${named} ${older}`
              expect(isIP(String(told['x-real-ip'])), where).not.toBe(0)
              expect(told['x-forwarded-for'], where).toBe(told['x-real-ip'])
            }
          }
        }
      }
    }
  })

  it('reaches a release as the visitor only where the proxy knew the visitor', () => {
    const sent = { host: 'shop.example', 'x-real-ip': '1.2.3.7', 'x-forwarded-for': '6.6.6.6' }
    // A visitor's own connection, whatever they wrote.
    expect(asRead(forwardedHeaders(sent, '5.6.7.4', false))).toMatchObject({
      address: '5.6.7.4',
      visitor: true,
    })
    // A proxy on this machine whose header is named.
    expect(asRead(forwardedHeaders(sent, '127.0.0.1', false, 'x-real-ip'))).toMatchObject({
      address: '1.2.3.7',
      visitor: true,
    })
    // The same proxy with no header named, or without the named one: the address for nobody
    // arrives, which a release reads as no visitor: counted as this machine, and let into
    // nothing that allows by address.
    expect(forwardedHeaders(sent, '127.0.0.1', false)['x-real-ip']).toBe(UNKNOWN_VISITOR)
    for (const named of [null, 'cf-connecting-ip']) {
      const read = asRead(forwardedHeaders(sent, '127.0.0.1', false, named))
      expect(read).toMatchObject({ address: '127.0.0.1', visitor: false })
      expect(addressForList(read)).toEqual({ refused: 'unknown' })
    }
  })

  it('knows what an operator may want to put right about a request’s address', () => {
    const host = { host: 'shop.example' }
    const problem = (
      headers: Record<string, string>,
      peer: string,
      outerProxy: boolean,
      named: string | null,
    ) => addressProblem({ ...host, ...headers }, peer, outerProxy, named, LAN)

    // A proxy on this machine, by any header proxies write, and none named.
    for (const header of [
      'x-real-ip',
      'x-forwarded-for',
      'forwarded',
      'via',
      'cf-connecting-ip',
      'x-azure-clientip',
    ]) {
      expect(problem({ [header]: '1.2.3.7' }, '127.0.0.1', false, null), header).toBe('unnamed')
    }
    // A script on this machine sends none of them: nothing to say.
    expect(problem({}, '127.0.0.1', false, null)).toBeNull()
    expect(problem({}, '127.4.4.4', false, null)).toBeNull()
    // Once the operator has said a proxy is in front, every request is that proxy's.
    expect(problem({}, '10.0.0.5', true, null)).toBe('unnamed')
    expect(problem({ 'cf-connecting-ip': '1.2.3.7' }, '10.0.0.5', true, null)).toBe('unnamed')

    // A header is named and the request came without it, or with something that isn't an
    // address in it: a proxy that writes another one.
    expect(problem({ 'x-forwarded-for': '1.2.3.7' }, '127.0.0.1', false, 'x-real-ip')).toBe(
      'missing',
    )
    expect(problem({ 'x-real-ip': 'unix:' }, '127.0.0.1', false, 'x-real-ip')).toBe('missing')
    expect(problem({}, '10.0.0.5', true, 'cf-connecting-ip')).toBe('missing')
    // The shortest proxy block writes the site's address and nothing of the visitor's.
    expect(problem({ 'x-forwarded-host': 'shop.example' }, '127.0.0.1', false, 'x-real-ip')).toBe(
      'missing',
    )
    expect(problem({ 'x-forwarded-proto': 'https' }, '127.0.0.1', false, null)).toBe('unnamed')
    // A request from this machine with nothing of a proxy's is a script's own: no problem.
    // Under CMS_TRUST_PROXY=1 too: a health check on this machine is counted as itself, as the
    // handbook says, never logged as a proxy that forgot its header (round nine's n3, finding 9).
    expect(problem({}, '127.0.0.1', true, 'x-real-ip')).toBeNull()
    expect(
      forwardedHeaders({ host: 'shop.example' }, '127.0.0.1', true, 'x-real-ip')['x-real-ip'],
    ).toBe('127.0.0.1')
    // One that carries a proxy's headers and not the one named is still a proxy's slip.
    expect(problem({ 'x-forwarded-proto': 'https' }, '127.0.0.1', true, 'x-real-ip')).toBe(
      'missing',
    )
    expect(problem({}, '127.0.0.1', false, 'x-real-ip')).toBeNull()
    // The header named is a proxy's word whatever its name, though it holds nothing readable:
    // one cms serve doesn't know by name was taken for this machine's own (round ten's o3, 7).
    for (const named of ['x-client-addr', 'x-cluster-client-ip', 'x-envoy-external-address']) {
      expect(problem({ [named]: 'unknown' }, '127.0.0.1', true, named), named).toBe('missing')
      expect(problem({ [named]: 'unknown' }, '127.0.0.1', false, named), named).toBe('missing')
    }
    // Named and there: in order.
    expect(problem({ 'x-real-ip': '1.2.3.7' }, '127.0.0.1', false, 'x-real-ip')).toBeNull()
    expect(
      problem({ 'x-forwarded-for': '6.6.6.6, 1.2.3.7' }, '10.0.0.5', true, 'x-forwarded-for'),
    ).toBeNull()

    // From a private network: an office or a container is nothing to say, and a request that
    // carries a proxy's headers from there may be a proxy nobody named.
    for (const peer of ['10.0.0.5', '172.19.0.3', '192.168.1.9', 'fd00::5', '100.64.0.7']) {
      expect(problem({}, peer, false, null), peer).toBeNull()
      expect(problem({ 'x-forwarded-for': '1.2.3.7' }, peer, false, null), peer).toBe('undeclared')
      expect(problem({ 'x-real-ip': '1.2.3.7' }, peer, false, 'x-real-ip'), peer).toBe('undeclared')
    }
    // Not a private network, though not the internet's either: 6to4 and Teredo carry its
    // callers, and a range kept for another use is nobody's network (round eight's m3,
    // finding 5).
    for (const peer of ['2002:c000:201::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '198.18.0.1']) {
      expect(problem({ 'x-forwarded-for': '1.2.3.7' }, peer, false, null), peer).toBe('untrusted')
    }
    // Once a proxy is said to be in front, a private network it isn't listed for is a caller
    // past it, never one more proxy to declare with `1`, which is set already.
    expect(problem({ 'x-forwarded-for': '1.2.3.7' }, '172.20.0.9', true, 'x-forwarded-for')).toBe(
      'untrusted',
    )
    // From the internet nobody vouched for: a proxy's headers, named or not, are not read.
    expect(problem({ 'x-forwarded-for': '1.2.3.7' }, '5.6.7.4', false, null)).toBe('untrusted')
    expect(problem({ 'x-edge-ip': '1.2.3.7' }, '5.6.7.4', false, 'x-edge-ip')).toBe('untrusted')
    // A plain visitor.
    expect(problem({}, '1.2.3.7', false, null)).toBeNull()
    expect(problem({}, '1.2.3.7', false, 'x-real-ip')).toBeNull()

    // Each is said in words an operator can act on, with no one header pushed as the answer.
    expect(addressProblemNotice('unnamed', '127.0.0.1', null)).toMatch(
      /CMS_ADDRESS_HEADER names no header.*x-forwarded-for.*x-real-ip/,
    )
    expect(addressProblemNotice('missing', '127.0.0.1', 'x-real-ip')).toContain(
      'without the header CMS_ADDRESS_HEADER names (x-real-ip)',
    )
    // What happened, never from where: a line that names a stranger's address, with advice
    // to list the addresses a proxy connects from, leads to trusting the stranger (round
    // eight's m1, m2, m3).
    const untrusted = addressProblemNotice('untrusted', '5.6.7.4', null)
    expect(untrusted).toContain(
      'list the addresses and ranges it connects from in CMS_TRUST_PROXY in the environment of cms serve, from your network’s settings or as its provider publishes them, never an address read from a log',
    )
    expect(untrusted).toContain(
      'cms serve takes a proxy’s word from this machine, and from the addresses and ranges CMS_TRUST_PROXY lists',
    )
    expect(untrusted).not.toContain('5.6.7.4')
    expect(untrusted).not.toContain('private networks')
    const undeclared = addressProblemNotice('undeclared', '172.19.0.3', null, ['x-real-ip', 'via'])
    expect(undeclared).toContain(
      'a request from a private network carried a proxy’s headers (x-real-ip, via), and cms serve was not told of a proxy',
    )
    expect(undeclared).not.toContain('172.19.0.3')
    // A proxy in another container is not this machine: `=1` would not take its word.
    expect(undeclared).not.toContain('CMS_TRUST_PROXY=1')
    expect(undeclared).toMatch(
      /list the addresses it connects from in CMS_TRUST_PROXY.*CMS_ADDRESS_HEADER/,
    )
    expect(undeclared).toContain(
      'If callers on that network reach cms serve directly, nothing needs doing.',
    )
    // Ten minutes on, how many, from however many addresses.
    expect(
      addressProblemNotice('untrusted', '5.6.7.4', null, [], {
        requests: 40,
        since: Date.UTC(2026, 11, 17, 9, 5),
      }),
    ).toMatch(
      /^cms: 40 requests since 2026-12-17 09:05 UTC from a connection .* were counted as that connection/,
    )
    // A count names nothing of any one request: neither the headers nor the proxy's own
    // connection (round ten's o1, finding 2).
    const later = { requests: 7, since: Date.UTC(2026, 11, 17, 9, 5) }
    expect(addressProblemNotice('undeclared', '172.19.0.3', null, ['via'], later)).not.toMatch(
      /via|172\.19/,
    )
    expect(addressProblemNotice('missing', '10.0.0.5', 'x-real-ip', [], later)).not.toContain(
      '10.0.0.5',
    )
    expect(addressProblemNotice('missing', '10.0.0.5', 'x-real-ip')).toContain('(10.0.0.5)')
    // No notice names a setting that is not there.
    for (const kind of ['unnamed', 'missing', 'untrusted', 'undeclared'] as const) {
      expect(addressProblemNotice(kind, '10.0.0.5', 'x-real-ip', ['via'])).not.toContain(
        'CMS_DIRECT',
      )
    }
  })

  it('reads its own settings from the environment of cms serve, and says what is wrong in them', () => {
    // What it read, without the matcher it made of it (a function, held by the test below).
    const read = (env: Record<string, string>) => {
      const { outerProxy, addressHeader, notices } = proxyOptionsFromEnv(env)
      return { outerProxy, addressHeader, notices }
    }
    expect(read({})).toEqual({ outerProxy: false, addressHeader: null, notices: [] })
    // Named alone, believed from this machine: said back too (round seven's l3, finding 6).
    expect(read({ CMS_ADDRESS_HEADER: ' X-Real-IP ' })).toEqual({
      outerProxy: false,
      addressHeader: 'x-real-ip',
      notices: [
        'cms: CMS_ADDRESS_HEADER: cms serve takes x-real-ip from connections from this machine only, a proxy beside it; with no CMS_TRUST_PROXY, no other connection’s is taken.',
      ],
    })
    // Said back at every start: whose word it takes, and from where.
    expect(read({ CMS_TRUST_PROXY: 'true', CMS_ADDRESS_HEADER: 'x-forwarded-for' })).toEqual({
      outerProxy: true,
      addressHeader: 'x-forwarded-for',
      notices: [
        'cms: CMS_TRUST_PROXY: cms serve takes x-forwarded-for from connections from this machine only; a connection from anywhere else is its own caller for its address, whatever it writes, and one whose address isn’t known is nobody.',
      ],
    })
    // A proxy vouched for and no header named: said at start, before any request.
    expect(read({ CMS_TRUST_PROXY: '1' }).notices).toEqual([
      expect.stringContaining('CMS_ADDRESS_HEADER names no header'),
    ])
    // A yes that isn't read as one, and a name that isn't one.
    expect(read({ CMS_TRUST_PROXY: 'yes' })).toEqual({
      outerProxy: false,
      addressHeader: null,
      notices: [
        expect.stringContaining(
          'CMS_TRUST_PROXY holds “yes”, which is not read as yes or as addresses',
        ),
      ],
    })
    expect(read({ CMS_ADDRESS_HEADER: 'x real ip' })).toEqual({
      outerProxy: false,
      addressHeader: null,
      notices: [expect.stringContaining('CMS_ADDRESS_HEADER isn’t a header’s name')],
    })
    // A header that carries what the visitor wrote about the site is never the address (round
    // nine's n3, finding 2): not read, and said, as at the site.
    expect(read({ CMS_ADDRESS_HEADER: 'x-forwarded-host' })).toEqual({
      outerProxy: false,
      addressHeader: null,
      notices: [
        'cms: CMS_ADDRESS_HEADER names x-forwarded-host, which carries what the visitor wrote about the request or the site, never their address, and is not read. Name the header your proxy writes the visitor’s address in, such as x-forwarded-for or x-real-ip.',
      ],
    })
  })

  it('says at start which entries of its trust it doesn’t read, and why', () => {
    // Removed, neither line failed a test for three rounds (round nine's n3, findings 10:
    // n06 and n07).
    expect(
      proxyOptionsFromEnv({ CMS_TRUST_PROXY: '0.0.0.0/0', CMS_ADDRESS_HEADER: 'x-real-ip' })
        .notices,
    ).toContainEqual(
      'cms: CMS_TRUST_PROXY lists ranges so wide they take in much of the internet, and they are not read: 0.0.0.0/0. List the addresses and ranges your proxy connects from, as its provider publishes them.',
    )
    expect(
      proxyOptionsFromEnv({
        CMS_TRUST_PROXY: '173.245.48.0/20 fe80::1%eth0',
        CMS_ADDRESS_HEADER: 'x-real-ip',
      }).notices,
    ).toContainEqual(
      'cms: CMS_TRUST_PROXY lists what isn’t an address or a range, and is not read for it: fe80::1%eth0. An address with an interface (%eth0) is never one a connection is noted from: write it without.',
    )
  })

  it('takes a proxy’s word from the connections it uses, and every other connection as its own caller', () => {
    // Ranges for a proxy that connects from the internet, such as a CDN; and what isn't one.
    const cdn = proxyOptionsFromEnv({
      CMS_TRUST_PROXY: '173.245.48.0/20, 2400:cb00::/32 nonsense',
      CMS_ADDRESS_HEADER: 'cf-connecting-ip',
    })
    expect(cdn.outerProxy).toBe(true)
    expect(cdn.notices).toEqual([
      expect.stringContaining(
        'CMS_TRUST_PROXY lists what isn’t an address or a range, and is not read for it: nonsense',
      ),
      expect.stringContaining(
        'takes cf-connecting-ip from connections from this machine and from 2 ranges (173.245.48.0/20, 2400:cb00::/32)',
      ),
    ])
    const sent = {
      host: 'shop.example',
      'cf-connecting-ip': '1.2.3.9',
      'x-forwarded-host': 'evil.example',
    }
    const at = (peer: string, options: ReturnType<typeof proxyOptionsFromEnv>) =>
      forwardedHeaders(sent, peer, options.outerProxy, options.addressHeader, false, options.trusts)
    // The CDN, and a proxy beside cms serve: their word.
    expect(at('173.245.48.9', cdn)['x-real-ip']).toBe('1.2.3.9')
    expect(at('173.245.48.9', cdn)['x-forwarded-host']).toBe('evil.example')
    expect(at('127.0.0.1', cdn)['x-real-ip']).toBe('1.2.3.9')
    // Anyone else, a private network included once ranges are listed: their own address,
    // and no word of theirs for the site's own address.
    for (const peer of ['5.6.7.8', '10.0.0.5']) {
      expect(at(peer, cdn)['x-real-ip'], peer).toBe(peer)
      expect(at(peer, cdn)['x-forwarded-host'], peer).toBe('shop.example')
    }
    // `1`: this machine is the proxy's, and every other connection is past it, a private
    // network's and a container engine's gateway included (round eight's m2, finding 1).
    const beside = proxyOptionsFromEnv({
      CMS_TRUST_PROXY: '1',
      CMS_ADDRESS_HEADER: 'cf-connecting-ip',
    })
    expect(at('127.0.0.1', beside)['x-real-ip']).toBe('1.2.3.9')
    expect(at('::1', beside)['x-real-ip']).toBe('1.2.3.9')
    for (const peer of ['10.0.0.5', '172.17.0.1', 'fd00::5', '5.6.7.8']) {
      expect(at(peer, beside)['x-real-ip'], peer).toBe(peer)
      expect(addressProblem(sent, peer, true, 'cf-connecting-ip', beside.trusts), peer).toBe(
        'untrusted',
      )
    }
    // A proxy on the network is listed by the range it connects from.
    const lan = proxyOptionsFromEnv({
      CMS_TRUST_PROXY: '10.0.0.0/8',
      CMS_ADDRESS_HEADER: 'cf-connecting-ip',
    })
    expect(at('10.0.0.5', lan)['x-real-ip']).toBe('1.2.3.9')
    expect(at('172.17.0.1', lan)['x-real-ip']).toBe('172.17.0.1')
    // A release from before 1.26.0 is never sent a CDN's word, nor the CDN for a visitor:
    // nobody, as for a proxy beside it (round six's k3, finding 1).
    expect(
      forwardedHeaders(sent, '173.245.48.9', cdn.outerProxy, cdn.addressHeader, true, cdn.trusts)[
        'x-real-ip'
      ],
    ).toBe(UNKNOWN_VISITOR)
    expect(
      forwardedHeaders(sent, '5.6.7.8', cdn.outerProxy, cdn.addressHeader, true, cdn.trusts)[
        'x-real-ip'
      ],
    ).toBe('5.6.7.8')
    expect(addressProblem(sent, '10.0.0.5', true, 'cf-connecting-ip', lan.trusts)).toBeNull()
  })

  it('tells each release that this proxy says who is asking, in X-Real-IP, and nothing more', () => {
    // A release that isn't told counts every visitor of the site as one. And no third
    // setting says an address is good for more: none is.
    expect(releaseAddressEnv()).toEqual({ CMS_TRUST_PROXY: '1', CMS_ADDRESS_HEADER: 'x-real-ip' })
  })

  it('is the one header the operator names, whatever else a request carries', () => {
    const sent = {
      host: 'shop.example',
      'x-real-ip': '5.6.7.2',
      'x-forwarded-for': '9.9.2.1',
      'cf-connecting-ip': '1.2.3.9',
    }
    const by = (named: string) => forwardedHeaders(sent, '127.0.0.1', false, named)['x-real-ip']
    expect(by('x-real-ip')).toBe('5.6.7.2')
    expect(by('x-forwarded-for')).toBe('9.9.2.1')
    expect(by('cf-connecting-ip')).toBe('1.2.3.9')
    // Named and missing: the request came some other way. Nobody is named to the release.
    expect(by('fly-client-ip')).toBe(UNKNOWN_VISITOR)
    // And a visitor's own connection is believed over anything it carries, named or not.
    expect(forwardedHeaders(sent, '1.2.3.7', false, 'x-real-ip')['x-real-ip']).toBe('1.2.3.7')
  })

  it('is what a proxy elsewhere says, once the operator has said one of theirs is in front', () => {
    const sent = { ...carried, 'x-forwarded-for': '1.2.3.7', 'x-real-ip': '1.2.3.7' }
    const told = forwardedHeaders(sent, '10.0.0.5', true, 'x-real-ip', false, LAN)
    expect(told['x-real-ip']).toBe('1.2.3.7')
    expect(told['x-forwarded-for']).toBe('1.2.3.7')
    // Without that word a connection is its caller's own, from the internet or a private network.
    expect(forwardedHeaders(sent, '5.6.7.4', false)['x-real-ip']).toBe('5.6.7.4')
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
    expect((await get({})).realIp).toBe('127.0.0.1')
    expect(warned).toEqual([])
    const first = await get({ 'x-forwarded-for': '1.2.3.7' })
    expect(first.realIp).toBe(UNKNOWN_VISITOR)
    await get({ 'x-real-ip': '1.2.3.8' })
    await get({ via: '1.1 edge' })
    await get({ 'x-forwarded-proto': 'https' })
    expect(warned).toEqual([expect.stringContaining('CMS_ADDRESS_HEADER names no header')])
    // Still so ten minutes later: said again, once.
    clock += 10 * 60_000
    await get({ 'x-forwarded-host': 'shop.example' })
    await get({ 'x-forwarded-for': '1.2.3.7' })
    expect(warned).toHaveLength(2)
  })

  it('doesn’t say again at the first request what it said at start', async () => {
    // A proxy vouched for and no header named: said when cms serve starts, and then ten
    // minutes on while it lasts, not at once again.
    const live = await release('one')
    const warned: string[] = []
    let clock = 1_000_000
    const port = await listen(
      createProxy(() => live, {
        outerProxy: true,
        warn: (message) => warned.push(message),
        now: () => clock,
      }),
    )
    await fetch(`http://127.0.0.1:${port}/`, { headers: { 'x-forwarded-for': '1.2.3.7' } })
    expect(warned).toEqual([])
    clock += 10 * 60_000
    await fetch(`http://127.0.0.1:${port}/`, { headers: { 'x-forwarded-for': '1.2.3.7' } })
    expect(warned).toEqual([expect.stringContaining('CMS_ADDRESS_HEADER names no header')])
  })

  it('says a kind of problem at once, then how many there were, never from where', async () => {
    // A line that names an address is one a stranger can make it name; with advice to list
    // what a proxy connects from, it leads the operator to trust the stranger (round eight's
    // m1, m2, m3). However many addresses send, the line counts them.
    const live = await release('one')
    const warned: string[] = []
    let clock = Date.UTC(2026, 11, 17, 9, 5)
    let from = '5.6.7.1'
    const timers: (() => void)[] = []
    const server = createProxy(() => live, {
      warn: (message) => warned.push(message),
      now: () => clock,
      schedule: (run) => void timers.push(run),
    })
    server.prependListener('connection', (socket) =>
      Object.defineProperty(socket, 'remoteAddress', { value: from }),
    )
    const port = await listen(server)
    const ask = () =>
      new Promise<void>((resolve, reject) => {
        httpGet(
          { host: '127.0.0.1', port, agent: false, headers: { 'x-forwarded-for': '1.2.3.7' } },
          (response) => response.resume().on('end', resolve),
        ).on('error', reject)
      })
    await ask()
    expect(warned).toEqual([
      expect.stringContaining(
        'cms: a request from a connection cms serve takes no proxy’s word from carried a proxy’s headers',
      ),
    ])
    for (let n = 2; n <= 6; n++) {
      from = `5.6.7.${n}`
      await ask()
    }
    from = '173.245.48.9'
    for (let n = 0; n < 8; n++) await ask()
    // A private network with nobody vouched for: a kind of its own, said at once.
    from = '10.0.0.5'
    await ask()
    expect(warned).toHaveLength(2)
    expect(warned[1]).toContain('a request from a private network carried a proxy’s headers')
    // Said when the window ends, not only with the next request, however long after (round
    // ten's o2, finding 5, for the site; cms serve is its twin), naming nothing of one request.
    clock += 10 * 60_000
    for (const run of timers.splice(0)) run()
    expect(warned).toHaveLength(3)
    expect(warned[2]).toContain('cms: 13 requests since 2026-12-17 09:05 UTC from a connection')
    from = '5.6.7.1'
    await ask()
    expect(warned).toHaveLength(3)
    for (const line of warned) {
      expect(line).not.toMatch(/5\.6\.7\.|173\.245|10\.0\.0\.5/)
    }
  })

  it('asks for each request whether the release that answers is an older one', async () => {
    // The release changes under the proxy at an update and at a roll back.
    const live = await release('one')
    let older = true
    const port = await listen(
      createProxy(() => live, { addressHeader: 'x-real-ip', older: () => older }),
    )
    const get = (headers: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${port}/`, { headers }).then((response) => response.json())
    // This test's connection is from this machine: nobody, to an older release.
    expect((await get()).realIp).toBe(UNKNOWN_VISITOR)
    expect((await get({ 'x-real-ip': '1.2.3.7' })).realIp).toBe(UNKNOWN_VISITOR)
    expect((await get({ 'x-real-ip': '127.0.0.1' })).forwardedFor).toBe(UNKNOWN_VISITOR)
    older = false
    expect((await get()).realIp).toBe('127.0.0.1')
    expect((await get({ 'x-real-ip': '1.2.3.7' })).realIp).toBe('1.2.3.7')
  })

  it('answers nobody, and asks no release, for a connection that has no address left', () => {
    // A connection reset before its request was read. Passed on, it would be a request from
    // no one, which a release from before 1.26.0 takes for this machine.
    let asked = 0
    const proxy = createProxy(() => {
      asked++
      return 1
    })
    for (const remoteAddress of [undefined, '', 'not an address']) {
      let destroyed = 0
      proxy.emit(
        'request',
        {
          headers: { host: 'shop.example' },
          socket: { remoteAddress, destroy: () => destroyed++ },
        },
        { writeHead: () => expect.unreachable('answered'), end: () => {} },
      )
      expect(destroyed, String(remoteAddress)).toBe(1)
    }
    expect(asked).toBe(0)
  })

  it('reads a link-local caller’s address without the interface it came by', () => {
    const told = forwardedHeaders({ host: 'shop.example' }, 'fe80::1', false)
    expect(told['x-real-ip']).toBe('fe80::1')
    // As the system gives it, the proxy cleans it before anything reads it: see createProxy.
    let passed: unknown
    const proxy = createProxy(() => null)
    proxy.emit(
      'request',
      {
        headers: {},
        socket: { remoteAddress: 'fe80::1%en0', destroy: () => (passed = 'destroyed') },
      },
      { writeHead: () => ({ end: () => (passed = 'answered') }) },
    )
    expect(passed).toBe('answered')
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
    expect((await get({ 'x-real-ip': '1.2.3.7' })).realIp).toBe('1.2.3.7')
    // A health check from this machine carries nothing of a proxy's: nobody's problem, and it
    // doesn't use up the line a proxy's missing header is said in.
    expect((await get({})).realIp).toBe('127.0.0.1')
    expect(warned).toEqual([])
    expect((await get({ 'x-forwarded-for': '1.2.3.8' })).realIp).toBe(UNKNOWN_VISITOR)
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
