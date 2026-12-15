import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { addressHeaderName, fromConnection, readAddress } from '@otwdesign/core'
import { afterEach, describe, expect, it } from 'vitest'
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
    const env = releaseEnvironment({
      controlUrl: 'http://127.0.0.1:4999',
      token: 'a-token',
      dataDir: '/site/.data/pglite',
      uploadsDir: '/site/.data/uploads',
    })
    expect(env).toEqual({
      CMS_SUPERVISOR_URL: 'http://127.0.0.1:4999',
      CMS_SUPERVISOR_TOKEN: 'a-token',
      // Without these two a release counts every visitor of the site as one.
      CMS_TRUST_PROXY: '1',
      CMS_ADDRESS_HEADER: 'x-real-ip',
      // And never "nothing is in front", whatever the site's own .env says: cms serve is.
      CMS_DIRECT: '',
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
        new Headers({ 'x-real-ip': '203.0.113.7' }),
        env.CMS_TRUST_PROXY === '1',
        addressHeaderName(env.CMS_ADDRESS_HEADER),
      ),
    )
    expect(read).toMatchObject({ address: '203.0.113.7', visitor: true })
  })
})

describe('the public proxy', () => {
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
      headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.7' },
    }).then((response) => response.json())
    // Read from the named header of a proxy on this machine: the last address in it.
    expect(answer.realIp).toBe('203.0.113.7')
    expect(said).toEqual([])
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
    await fetch(`http://127.0.0.1:${port}/`, { headers: { 'x-real-ip': '203.0.113.7' } })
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
