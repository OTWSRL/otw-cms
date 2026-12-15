import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, get, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addressHeaderName, fromConnection, readAddress } from '@otwdesign/core'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  OWN_VERSION,
  publicProxy,
  releaseEnvironment,
  supervisorOptions,
} from '../src/serve/index.ts'

// The lines that join `cms serve`'s parts. Each is one a mistake could leave out without any
// part's own test failing, and each decides who a visitor is taken for.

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
/** A release stand-in that answers with the address header it was sent. */
const release = () =>
  listen(
    createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ realIp: request.headers['x-real-ip'] ?? null }))
    }),
  )

describe('what a release is started with', () => {
  it('tells it that cms serve says who is asking, and in which header', () => {
    const told = {
      controlUrl: 'http://127.0.0.1:4999',
      token: 'a-token',
      dataDir: '/site/.data/pglite',
      uploadsDir: '/site/.data/uploads',
    }
    const env = releaseEnvironment(told)
    // These and no other: no setting says an address is good for more than counting.
    expect(env).toEqual({
      CMS_SUPERVISOR_URL: 'http://127.0.0.1:4999',
      CMS_SUPERVISOR_TOKEN: 'a-token',
      // Without these two a release counts every visitor of the site as one.
      CMS_TRUST_PROXY: '1',
      CMS_ADDRESS_HEADER: 'x-real-ip',
      CMS_DATA_DIR: '/site/.data/pglite',
      CMS_UPLOADS_DIR: '/site/.data/uploads',
    })
    // With Postgres the release has no folder of the embedded database's to be told of.
    expect(
      'CMS_DATA_DIR' in
        releaseEnvironment({ controlUrl: 'u', token: 't', dataDir: null, uploadsDir: '/u' }),
    ).toBe(false)
    // A release started with them reads a visitor from what cms serve writes.
    const read = fromConnection('127.0.0.1', () =>
      readAddress(
        new Headers({ 'x-real-ip': '1.2.3.7' }),
        env.CMS_TRUST_PROXY === '1',
        addressHeaderName(env.CMS_ADDRESS_HEADER),
      ),
    )
    expect(read).toMatchObject({ address: '1.2.3.7', visitor: true })
  })
})

describe('the public proxy', () => {
  it('takes the word of a CDN it was told the ranges of, and of no other connection', async () => {
    const live = await release()
    const server = publicProxy(
      { CMS_TRUST_PROXY: '173.245.48.0/20', CMS_ADDRESS_HEADER: 'cf-connecting-ip' },
      () => live,
      () => {},
    )
    // Where each connection comes from, as the proxy sees it: this Mac has no other address
    // to connect from.
    let from = '173.245.48.9'
    server.prependListener('connection', (socket) =>
      Object.defineProperty(socket, 'remoteAddress', { value: from }),
    )
    const port = await listen(server)
    const ask = () =>
      new Promise<{ realIp: string }>((resolve, reject) => {
        get(
          { host: '127.0.0.1', port, agent: false, headers: { 'cf-connecting-ip': '1.2.3.9' } },
          (response) => {
            let body = ''
            response.on('data', (chunk) => (body += chunk))
            response.on('end', () => resolve(JSON.parse(body)))
          },
        ).on('error', reject)
      })
    // The CDN: its word.
    expect((await ask()).realIp).toBe('1.2.3.9')
    // A private network, once ranges are named, is not the proxy; nor is the internet.
    from = '10.0.0.5'
    expect((await ask()).realIp).toBe('10.0.0.5')
    from = '5.6.7.8'
    expect((await ask()).realIp).toBe('5.6.7.8')
  })

  it('is handed the header the operator named for cms serve, and believes it', async () => {
    const live = await release()
    const said: string[] = []
    const port = await listen(
      publicProxy(
        { CMS_ADDRESS_HEADER: 'X-Forwarded-For' },
        () => live,
        (line) => said.push(line),
      ),
    )
    const answer = await fetch(`http://127.0.0.1:${port}/`, {
      headers: { 'x-forwarded-for': '6.6.6.6, 1.2.3.7' },
    }).then((response) => response.json())
    // Read from the named header of a proxy on this machine: the last address in it. Said back
    // at start, and nothing more.
    expect(answer.realIp).toBe('1.2.3.7')
    expect(said).toEqual([
      expect.stringContaining(
        'cms serve takes x-forwarded-for from connections from this machine only',
      ),
    ])
  })

  it('says what is wrong in its settings when it is made, before any request', async () => {
    const live = await release()
    const said: string[] = []
    await listen(
      publicProxy(
        { CMS_TRUST_PROXY: '1' },
        () => live,
        (line) => said.push(line),
      ),
    )
    expect(said).toEqual([expect.stringContaining('CMS_ADDRESS_HEADER names no header')])

    const typed: string[] = []
    await listen(
      publicProxy(
        { CMS_TRUST_PROXY: 'yes', CMS_ADDRESS_HEADER: 'x real ip' },
        () => live,
        (line) => typed.push(line),
      ),
    )
    expect(typed).toEqual([
      expect.stringContaining('CMS_TRUST_PROXY holds “yes”'),
      expect.stringContaining('CMS_ADDRESS_HEADER isn’t a header’s name'),
    ])
  })

  it('is told, for each request, whether the release that answers is an older one', async () => {
    const live = await release()
    let older = false
    const port = await listen(
      publicProxy(
        {},
        () => live,
        () => {},
        () => older,
      ),
    )
    const ask = () => fetch(`http://127.0.0.1:${port}/`).then((response) => response.json())
    expect((await ask()).realIp).toBe('127.0.0.1')
    older = true
    expect((await ask()).realIp).toBe('100::1')
  })

  it('says what a request shows through the same output', async () => {
    const live = await release()
    const said: string[] = []
    const port = await listen(
      publicProxy(
        {},
        () => live,
        (line) => said.push(line),
      ),
    )
    await fetch(`http://127.0.0.1:${port}/`, { headers: { 'x-real-ip': '1.2.3.7' } })
    expect(said).toEqual([expect.stringContaining('CMS_ADDRESS_HEADER names no header')])
  })
})

