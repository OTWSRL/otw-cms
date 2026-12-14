import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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

  it('keeps other sites from framing the account and the admin, whatever the site’s own headers', async () => {
    await write({ plugins: [] })
    const mine = { source: '/:path*', headers: [{ key: 'X-Frame-Options', value: 'DENY' }] }
    const config = withCms(
      { headers: async () => [mine] },
      { config: join(dir, 'cms.config.json') },
    )
    const rules = await config.headers!()
    const of = (rule: (typeof rules)[number]) =>
      Object.fromEntries(rule.headers.map((each) => [each.key, each.value]))

    // Every page: by the site itself and by no other origin. A page of a sibling address would
    // carry a signed-in visitor's cookies into a frame, where a click can be led. It says who
    // may frame the page and nothing more: a Content-Security-Policy here would replace the one
    // an upload, a plugin's route or the site's own configuration sets.
    expect(of(rules[0]!)).toEqual({ 'X-Frame-Options': 'SAMEORIGIN' })
    // Routes that answer for themselves are left to: the API and the uploads.
    const every = new RegExp(`^${rules[0]!.source.replace('/(', '/(?:')}$`)
    for (const path of ['/', '/blog/first', '/apiary', '/uploads', '/account']) {
      expect(every.test(path), path).toBe(true)
    }
    for (const path of ['/api/p/core/media', '/uploads/2026/12/a.png']) {
      expect(every.test(path), path).toBe(false)
    }

    // The site's own come after it, and win for the pages they name.
    expect(rules[1]).toEqual(mine)

    // The account and the admin come last: nothing a site sets for every page loosens them.
    const last = rules.slice(2)
    expect(last.map(of)).toEqual([
      { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' },
      { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' },
      { 'Content-Security-Policy': "frame-ancestors 'self'", 'X-Frame-Options': 'SAMEORIGIN' },
      { 'Content-Security-Policy': "frame-ancestors 'self'", 'X-Frame-Options': 'SAMEORIGIN' },
    ])
    expect(last.slice(2).map((rule) => rule.source)).toEqual(['/admin', '/admin/:path*'])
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

  it('lets a site that is meant to be shown inside other sites say so, for its pages only', async () => {
    await write({ plugins: [] })
    const rules = await withCms(
      {},
      { config: join(dir, 'cms.config.json'), env: { CMS_FRAMES: 'any' } },
    ).headers!()
    // The rule for every page is gone. The account, by every spelling, and the admin are never
    // anyone else's to frame.
    expect(rules).toEqual(FRAME_RULES.slice(1))
    expect(rules.map((rule) => rule.headers[0]!.value)).toEqual([
      "frame-ancestors 'none'",
      "frame-ancestors 'none'",
      "frame-ancestors 'self'",
      "frame-ancestors 'self'",
    ])
  })

  it('says how the site was built, so a start can tell when the setting changed since', async () => {
    await write({ plugins: [] })
    const built = (env: Record<string, string>) =>
      withCms({ env: { MINE: '1' } }, { config: join(dir, 'cms.config.json'), env }).env
    expect(built({})).toEqual({ MINE: '1', CMS_FRAMES_AT_BUILD: 'own' })
    expect(built({ CMS_FRAMES: 'any' })).toEqual({ MINE: '1', CMS_FRAMES_AT_BUILD: 'any' })
    // Only the one word frees a site's pages.
    expect(built({ CMS_FRAMES: 'ANY ' })).toEqual({ MINE: '1', CMS_FRAMES_AT_BUILD: 'own' })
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
