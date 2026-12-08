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

  it('keeps other sites from framing the account and the admin, beside the site’s own headers', async () => {
    await write({ plugins: [] })
    const mine = { source: '/blog/:path*', headers: [{ key: 'X-Mine', value: '1' }] }
    const config = withCms(
      { headers: async () => [mine] },
      { config: join(dir, 'cms.config.json') },
    )
    const rules = await config.headers!()
    expect(rules[0]).toEqual(mine)
    const of = (source: string) =>
      Object.fromEntries(
        rules.find((rule) => rule.source === source)!.headers.map((each) => [each.key, each.value]),
      )
    for (const source of ['/account', '/account/:path*']) {
      expect(of(source)).toEqual({
        'Content-Security-Policy': "frame-ancestors 'none'",
        'X-Frame-Options': 'DENY',
      })
    }
    for (const source of ['/admin', '/admin/:path*']) {
      expect(of(source)).toEqual({
        'Content-Security-Policy': "frame-ancestors 'self'",
        'X-Frame-Options': 'SAMEORIGIN',
      })
    }
    // Every other page: by the site itself and by no other origin. A page of a sibling
    // address would carry a signed-in visitor's cookies into a frame, where a click can be
    // led: a checkout, a form, a button that changes something.
    expect(of('/:path*')).toEqual({
      'Content-Security-Policy': "frame-ancestors 'self'",
      'X-Frame-Options': 'SAMEORIGIN',
    })
    // The rule for everything comes before the stricter ones, which then win for their pages.
    const order = rules.map((rule) => rule.source)
    expect(order.indexOf('/:path*')).toBeLessThan(order.indexOf('/account'))
    expect(order.indexOf('/:path*')).toBeLessThan(order.indexOf('/admin'))
    // A site with no headers of its own gets the same.
    expect(await withCms({}, { config: join(dir, 'cms.config.json') }).headers!()).toEqual(
      FRAME_RULES,
    )
  })

  it('lets a site that is meant to be shown inside other sites say so, for its pages only', async () => {
    await write({ plugins: [] })
    const rules = await withCms(
      {},
      { config: join(dir, 'cms.config.json'), env: { CMS_FRAMES: 'any' } },
    ).headers!()
    const sources = rules.map((rule) => rule.source)
    expect(sources).not.toContain('/:path*')
    // The account and the admin are never anyone else's to frame.
    expect(sources).toEqual(['/account', '/account/:path*', '/admin', '/admin/:path*'])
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