describe('what the supervisor is told of itself', () => {
  it('is the version of the cms serve that is running', () => {
    const { version } = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string }
    expect(OWN_VERSION).toBe(version)
    expect(supervisorOptions('postgres')).toEqual({ database: 'postgres', ownVersion: version })
    expect(supervisorOptions('embedded')).toEqual({ database: 'embedded', ownVersion: version })
  })
})

// The whole program, started as an operator starts it, in front of a site whose `next` is a
// stand-in that answers with what it was started with and what reached it. `serve()` itself
// joins the parts above: a line left out there fails no part's own test.
describe('cms serve, running', () => {
  const BIN = fileURLToPath(new URL('../bin/cms.js', import.meta.url))
  const { version } = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as { version: string }
  let top: string
  const running: ChildProcess[] = []

  const STAND_IN = `const http = require('node:http')
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
const said = async () => {
  const answer = await fetch(process.env.CMS_SUPERVISOR_URL + '/status', {
    headers: { authorization: 'Bearer ' + process.env.CMS_SUPERVISOR_TOKEN },
  })
  return answer.json()
}
http
  .createServer(async (request, response) => {
    const status = request.url === '/who' ? await said().catch((error) => ({ error: String(error) })) : {}
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(
      JSON.stringify({
        realIp: request.headers['x-real-ip'] ?? null,
        forwardedFor: request.headers['x-forwarded-for'] ?? null,
        trustProxy: process.env.CMS_TRUST_PROXY ?? null,
        addressHeader: process.env.CMS_ADDRESS_HEADER ?? null,
        serveVersion: status.serveVersion ?? null,
        database: status.database ?? null,
      }),
    )
  })
  .listen(port, '127.0.0.1')
`

  beforeAll(async () => {
    top = await mkdtemp(join(tmpdir(), 'cms-serve-running-'))
    const write = async (file: string, text: string) => {
      await mkdir(dirname(join(top, file)), { recursive: true })
      await writeFile(join(top, file), text)
    }
    await write('fake-next/package.json', '{"name":"next","version":"16.4.6"}')
    await write('fake-next/dist/bin/next', STAND_IN)
    // The CMS as each site has it installed: of a release with today's rules for visitors'
    // addresses, and of one from before them. (This checkout's own packages still say the
    // last release's number, and are taken for it.)
    const sites: [site: string, installed: string][] = [
      ['site', '1.26.0'],
      ['older', '1.24.0'],
    ]
    for (const [site, installed] of sites) {
      await write(
        `cms-${site}/package.json`,
        JSON.stringify({ name: '@otwdesign/next', version: installed }),
      )
      await write(
        `${site}/package.json`,
        JSON.stringify({
          name: 'site',
          private: true,
          scripts: { build: 'node -e ""' },
          dependencies: { next: 'file:../fake-next', '@otwdesign/next': `file:../cms-${site}` },
        }),
      )
      await write(`${site}/cms.config.json`, '{"plugins":[]}')
      execFileSync('npm', ['install'], { cwd: join(top, site), env: quietNpm(top), stdio: 'pipe' })
    }
  }, 120_000)

  afterEach(async () => {
    await Promise.all(running.splice(0).map(stopped))
  })
  afterAll(() => rm(top, { recursive: true, force: true }))

  /** `cms serve` for the site, with `env` beside what npm needs; resolves once it serves. */
  async function serving(env: Record<string, string>, site = 'site') {
    const port = await freePort()
    const child = spawn(
      process.execPath,
      [BIN, 'serve', '--root', join(top, site), '--port', String(port), '--hostname', '127.0.0.1'],
      { env: { ...quietNpm(top), ...env }, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    running.push(child)
    let output = ''
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (chunk: string) => (output += chunk))
    }
    const deadline = Date.now() + 90_000
    while (!output.includes(`cms: serving on http://127.0.0.1:${port}`)) {
      if (child.exitCode !== null)
        throw new Error(`cms serve ended (${child.exitCode}):\n${output}`)
      if (Date.now() > deadline) throw new Error(`cms serve never served:\n${output}`)
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    const ask = (path: string, headers: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${port}${path}`, { headers }).then(
        (response) => response.json() as Promise<Record<string, string | null>>,
      )
    return { ask, output: () => output }
  }

  it(
    'starts its release behind its own proxy, told who is asking, and is the version it says',
    { timeout: 150_000 },
    async () => {
      const { ask, output } = await serving({})
      const who = await ask('/who')
      // What every release is started with: this proxy says who is asking, in X-Real-IP.
      expect(who).toMatchObject({ trustProxy: '1', addressHeader: 'x-real-ip' })
      // What the supervisor says of itself to the site it serves.
      expect(who).toMatchObject({ serveVersion: version, database: 'embedded' })
      // This test's connection is from this machine: itself while it carries nothing of a
      // proxy's, and nobody's once it does, which is said through cms serve's own output.
      expect(who.realIp).toBe('127.0.0.1')
      expect((await ask('/', { 'x-real-ip': '1.2.3.7' })).realIp).toBe('100::1')
      expect(output()).toContain('CMS_ADDRESS_HEADER names no header')
      expect(output()).not.toContain('from before 1.26.0')
    },
  )

  it('reads a proxy in front of it from its environment', { timeout: 150_000 }, async () => {
    const proxied = await serving({ CMS_TRUST_PROXY: '1', CMS_ADDRESS_HEADER: 'x-forwarded-for' })
    expect(await proxied.ask('/', { 'x-forwarded-for': '6.6.6.6, 1.2.3.7' })).toMatchObject({
      realIp: '1.2.3.7',
      forwardedFor: '1.2.3.7',
    })
    // A setting of an earlier draft of this version means nothing, to cms serve or a release.
    const once = await serving({ CMS_DIRECT: '1' })
    expect(await once.ask('/', { 'x-forwarded-for': '1.2.3.7' })).toMatchObject({
      realIp: '100::1',
    })
    expect(once.output()).not.toContain('CMS_DIRECT')
  })

  it(
    'names nobody from this machine or a proxy to a release from before 1.26.0, and says so',
    { timeout: 150_000 },
    async () => {
      // As after a roll back, or a restart on the release on record. This test's connection
      // is from this machine, where a proxy of the operator's would connect from too.
      const older = await serving(
        { CMS_TRUST_PROXY: '1', CMS_ADDRESS_HEADER: 'x-real-ip' },
        'older',
      )
      expect(older.output()).toContain(
        'cms: This release is from before 1.26.0 and has none of its rules for visitors’ addresses.',
      )
      expect((await older.ask('/')).realIp).toBe('100::1')
      expect((await older.ask('/', { 'x-real-ip': '1.2.3.7' })).realIp).toBe('100::1')
      expect((await older.ask('/', { 'x-real-ip': '127.0.0.1' })).forwardedFor).toBe('100::1')
    },
  )
})

/** An environment in which npm reaches nothing and says nothing of itself. */
function quietNpm(home: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    HOME: home,
    npm_config_cache: join(home, 'npm-cache'),
    npm_config_registry: 'http://127.0.0.1:9/',
    npm_config_offline: 'true',
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
  }
}

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise((resolve) => probe.close(resolve))
  return port
}

/** Tells a `cms serve` to stop, as a process manager does, and waits until it has. */
async function stopped(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  child.kill('SIGTERM')
  const late = setTimeout(() => child.kill('SIGKILL'), 20_000)
  await gone
  clearTimeout(late)
}
