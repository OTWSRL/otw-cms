import { describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import {
  activePluginsFromEnv,
  forgetProxySettingsSaid,
  migrationModeFromEnv,
  proxySettings,
  sayProxySettings,
  uploadsFromEnv,
} from '../src/runtime/settings'

describe('activePluginsFromEnv', () => {
  it('leaves activation to the database when unset or blank', () => {
    expect(activePluginsFromEnv({})).toBeUndefined()
    expect(activePluginsFromEnv({ CMS_ACTIVE_PLUGINS: '  ' })).toBeUndefined()
  })

  it('parses a comma-separated list', () => {
    expect(activePluginsFromEnv({ CMS_ACTIVE_PLUGINS: 'commerce, commerce-stripe,,' })).toEqual([
      'commerce',
      'commerce-stripe',
    ])
  })
})

describe('migrationModeFromEnv', () => {
  it('migrates at startup unless told the deploy does it', () => {
    expect(migrationModeFromEnv({})).toBe('startup')
    expect(migrationModeFromEnv({ CMS_MIGRATIONS: ' ' })).toBe('startup')
    expect(migrationModeFromEnv({ CMS_MIGRATIONS: 'deploy' })).toBe('deploy')
  })

  it('refuses a value it doesn’t know, rather than guessing', () => {
    expect(() => migrationModeFromEnv({ CMS_MIGRATIONS: 'never' })).toThrow(
      'CMS_MIGRATIONS must be "startup" or "deploy", not "never"',
    )
  })
})

describe('uploadsFromEnv', () => {
  it('keeps uploads in .data/uploads, up to 64 MB each, unless told otherwise', () => {
    expect(uploadsFromEnv({})).toEqual({
      dir: resolve('.data/uploads'),
      maxBytes: 64 * 1024 * 1024,
    })
    expect(uploadsFromEnv({ CMS_UPLOADS_DIR: '/srv/uploads', CMS_MAX_UPLOAD_MB: '0.5' })).toEqual({
      dir: '/srv/uploads',
      maxBytes: 512 * 1024,
    })
  })

  it('refuses a limit that isn’t a size', () => {
    for (const value of ['0', '-1', '64MB', '20000']) {
      expect(() => uploadsFromEnv({ CMS_MAX_UPLOAD_MB: value })).toThrow('CMS_MAX_UPLOAD_MB')
    }
  })
})

describe('proxySettings', () => {
  it('trusts no proxy and reads no header unless told', () => {
    expect(proxySettings({})).toEqual({
      trustProxy: false,
      addressFromProxy: false,
      addressFromPlatform: false,
      addressHeader: undefined,
      direct: false,
      nearFromProxy: false,
      notices: [],
    })
  })

  it('reads the header the operator named, behind the proxy they said they run', () => {
    for (const yes of ['1', 'true', ' 1 ']) {
      expect(proxySettings({ CMS_TRUST_PROXY: yes, CMS_ADDRESS_HEADER: 'x-real-ip' })).toEqual({
        trustProxy: true,
        addressFromProxy: true,
        addressFromPlatform: false,
        addressHeader: 'x-real-ip',
        direct: false,
        nearFromProxy: false,
        notices: [],
      })
    }
  })

  it('on Vercel reads Vercel’s own header, without either setting', () => {
    expect(proxySettings({ VERCEL: '1' })).toEqual({
      trustProxy: false,
      addressFromProxy: true,
      // Vercel's own word: believed where nothing notes how a request arrived, and not from a
      // request that arrives straight from the internet, which on Vercel none does.
      addressFromPlatform: true,
      addressHeader: 'x-forwarded-for',
      direct: false,
      nearFromProxy: false,
      notices: [],
    })
    // The operator's own name wins there too, and is then their word, not the platform's.
    expect(proxySettings({ VERCEL: '1', CMS_ADDRESS_HEADER: 'x-real-ip' })).toMatchObject({
      addressHeader: 'x-real-ip',
      addressFromPlatform: false,
    })
    expect(
      proxySettings({ VERCEL: '1', CMS_TRUST_PROXY: '1', CMS_ADDRESS_HEADER: 'x-forwarded-for' })
        .addressFromPlatform,
    ).toBe(false)
    // Only Vercel's own value is Vercel.
    expect(proxySettings({ VERCEL: 'true' }).addressFromProxy).toBe(false)
    expect(proxySettings({ VERCEL: '1', VERCEL_ENV: 'production' }).addressFromProxy).toBe(true)
    expect(proxySettings({ VERCEL: '1', VERCEL_ENV: 'preview' }).addressHeader).toBe(
      'x-forwarded-for',
    )
    // An environment file pulled from Vercel onto another machine says VERCEL=1 as well: there
    // X-Forwarded-For is the visitor's to write, so it isn't read, and the site says why.
    expect(proxySettings({ VERCEL: '1', VERCEL_ENV: 'development' })).toEqual({
      trustProxy: false,
      addressFromProxy: false,
      addressFromPlatform: false,
      addressHeader: undefined,
      direct: false,
      nearFromProxy: false,
      notices: [expect.stringContaining('an environment brought from Vercel, not Vercel')],
    })
  })

  it('says that every visitor is the proxy where a proxy is trusted and no header named', () => {
    const { addressFromProxy, addressHeader, notices } = proxySettings({ CMS_TRUST_PROXY: '1' })
    expect({ addressFromProxy, addressHeader }).toEqual({
      addressFromProxy: true,
      addressHeader: undefined,
    })
    expect(notices).toEqual([expect.stringContaining('CMS_ADDRESS_HEADER names no header')])
  })

  it('says when a setting is there and is not read', () => {
    // A header named alone: the site trusts no proxy, so the header is the visitor's to write.
    expect(proxySettings({ CMS_ADDRESS_HEADER: 'x-real-ip' }).notices).toEqual([
      expect.stringContaining('the site trusts no proxy, so that header is not read'),
    ])
    // A yes the site doesn't read as one, with the header beside it.
    for (const typed of ['TRUE', 'yes', 'on', '2']) {
      const said = proxySettings({ CMS_TRUST_PROXY: typed, CMS_ADDRESS_HEADER: 'x-real-ip' })
      expect(said.trustProxy, typed).toBe(false)
      expect(said.notices, typed).toEqual([
        expect.stringContaining(`CMS_TRUST_PROXY holds “${typed}”, which is not read as yes`),
        expect.stringContaining('so that header is not read'),
      ])
    }
    // A plain no is a no, and says nothing.
    expect(proxySettings({ CMS_TRUST_PROXY: '0' }).notices).toEqual([])
    expect(proxySettings({ CMS_TRUST_PROXY: 'false' }).notices).toEqual([])
    // A name that isn't a header's.
    expect(
      proxySettings({ CMS_TRUST_PROXY: '1', CMS_ADDRESS_HEADER: 'x_real_ip' }).notices,
    ).toEqual([
      expect.stringContaining('isn’t a header’s name, and is ignored'),
      expect.stringContaining('CMS_ADDRESS_HEADER names no header'),
    ])
  })
})

describe('CMS_DIRECT', () => {
  const SAID_BACK = 'CMS_DIRECT=1: the site takes it that nothing stands in front of it'

  it('is the operator’s word that nothing stands in front of the site, said back at every start', () => {
    // A word nothing checks, against what requests may show: whoever starts the site reads it
    // again each time, with what it holds only for.
    for (const yes of ['1', 'true', ' 1 ']) {
      const read = proxySettings({ CMS_DIRECT: yes })
      expect(read).toMatchObject({ direct: true, nearFromProxy: false })
      expect(read.notices, yes).toEqual([expect.stringContaining(SAID_BACK)])
      expect(read.notices[0]).toContain(
        'only with no proxy, load balancer, tunnel or container’s published port passing requests on',
      )
    }
    for (const no of ['', '0', 'false']) {
      expect(proxySettings({ CMS_DIRECT: no }), no).toMatchObject({ direct: false, notices: [] })
    }
  })

  it('says so where it holds a yes the site doesn’t read as one', () => {
    for (const typed of ['yes', 'TRUE', 'on', '2']) {
      const read = proxySettings({ CMS_DIRECT: typed })
      expect(read.direct, typed).toBe(false)
      expect(read.notices, typed).toEqual([
        expect.stringContaining(`CMS_DIRECT holds “${typed}”, which is not read as yes`),
      ])
    }
  })

  it('never stands beside a proxy: the proxy is believed, and the site says to take it out', () => {
    const beside = proxySettings({
      CMS_DIRECT: '1',
      CMS_TRUST_PROXY: '1',
      CMS_ADDRESS_HEADER: 'x-real-ip',
    })
    expect(beside).toMatchObject({ direct: false, nearFromProxy: false })
    expect(beside.notices).toEqual([
      expect.stringContaining('CMS_TRUST_PROXY says a proxy of yours does: the proxy is believed'),
    ])
    const onVercel = proxySettings({ CMS_DIRECT: '1', VERCEL: '1' })
    expect(onVercel).toMatchObject({ direct: false, nearFromProxy: false })
    expect(onVercel.notices).toEqual([
      expect.stringContaining('Vercel does: the proxy is believed'),
    ])
  })

  it('beside the proxy of cms serve is cms serve’s own word, handed to its release', () => {
    // `cms serve` starts each release with CMS_TRUST_PROXY=1 for its own proxy, and with
    // CMS_DIRECT=1 where it was itself told nothing stands in front of it: its header then
    // names a caller on this machine or a private network as that caller.
    const release = {
      CMS_SUPERVISOR_URL: 'http://127.0.0.1:5000',
      CMS_SUPERVISOR_TOKEN: 'token',
      CMS_TRUST_PROXY: '1',
      CMS_ADDRESS_HEADER: 'x-real-ip',
    }
    expect(proxySettings({ ...release, CMS_DIRECT: '1' })).toEqual({
      trustProxy: true,
      addressFromProxy: true,
      addressFromPlatform: false,
      addressHeader: 'x-real-ip',
      direct: false,
      nearFromProxy: true,
      // `cms serve` said it at its own start: the release says nothing more.
      notices: [],
    })
    // Told nothing, cms serve hands on an empty value.
    expect(proxySettings({ ...release, CMS_DIRECT: '' })).toMatchObject({
      nearFromProxy: false,
      notices: [],
    })
    // Without both halves of what cms serve gives a release, it isn't cms serve.
    for (const missing of [
      'CMS_SUPERVISOR_URL',
      'CMS_SUPERVISOR_TOKEN',
      'CMS_TRUST_PROXY',
    ] as const) {
      const env: Record<string, string> = { ...release, CMS_DIRECT: '1' }
      delete env[missing]
      expect(proxySettings(env).nearFromProxy, missing).toBe(false)
    }
  })
})

describe('sayProxySettings', () => {
  it('says each notice once for the process, however many route bundles boot', () => {
    forgetProxySettingsSaid()
    const said: string[] = []
    const say = (line: string) => said.push(line)
    sayProxySettings({ CMS_TRUST_PROXY: '1' }, say)
    sayProxySettings({ CMS_TRUST_PROXY: '1' }, say)
    sayProxySettings({ CMS_TRUST_PROXY: '1' }, say)
    expect(said).toEqual([expect.stringMatching(/^\[cms\] The site is behind a proxy it trusts/)])
    forgetProxySettingsSaid()
  })

  it('says nothing where the settings are in order', () => {
    forgetProxySettingsSaid()
    const said: string[] = []
    sayProxySettings({ CMS_TRUST_PROXY: '1', CMS_ADDRESS_HEADER: 'x-forwarded-for' }, (line) =>
      said.push(line),
    )
    expect(said).toEqual([])
    forgetProxySettingsSaid()
  })
})
