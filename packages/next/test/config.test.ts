import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CORE_PACKAGES, FRAME_RULES, withCms } from '../config.js'

describe('withCms', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cms-config-'))
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  const write = (config: unknown) => writeFile(join(dir, 'cms.config.json'), JSON.stringify(config))

  it('compiles the CMS and installed plugins, and keeps the site’s own settings', async () => {
    await write({ plugins: ['@acme/cms-lms'] })
    const config = withCms(
      {
        transpilePackages: ['@acme/ui', '@otwdesign/core'],
        serverExternalPackages: ['sharp'],
        experimental: { typedRoutes: true },
        poweredByHeader: false,
      },
      { config: join(dir, 'cms.config.json') },
    )
    expect(config.transpilePackages).toEqual([
      '@acme/ui',
      '@otwdesign/core',
      ...CORE_PACKAGES.filter((name) => name !== '@otwdesign/core'),
      '@acme/cms-lms',
    ])
    expect(config.serverExternalPackages).toEqual(['sharp', '@electric-sql/pglite'])
    expect(config.experimental).toEqual({ typedRoutes: true, authInterrupts: true })
    expect(config.poweredByHeader).toBe(false)
  })

  it('lets only the site itself frame any answer, after whatever headers the site sets', async () => {
    await write({ plugins: [] })
    const mine = [
      { source: '/blog/:path*', headers: [{ key: 'X-Mine', value: '1' }] },
      // An owner's own frame header for every page, in a letter case of their own: an obsolete
      // value no browser follows, which alone would leave every page open.
      {
        source: '/:path*',
        headers: [{ key: 'X-FRAME-Options', value: 'ALLOW-FROM https://a.example' }],
      },
      {
        source: '/:path*',
        headers: [{ key: 'Content-Security-Policy', value: "default-src 'self'" }],
      },
    ]
    const config = withCms({ headers: async () => mine }, { config: join(dir, 'cms.config.json') })
    const rules = await config.headers!()
    const of = (rule: (typeof rules)[number]) =>
      Object.fromEntries(rule.headers.map((each) => [each.key, each.value]))

    // The site's own come first, their names in lower case: Next.js takes two spellings of one
    // name for two headers, and the order of the rules then decides nothing.
    expect(rules.slice(0, 3).map(of)).toEqual([
      { 'x-mine': '1' },
      { 'x-frame-options': 'ALLOW-FROM https://a.example' },
      { 'content-security-policy': "default-src 'self'" },
    ])
    expect(rules.slice(0, 3).map((rule) => rule.source)).toEqual(mine.map((rule) => rule.source))

    // Then every answer, with no address left out: by the site itself and by no other origin.
    // It says who may frame it and nothing more: a Content-Security-Policy here would replace
    // the one an upload, a plugin's route or the site's own configuration sets.
    expect(rules[3]).toEqual({
      source: '/:path*',
      headers: [{ key: 'x-frame-options', value: 'SAMEORIGIN' }],
    })

    // The account and the admin come last.
    expect(rules.slice(4).map(of)).toEqual([
      { 'content-security-policy': "frame-ancestors 'none'", 'x-frame-options': 'DENY' },
      { 'content-security-policy': "frame-ancestors 'none'", 'x-frame-options': 'DENY' },
      { 'content-security-policy': "frame-ancestors 'self'", 'x-frame-options': 'SAMEORIGIN' },
      { 'content-security-policy': "frame-ancestors 'self'", 'x-frame-options': 'SAMEORIGIN' },
    ])
    expect(rules.slice(6).map((rule) => rule.source)).toEqual(['/admin', '/admin/:path*'])
    // Every name the CMS sets is lower case too, so one name is one header.
    for (const rule of rules) {
      for (const { key } of rule.headers) expect(key).toBe(key.toLowerCase())
    }
    // A site with no headers of its own gets the same.
    expect(await withCms({}, { config: join(dir, 'cms.config.json') }).headers!()).toEqual(
      FRAME_RULES,
    )
  })

  it('knows the account by every spelling the site’s route reads as the account', async () => {
    await write({ plugins: [] })
    const rules = await withCms({}, { config: join(dir, 'cms.config.json') }).headers!()
    const [one, under] = rules.filter((rule) => rule.source.includes('cmsAccount'))
    // The route is handed its address decoded, so a letter written as its code is the same
    // page. The rule is matched against the address as written: it names both.
    const spelled = /^\/:cmsAccount\((.+)\)$/.exec(one!.source)![1]!
    const account = new RegExp(`^(?:${spelled})$`)
    for (const spelling of [
      'account',
      '%61ccount',
      'acc%6Funt',
      'acc%6funt',
      'accou%6Et',
      'accou%6et',
      '%61%63%63%6F%75%6E%74',
    ]) {
      expect(account.test(spelling), spelling).toBe(true)
      expect(decodeURIComponent(spelling)).toBe('account')
    }
    for (const other of ['accounts', 'xaccount', 'acc', '%2561ccount', 'account%2F', '']) {
      expect(account.test(other), other).toBe(false)
    }
    expect(under!.source).toBe(`${one!.source}/:path*`)
  })

  it('no longer takes CMS_FRAMES for leave to frame the site, and says so once', async () => {
    await write({ plugins: [] })
    const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // Unset: nothing to say.
      withCms({}, { config: join(dir, 'cms.config.json'), env: {} })
      expect(said).not.toHaveBeenCalled()
      for (const value of ['any', 'ANY', '1']) {
        const rules = await withCms(
          {},
          { config: join(dir, 'cms.config.json'), env: { CMS_FRAMES: value } },
        ).headers!()
        // With one page free to be framed, its links lead to every other page in that frame:
        // the rule for every answer stays, whatever the variable says.
        expect(rules, value).toEqual(FRAME_RULES)
      }
      expect(said).toHaveBeenCalledTimes(1)
      expect(String(said.mock.calls[0]![0])).toContain('CMS_FRAMES is no longer read')
    } finally {
      said.mockRestore()
    }
  })

  it('explains a broken plugin list', async () => {
    await write({ plugins: '@acme/cms-lms' })
    expect(() => withCms({}, { config: join(dir, 'cms.config.json') })).toThrow(
      '"plugins" must be a list of package names',
    )
  })

  it('builds a standalone server when CMS_STANDALONE is set, as the Dockerfile does', async () => {
    await write({ plugins: [] })
    const config = join(dir, 'cms.config.json')
    expect(withCms({}, { config, env: {} })).not.toHaveProperty('output')
    expect(withCms({}, { config, env: { CMS_STANDALONE: '1' } }).output).toBe('standalone')
    expect(withCms({}, { config, env: { CMS_STANDALONE: 'true' } }).output).toBe('standalone')
    expect(withCms({}, { config, env: { CMS_STANDALONE: '0' } })).not.toHaveProperty('output')
    // A site that chose its own output keeps it.
    expect(withCms({ output: 'export' }, { config, env: { CMS_STANDALONE: '1' } }).output).toBe(
      'export',
    )
  })
})
