import { trustSaidBack } from '@otwdesign/core'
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
      addressHeader: undefined,
      underServe: false,
      notices: [],
      told: [],
    })
  })

  it('reads the header the operator named, behind the proxy they said they run', () => {
    for (const yes of ['1', 'true', ' 1 ']) {
      expect(proxySettings({ CMS_TRUST_PROXY: yes, CMS_ADDRESS_HEADER: 'x-real-ip' })).toEqual({
        trustProxy: true,
        addressHeader: 'x-real-ip',
        underServe: false,
        notices: [],
        // Said back at start, as what it is: no problem, and not at the level of one.
        told: [
          'CMS_TRUST_PROXY: the site takes x-real-ip from connections from this machine only; a connection from anywhere else is its own caller for its address, whatever it writes, and one whose address isn’t known is nobody.',
        ],
      })
    }
  })

  it('knows no platform by a variable of its own: Vercel is set up like any proxy', () => {
    // Until 1.26.0 `VERCEL=1` switched X-Forwarded-For on. The variable travels in
    // environment files to servers that are not Vercel, where that header is a visitor's.
    for (const env of [
      { VERCEL: '1' },
      { VERCEL: '1', VERCEL_ENV: 'production' },
      { VERCEL: '1', VERCEL_ENV: 'preview' },
      { VERCEL: '1', VERCEL_ENV: 'development' },
      { VERCEL: '1', CMS_ADDRESS_HEADER: 'x-forwarded-for' },
    ]) {
      const read = proxySettings(env)
      expect(read.trustProxy, JSON.stringify(env)).toBe(false)
      expect(read.addressHeader).toBe(env.CMS_ADDRESS_HEADER)
    }
    // A site that updated there is told what changed, where its start is logged.
    const { notices } = proxySettings({ VERCEL: '1' })
    expect(notices).toEqual([
      expect.stringMatching(
        /^VERCEL=1, and the site was told of no proxy\. Since 1\.26\.0 Vercel is set up like any proxy.*set CMS_TRUST_PROXY=1 and CMS_ADDRESS_HEADER=x-real-ip in the project’s environment variables: Vercel writes X-Real-IP itself.*every visitor is counted as one.*On a server of your own, take VERCEL out/,
      ),
    ])
    // Set up, it is a proxy like any other, with nothing more to say.
    expect(
      proxySettings({ VERCEL: '1', CMS_TRUST_PROXY: '1', CMS_ADDRESS_HEADER: 'x-real-ip' }),
    ).toEqual({
      trustProxy: true,
      addressHeader: 'x-real-ip',
      underServe: false,
      notices: [],
      told: [
        'CMS_TRUST_PROXY: the site takes x-real-ip from connections from this machine only; a connection from anywhere else is its own caller for its address, whatever it writes, and one whose address isn’t known is nobody.',
      ],
    })
    // And nothing is said of a site that is not there.
    expect(proxySettings({ VERCEL: '0' }).notices).toEqual([])
    expect(proxySettings({ VERCEL: '' }).notices).toEqual([])
  })

  it('knows the proxy of cms serve by what cms serve starts a release with', () => {
    const serve = {
      CMS_SUPERVISOR_URL: 'http://127.0.0.1:4999',
      CMS_SUPERVISOR_TOKEN: 'token',
      CMS_TRUST_PROXY: '1',
      CMS_ADDRESS_HEADER: 'x-real-ip',
    }
    expect(proxySettings(serve)).toEqual({
      trustProxy: true,
      addressHeader: 'x-real-ip',
      underServe: true,
      notices: [],
      // cms serve says its own: the release says nothing back.
      told: [],
    })
    expect(proxySettings({ ...serve, CMS_SUPERVISOR_TOKEN: '' }).underServe).toBe(false)
    expect(proxySettings({ ...serve, CMS_SUPERVISOR_URL: undefined }).underServe).toBe(false)
  })

  it('reads nothing from a setting of an earlier draft of this version', () => {
    for (const env of [{ CMS_DIRECT: '1' }, { CMS_DIRECT: '1', CMS_TRUST_PROXY: '1' }]) {
      const read = proxySettings(env)
      expect(read).toEqual(proxySettings({ ...env, CMS_DIRECT: undefined }))
      expect(read.notices.join('\n')).not.toContain('CMS_DIRECT')
    }
  })

  it('reads the addresses and ranges a proxy connects from, where it is told them instead of yes', () => {
    expect(
      proxySettings({
        CMS_TRUST_PROXY: '173.245.48.0/20, 2400:cb00::/32',
        CMS_ADDRESS_HEADER: 'cf-connecting-ip',
      }),
    ).toEqual({
      trustProxy: true,
      trustedProxies: ['173.245.48.0/20', '2400:cb00::/32'],
      addressHeader: 'cf-connecting-ip',
      underServe: false,
      notices: [],
      told: [
        'CMS_TRUST_PROXY: the site takes cf-connecting-ip from connections from this machine and from 2 ranges (173.245.48.0/20, 2400:cb00::/32); a connection from anywhere else is its own caller for its address, whatever it writes, and one whose address isn’t known is nobody.',
      ],
    })
    // What isn't one is said and left out; with nothing left, no proxy is trusted.
    const mixed = proxySettings({
      CMS_TRUST_PROXY: '10.0.0.5 cdn.example',
      CMS_ADDRESS_HEADER: 'x-real-ip',
    })
    expect(mixed.trustedProxies).toEqual(['10.0.0.5'])
    expect(mixed.notices).toEqual([
      expect.stringContaining(
        'CMS_TRUST_PROXY lists what isn’t an address or a range, and is not read for it: cdn.example',
      ),
    ])
    const none = proxySettings({ CMS_TRUST_PROXY: 'cdn.example', CMS_ADDRESS_HEADER: 'x-real-ip' })
    expect(none.trustProxy).toBe(false)
    expect(none.notices[0]).toContain('which is not read as yes or as addresses')
  })

  it('says that every visitor is the proxy where a proxy is trusted and no header named', () => {
    const { trustProxy, addressHeader, notices } = proxySettings({ CMS_TRUST_PROXY: '1' })
    expect({ trustProxy, addressHeader }).toEqual({ trustProxy: true, addressHeader: undefined })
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

describe('what the start lines name of CMS_TRUST_PROXY', () => {
  it('names whole entries and counts the rest, and says an interface wherever one is written', () => {
    // Cut at 120 characters mid-entry, 4 of 13 refused entries were never named, and a lone
    // entry with an interface got the plain "not read" (round ten's o2, finding 7).
    const wide = Array.from({ length: 13 }, (_, n) => `${n + 1}.0.0.0/1`).join(' ')
    const read = proxySettings({ CMS_TRUST_PROXY: wide, CMS_ADDRESS_HEADER: 'x-real-ip' })
    expect(read.notices[0]).toContain(
      'not read: 1.0.0.0/1, 2.0.0.0/1, 3.0.0.0/1, 4.0.0.0/1, 5.0.0.0/1, 6.0.0.0/1, and 7 more.',
    )
    for (const typed of ['fe80::1%eth0', 'fe80::1%eth0 10.0.0.5']) {
      const lines = proxySettings({ CMS_TRUST_PROXY: typed, CMS_ADDRESS_HEADER: 'x-real-ip' })
      expect(lines.notices.join('\n'), typed).toContain(
        'An address with an interface (%eth0) is never one a connection is noted from: write it without.',
      )
    }
    // Its own caller for its address: what else such a caller writes, such as the scheme, is
    // not said to be ignored.
    expect(trustSaidBack('the site', 'x-real-ip')).toContain(
      'a connection from anywhere else is its own caller for its address, whatever it writes',
    )
  })
})

describe('the trust said back at start', () => {
  it('is said only where a header is named, never as taking a header nobody named', () => {
    // Removable with no test failing (round ten's o2, finding 6).
    expect(proxySettings({ CMS_TRUST_PROXY: '1' }).told).toEqual([])
    expect(proxySettings({ CMS_TRUST_PROXY: '1', CMS_ADDRESS_HEADER: 'host' }).told).toEqual([])
    expect(proxySettings({ CMS_TRUST_PROXY: '1', CMS_ADDRESS_HEADER: 'x-real-ip' }).told).toEqual([
      expect.stringContaining('CMS_TRUST_PROXY: the site takes x-real-ip from connections'),
    ])
  })
})

describe('how wide a proxy’s ranges may be', () => {
  it('reads no range that takes in much of the internet, and says so', () => {
    // `0.0.0.0/0` would make every connection the proxy's, and every visitor whoever they
    // say (round seven's l2, finding 4).
    for (const wide of [
      '0.0.0.0/0',
      '0.0.0.0/0,::/0',
      '0.0.0.0/1 ::/1',
      '::ffff:0.0.0.0/96',
      '2000::/3',
    ]) {
      const read = proxySettings({ CMS_TRUST_PROXY: wide, CMS_ADDRESS_HEADER: 'x-real-ip' })
      expect(read.trustProxy, wide).toBe(false)
      expect(read.notices[0], wide).toContain(
        'lists ranges so wide they take in much of the internet',
      )
    }
    // A CDN's own, and a wide one beside them: the CDN's are read, the wide one said.
    const mixed = proxySettings({
      CMS_TRUST_PROXY: '173.245.48.0/20 0.0.0.0/0',
      CMS_ADDRESS_HEADER: 'x-real-ip',
    })
    expect(mixed.trustedProxies).toEqual(['173.245.48.0/20'])
    expect(mixed.notices[0]).toContain('not read: 0.0.0.0/0')
    expect(
      proxySettings({ CMS_TRUST_PROXY: '1.0.0.0/8 2400::/16', CMS_ADDRESS_HEADER: 'x-real-ip' })
        .trustedProxies,
    ).toEqual(['1.0.0.0/8', '2400::/16'])
  })
})
