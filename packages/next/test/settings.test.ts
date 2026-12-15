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
      addressHeader: undefined,
      direct: false,
      notices: [],
    })
  })

  it('reads the header the operator named, behind the proxy they said they run', () => {
    for (const yes of ['1', 'true', ' 1 ']) {
      expect(proxySettings({ CMS_TRUST_PROXY: yes, CMS_ADDRESS_HEADER: 'x-real-ip' })).toEqual({
        trustProxy: true,
        addressFromProxy: true,
        addressHeader: 'x-real-ip',
        direct: false,
        notices: [],
      })
    }
  })

  it('on Vercel reads Vercel’s own header, without either setting', () => {
    expect(proxySettings({ VERCEL: '1' })).toEqual({
      trustProxy: false,
      addressFromProxy: true,
      addressHeader: 'x-forwarded-for',
      direct: false,
      notices: [],
    })
    // The operator's own name wins there too.
    expect(proxySettings({ VERCEL: '1', CMS_ADDRESS_HEADER: 'x-real-ip' }).addressHeader).toBe(
      'x-real-ip',
    )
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
      addressHeader: undefined,
      direct: false,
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
  it('is the operator’s word that nothing stands in front of the site', () => {
    for (const yes of ['1', 'true', ' 1 ']) {
      expect(proxySettings({ CMS_DIRECT: yes })).toMatchObject({ direct: true, notices: [] })
    }
    for (const no of ['', '0', 'false', 'yes']) {
      expect(proxySettings({ CMS_DIRECT: no }).direct, no).toBe(false)
    }
  })

  it('never stands beside a proxy: the proxy is believed, and the site says to take it out', () => {
    const beside = proxySettings({
      CMS_DIRECT: '1',
      CMS_TRUST_PROXY: '1',
      CMS_ADDRESS_HEADER: 'x-real-ip',
    })
    expect(beside.direct).toBe(false)
    expect(beside.notices).toEqual([
      expect.stringContaining('CMS_TRUST_PROXY says a proxy of yours does: the proxy is believed'),
    ])
    const onVercel = proxySettings({ CMS_DIRECT: '1', VERCEL: '1' })
    expect(onVercel.direct).toBe(false)
    expect(onVercel.notices).toEqual([
      expect.stringContaining('Vercel does: the proxy is believed'),
    ])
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
