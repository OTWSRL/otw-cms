import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  nextSpec,
  repairsSaid,
  npmView,
  packageName,
  planInstall,
  planRemove,
  planUpdate,
  readSitePackages,
  rememberSiteFiles,
  resolveTargets,
  updateCommitMessage,
  writeChanges,
  type Packument,
  type SitePackages,
} from '../src/update.ts'

type Peers = Record<string, string>

/** Versions with their peer dependencies; a string is shorthand for a range on @otwdesign/sdk. */
function packument(name: string, versions: Record<string, string | Peers | null>): Packument {
  return {
    name,
    versions: Object.fromEntries(
      Object.entries(versions).map(([version, peers]) => [
        version,
        {
          version,
          ...(peers
            ? { peerDependencies: typeof peers === 'string' ? { '@otwdesign/sdk': peers } : peers }
            : {}),
        },
      ]),
    ),
  }
}

const core = (...versions: string[]) =>
  Object.fromEntries(
    ['@otwdesign/next', '@otwdesign/cli'].map((name) => [
      name,
      packument(name, Object.fromEntries(versions.map((v) => [v, null]))),
    ]),
  )

const COMMERCE = '@otwdesign/plugin-commerce'
const STRIPE = '@otwdesign/plugin-commerce-stripe'

/** Core 0.1.0 with Commerce and Stripe, which needs Commerce. */
const site = (extra: Partial<SitePackages> = {}): SitePackages => ({
  specs: {
    '@otwdesign/next': '^0.1.0',
    '@otwdesign/cli': '^0.1.0',
    [COMMERCE]: '^0.1.0',
    [STRIPE]: '^0.1.0',
  },
  installed: {
    '@otwdesign/next': '0.1.0',
    '@otwdesign/cli': '0.1.0',
    [COMMERCE]: '0.1.0',
    [STRIPE]: '0.1.0',
  },
  peers: {
    [COMMERCE]: { '@otwdesign/sdk': '^0.1.0' },
    [STRIPE]: { '@otwdesign/sdk': '^0.1.0', [COMMERCE]: '^0.1.0' },
  },
  plugins: [COMMERCE, STRIPE],
  ...extra,
})

const stripe = (versions: Record<string, Peers>) => packument(STRIPE, versions)
const withCommerce = (range: string): Peers => ({ '@otwdesign/sdk': '^0.1.0', [COMMERCE]: range })

describe('planUpdate', () => {
  it('moves core within its caret range and each plugin to its newest that supports it', () => {
    const plan = planUpdate(site(), {
      ...core('0.1.0', '0.1.4', '0.2.0', '0.3.0-beta.1'),
      [COMMERCE]: packument(COMMERCE, { '0.1.0': '^0.1.0', '0.1.2': '^0.1.0', '0.2.0': '^0.2.0' }),
      [STRIPE]: stripe({ '0.1.0': withCommerce('^0.1.0'), '0.1.1': withCommerce('^0.1.0') }),
    })
    expect(plan.core).toEqual({ from: '0.1.0', to: '0.1.4' })
    expect(plan.plugins).toEqual([
      {
        name: COMMERCE,
        from: '0.1.0',
        to: '0.1.2',
        latest: '0.2.0',
        compatible: 'yes',
        note: '0.2.0 needs a different core than 0.1.4',
      },
      { name: STRIPE, from: '0.1.0', to: '0.1.1', latest: '0.1.1', compatible: 'yes' },
    ])
    expect(plan.changes.map(({ name, to }) => `${name}@${to}`)).toEqual([
      '@otwdesign/next@0.1.4',
      '@otwdesign/cli@0.1.4',
      `${COMMERCE}@0.1.2`,
      `${STRIPE}@0.1.1`,
    ])
    expect(plan.blockers).toEqual([])
  })

  it('holds a plugin back when another plugin needs its older version', () => {
    const plan = planUpdate(site(), {
      ...core('0.1.0'),
      // Commerce 1.0 supports this core, but no Stripe works with it yet.
      [COMMERCE]: packument(COMMERCE, { '0.1.0': '^0.1.0', '0.1.5': '^0.1.0', '1.0.0': '^0.1.0' }),
      [STRIPE]: stripe({ '0.1.0': withCommerce('^0.1.0'), '0.1.2': withCommerce('^0.1.0') }),
    })
    expect(plan.plugins[0]).toEqual({
      name: COMMERCE,
      from: '0.1.0',
      to: '0.1.5',
      latest: '1.0.0',
      compatible: 'yes',
      note: `${STRIPE} 0.1.2 needs ${COMMERCE} ^0.1.0`,
    })
    expect(plan.plugins[1]).toMatchObject({ to: '0.1.2' })
  })

  it('moves both when a newer version of the plugin that needs it follows along', () => {
    const plan = planUpdate(site(), {
      ...core('0.1.0'),
      [COMMERCE]: packument(COMMERCE, { '0.1.0': '^0.1.0', '1.0.0': '^0.1.0' }),
      [STRIPE]: stripe({ '0.1.0': withCommerce('^0.1.0'), '0.2.0': withCommerce('^1.0.0') }),
    })
    expect(plan.changes.map(({ name, to }) => `${name}@${to}`)).toEqual([
      `${COMMERCE}@1.0.0`,
      `${STRIPE}@0.2.0`,
    ])
  })

  it('holds back the plugin that needs a newer one when that one isn’t being updated', () => {
    const plan = planUpdate(
      site(),
      {
        // Only Stripe is looked up; Commerce stays at 0.1.0.
        [STRIPE]: stripe({
          '0.1.0': withCommerce('^0.1.0'),
          '0.1.3': withCommerce('^0.1.0'),
          '0.2.0': withCommerce('^1.0.0'),
        }),
      },
      { only: [STRIPE] },
    )
    expect(plan.core).toBeNull()
    expect(plan.plugins).toEqual([
      {
        name: STRIPE,
        from: '0.1.0',
        to: '0.1.3',
        latest: '0.2.0',
        compatible: 'yes',
        note: `0.2.0 needs ${COMMERCE} ^1.0.0, and ${COMMERCE} stays at 0.1.0`,
      },
    ])
  })

  it('stays within patch releases for automatic updates', () => {
    const installed = site({
      installed: {
        '@otwdesign/next': '1.2.0',
        '@otwdesign/cli': '1.2.0',
        [COMMERCE]: '1.0.0',
        [STRIPE]: '1.0.0',
      },
      peers: {
        [COMMERCE]: { '@otwdesign/sdk': '^1.0.0' },
        [STRIPE]: { '@otwdesign/sdk': '^1.0.0' },
      },
    })
    const packuments = {
      ...core('1.2.0', '1.2.3', '1.3.0'),
      [COMMERCE]: packument(COMMERCE, { '1.0.0': '^1.0.0', '1.0.1': '^1.0.0', '1.1.0': '^1.0.0' }),
      [STRIPE]: stripe({
        '1.0.0': { '@otwdesign/sdk': '^1.0.0' },
        '1.0.4': { '@otwdesign/sdk': '^1.0.0' },
      }),
    }
    const changes = (plan: ReturnType<typeof planUpdate>) =>
      plan.changes.map(({ name, to }) => `${name}@${to}`)
    expect(changes(planUpdate(installed, packuments))).toEqual([
      '@otwdesign/next@1.3.0',
      '@otwdesign/cli@1.3.0',
      `${COMMERCE}@1.1.0`,
      `${STRIPE}@1.0.4`,
    ])
    expect(changes(planUpdate(installed, packuments, { patchOnly: true }))).toEqual([
      '@otwdesign/next@1.2.3',
      '@otwdesign/cli@1.2.3',
      `${COMMERCE}@1.0.1`,
      `${STRIPE}@1.0.4`,
    ])
  })

  it('leaves core alone with --plugins-only', () => {
    const plan = planUpdate(
      site(),
      {
        [COMMERCE]: packument(COMMERCE, { '0.1.0': '^0.1.0', '0.1.1': '^0.1.0' }),
        [STRIPE]: stripe({ '0.1.0': withCommerce('^0.1.0') }),
      },
      { pluginsOnly: true },
    )
    expect(plan.core).toBeNull()
    expect(plan.changes).toEqual([{ name: COMMERCE, from: '0.1.0', to: '0.1.1' }])
  })

  it('carries on without a plugin npm can’t reach, and says so', () => {
    const plan = planUpdate(site(), {
      ...core('0.1.0', '0.1.1'),
      [COMMERCE]: { name: COMMERCE, error: '403 Forbidden - GET https://npm.acme.test/...' },
      [STRIPE]: stripe({ '0.1.0': withCommerce('^0.1.0'), '0.1.1': withCommerce('^0.1.0') }),
    })
    expect(plan.core).toEqual({ from: '0.1.0', to: '0.1.1' })
    expect(plan.plugins[0]).toEqual({
      name: COMMERCE,
      from: '0.1.0',
      to: null,
      latest: null,
      compatible: 'yes',
    })
    expect(plan.warnings).toEqual([
      `Couldn't check ${COMMERCE}: 403 Forbidden - GET https://npm.acme.test/.... It stays at 0.1.0.`,
    ])
    expect(plan.blockers).toEqual([])
  })

  it('crosses to a new core major only when asked, blocking a plugin left behind', () => {
    const packuments = {
      ...core('0.1.0', '0.2.0'),
      [COMMERCE]: packument(COMMERCE, { '0.1.0': '^0.1.0' }),
      [STRIPE]: stripe({ '0.1.0': withCommerce('^0.1.0') }),
    }
    expect(planUpdate(site(), packuments).core).toBeNull()
    const plan = planUpdate(site(), packuments, { major: true })
    expect(plan.core).toEqual({ from: '0.1.0', to: '0.2.0' })
    expect(plan.blockers).toEqual([
      `${COMMERCE} 0.1.0 doesn't support core 0.2.0, and no newer version does yet; it would be switched off.`,
      `${STRIPE} 0.1.0 doesn't support core 0.2.0, and no newer version does yet; it would be switched off.`,
    ])
  })

  it('blocks a core update that would strand a plugin left out of the update', () => {
    const plan = planUpdate(site(), core('0.1.0', '0.2.0'), {
      only: ['@otwdesign/next'],
      major: true,
    })
    expect(plan.plugins).toEqual([])
    expect(plan.blockers).toEqual([
      `${COMMERCE} 0.1.0 doesn't support core 0.2.0; update it too, or it would be switched off.`,
      `${STRIPE} 0.1.0 doesn't support core 0.2.0; update it too, or it would be switched off.`,
    ])
  })

  it('keeps plugins that say nothing about core within their caret range, flagged unknown', () => {
    const plan = planUpdate(
      site({ peers: {} }),
      {
        [COMMERCE]: packument(COMMERCE, { '0.1.0': null, '0.1.3': null, '0.2.0': null }),
        [STRIPE]: stripe({}),
      },
      { pluginsOnly: true },
    )
    expect(plan.plugins[0]).toEqual({
      name: COMMERCE,
      from: '0.1.0',
      to: '0.1.3',
      latest: '0.2.0',
      compatible: 'unknown',
      note: "0.2.0 is a new major version that doesn't say which core it supports",
    })
  })

  it('refuses to split core packages across versions', () => {
    const plan = planUpdate(site(), {
      '@otwdesign/next': packument('@otwdesign/next', { '0.1.0': null, '0.1.1': null }),
      '@otwdesign/cli': packument('@otwdesign/cli', { '0.1.0': null }),
      [COMMERCE]: packument(COMMERCE, { '0.1.0': '^0.1.0' }),
      [STRIPE]: stripe({ '0.1.0': withCommerce('^0.1.0') }),
    })
    expect(plan.blockers).toEqual([
      '@otwdesign/cli 0.1.1 is not published, and core packages update together.',
    ])
  })

  it('leaves workspace and file links to the workspace', () => {
    const plan = planUpdate(
      site({
        specs: {
          '@otwdesign/next': 'workspace:*',
          '@otwdesign/cli': 'workspace:*',
          [COMMERCE]: 'file:../commerce',
          [STRIPE]: 'link:../stripe',
        },
      }),
      {},
    )
    expect(plan).toMatchObject({ core: null, changes: [], plugins: [], blockers: [] })
    expect(plan.linked).toEqual(['@otwdesign/next', '@otwdesign/cli', COMMERCE, STRIPE])
  })

  it('says to install first when a package is missing from node_modules', () => {
    expect(() => planUpdate(site({ installed: {} }), core('0.1.0'))).toThrow(
      '@otwdesign/next is not installed',
    )
  })
})

describe('resolveTargets', () => {
  it('takes package names, first-party short names, and "core"', () => {
    expect(resolveTargets(site(), ['commerce-stripe', COMMERCE, 'core', '@otwdesign/cli'])).toEqual(
      [STRIPE, COMMERCE, '@otwdesign/next', '@otwdesign/cli'],
    )
  })

  it('finds a third-party plugin by its name without the scope, unless that’s ambiguous', () => {
    const plugins = [COMMERCE, '@acme/forum', '@acme/lms', '@other/lms']
    expect(resolveTargets(site({ plugins }), ['forum'])).toEqual(['@acme/forum'])
    expect(() => resolveTargets(site({ plugins }), ['lms'])).toThrow(
      'lms could be @acme/lms or @other/lms; use the full package name.',
    )
  })

  it('names the installed plugins when it doesn’t know one', () => {
    expect(() => resolveTargets(site(), ['forum'])).toThrow(
      `forum is not an installed plugin or a CMS package. Installed plugins: ${COMMERCE}, ${STRIPE}.`,
    )
  })
})

describe('npmView', () => {
  const calls: { args: string[]; cwd: string }[] = []
  const answering =
    (stdout: string) =>
    async (_file: string, args: string[], { cwd }: { cwd: string }) => {
      calls.push({ args, cwd })
      return { stdout }
    }
  beforeEach(() => {
    calls.length = 0
  })

  it('asks npm from the site, so .npmrc registries and tokens apply', async () => {
    const view = npmView(
      '/sites/shop',
      answering(
        JSON.stringify([
          { version: '0.1.0', peerDependencies: { '@otwdesign/sdk': '^0.1.0' } },
          { version: '0.1.1' },
        ]),
      ),
    )
    expect(await view('@acme/lms', '0.1.0')).toEqual({
      name: '@acme/lms',
      versions: {
        '0.1.0': { version: '0.1.0', peerDependencies: { '@otwdesign/sdk': '^0.1.0' } },
        '0.1.1': { version: '0.1.1' },
      },
    })
    expect(calls).toEqual([
      {
        args: ['view', '@acme/lms@>=0.0.0', 'version', 'peerDependencies', '--json'],
        cwd: '/sites/shop',
      },
    ])
  })

  it('reads a single version, none, and later prereleases of a prerelease', async () => {
    expect(await npmView('/s', answering('{"version":"1.0.0"}'))('x', '1.0.0')).toEqual({
      name: 'x',
      versions: { '1.0.0': { version: '1.0.0' } },
    })
    expect(await npmView('/s', answering(''))('x', '1.0.0')).toEqual({ name: 'x', versions: {} })
    // Versions without peer dependencies come back as bare strings.
    expect(await npmView('/s', answering('["1.0.0","1.1.0"]'))('x', '1.0.0')).toEqual({
      name: 'x',
      versions: { '1.0.0': { version: '1.0.0' }, '1.1.0': { version: '1.1.0' } },
    })
    expect(await npmView('/s', answering('"1.1.0"'))('x', '1.0.0')).toEqual({
      name: 'x',
      versions: { '1.1.0': { version: '1.1.0' } },
    })
    await npmView('/s', answering(''))('x', '2.0.0-beta.1')
    expect(calls.at(-1)!.args[1]).toBe('x@>=2.0.0-beta.1')
  })

  it('reports npm’s own reason when the lookup fails', async () => {
    const failing = async () => {
      throw Object.assign(new Error('Command failed: npm view'), {
        stdout: JSON.stringify({ error: { code: 'E404', summary: 'Not Found - GET .../x' } }),
      })
    }
    await expect(npmView('/s', failing)('x', '1.0.0')).rejects.toThrow('Not Found - GET .../x')
    const offline = async () => {
      throw new Error('spawn npm ENOENT')
    }
    await expect(npmView('/s', offline)('x', '1.0.0')).rejects.toThrow('spawn npm ENOENT')
  })
})

describe('updateCommitMessage', () => {
  it('names the CMS by its brand, as the workflow’s pull requests take it for their title', () => {
    expect(updateCommitMessage({ name: 'OTW CMS' }, '0.2.0')).toBe('Update OTW CMS to 0.2.0')
    expect(updateCommitMessage({ name: 'Acme Sites' }, undefined)).toBe('Update Acme Sites plugins')
  })
})

describe('writeChanges', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'cms-update-'))
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  it('rewrites only the versions, keeping each spec’s style and the rest of the file', async () => {
    await writeFile(
      join(root, 'package.json'),
      `${JSON.stringify(
        {
          name: 'site',
          scripts: { build: 'cms generate && next build' },
          dependencies: { '@otwdesign/next': '^0.1.0', '@acme/lms': '1.0.0', next: '^16.4.0' },
          devDependencies: { '@otwdesign/cli': '~0.1.0' },
        },
        null,
        4,
      )}\n`,
    )
    await writeChanges(root, [
      { name: '@otwdesign/next', from: '0.1.0', to: '0.1.4' },
      { name: '@otwdesign/cli', from: '0.1.0', to: '0.1.4' },
      { name: '@acme/lms', from: '1.0.0', to: '1.1.0' },
    ])
    const written = await readFile(join(root, 'package.json'), 'utf8')
    expect(JSON.parse(written)).toEqual({
      name: 'site',
      // The scaffolder's own script, to the letter: it now starts the command's file.
      scripts: { build: 'node cms.mjs generate && next build' },
      // The `cms` command comes over to what the site runs on, its spec's style kept.
      dependencies: {
        '@acme/lms': '1.1.0',
        '@otwdesign/cli': '~0.1.4',
        '@otwdesign/next': '^0.1.4',
        next: '^16.4.0',
      },
    })
    expect(written).toMatch(/^ {4}"name"/m)
  })

  it('moves the cms command out of the development dependencies, whatever the update changes', async () => {
    // A site made before 1.26.0 lists @otwdesign/cli as a development dependency. A server
    // installed without those has no `cms` of its own, and `npx cms` there fetches the package
    // of that name from npm, which is someone else's.
    const manifest = (extra: object) =>
      writeFile(
        join(root, 'package.json'),
        `${JSON.stringify({
          name: 'site',
          scripts: DEPLOY,
          dependencies: { '@otwdesign/next': '^1.25.0', next: '^16.4.6' },
          devDependencies: { '@otwdesign/cli': '^1.25.0', typescript: '~6.0.3' },
          ...extra,
        })}\n`,
      )
    // A script of the owner's own that goes by the name: not one this rewrites.
    const DEPLOY = { deploy: 'cms migrate && next build' }
    const read = async () => JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))

    await manifest({})
    await writeChanges(root, [
      { name: '@otwdesign/next', from: '1.25.0', to: '1.25.1' },
      { name: '@otwdesign/cli', from: '1.25.0', to: '1.25.1' },
    ])
    expect(await read()).toEqual({
      name: 'site',
      scripts: DEPLOY,
      dependencies: { '@otwdesign/cli': '^1.25.1', '@otwdesign/next': '^1.25.1', next: '^16.4.6' },
      devDependencies: { typescript: '~6.0.3' },
    })

    // The update that brought this version in was run by the version before, which moved
    // nothing. So the next thing this version writes moves it: another package's update, a
    // plugin, or nothing at all (`cms update` with nothing newer).
    for (const changes of [[{ name: 'next', from: '16.4.6', to: '16.4.7' }], []]) {
      await manifest({})
      expect(await writeChanges(root, changes)).toEqual({ commandMoved: true, scripts: [] })
      expect((await read()).devDependencies).toEqual({ typescript: '~6.0.3' })
      expect((await read()).dependencies['@otwdesign/cli']).toBe('^1.25.0')
    }
    // A site that is already right is written back as it was, and nothing is claimed.
    await manifest({
      dependencies: { '@otwdesign/cli': '^1.25.0', '@otwdesign/next': '^1.25.0' },
      devDependencies: { typescript: '~6.0.3' },
    })
    const before = await readFile(join(root, 'package.json'), 'utf8')
    expect(await writeChanges(root, [])).toEqual({ commandMoved: false, scripts: [] })
    expect(JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))).toEqual(
      JSON.parse(before),
    )

    // An owner's own order of dependencies is left as it is: the command goes at the end.
    await manifest({ dependencies: { zod: '^4.0.0', '@otwdesign/next': '^1.25.0' } })
    const said = await writeChanges(root, [
      { name: '@otwdesign/cli', from: '1.25.0', to: '1.25.1' },
    ])
    expect(said).toEqual({ commandMoved: true, scripts: [] })
    expect(Object.keys((await read()).dependencies)).toEqual([
      'zod',
      '@otwdesign/next',
      '@otwdesign/cli',
    ])
    // A list in the order npm itself writes (by letter, not by character code: a name that
    // starts with a digit or an underscore comes where npm puts it) is still in order after.
    const asNpmOrders = Object.fromEntries(
      Object.entries({
        '@otwdesign/next': '^1.25.0',
        _local: '1.0.0',
        '3d-view': '1.0.0',
        next: '^16.4.6',
      }).sort(([a], [b]) => a.localeCompare(b, 'en')),
    )
    await manifest({ dependencies: asNpmOrders })
    await writeChanges(root, [])
    const names = Object.keys((await read()).dependencies)
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en')))
    expect(names).toContain('@otwdesign/cli')

    // Listed in both places by hand: the one the site runs on is kept, the other goes.
    await manifest({
      dependencies: { '@otwdesign/cli': '1.25.0', '@otwdesign/next': '^1.25.0' },
    })
    await writeChanges(root, [{ name: '@otwdesign/cli', from: '1.25.0', to: '1.25.1' }])
    expect(await read()).toEqual({
      name: 'site',
      scripts: DEPLOY,
      dependencies: { '@otwdesign/cli': '1.25.1', '@otwdesign/next': '^1.25.0' },
      devDependencies: { typescript: '~6.0.3' },
    })
    // And where the development range was the newer, that one stands.
    await manifest({
      dependencies: { '@otwdesign/cli': '1.20.0', '@otwdesign/next': '^1.25.0' },
    })
    await writeChanges(root, [])
    expect((await read()).dependencies['@otwdesign/cli']).toBe('^1.25.0')
  })

  it('moves the package while anything of the site goes by the name, and leaves an owner’s choice after', async () => {
    const manifest = (scripts: object) =>
      writeFile(
        join(root, 'package.json'),
        `${JSON.stringify({ name: 'site', scripts, devDependencies: { '@otwdesign/cli': '^1.26.0' } })}\n`,
      )
    const read = async () => JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    // Nothing goes by the name: a development dependency is the owner's choice, and stays.
    // The launcher there stops with "not installed" and starts nothing else.
    await manifest({ build: 'node cms.mjs generate && next build' })
    const before = await readFile(join(root, 'package.json'), 'utf8')
    expect(await writeChanges(root, [])).toEqual({ commandMoved: false, scripts: [] })
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(before)
    // A line of another file still does: on a server without development dependencies it
    // would run whatever else has the name.
    await writeFile(join(root, 'Dockerfile'), 'ENTRYPOINT ["npx", "cms", "migrate"]\n')
    expect(await writeChanges(root, [])).toEqual({ commandMoved: true, scripts: [] })
    expect((await read()).dependencies).toEqual({ '@otwdesign/cli': '^1.26.0' })
    expect((await read()).devDependencies).toBeUndefined()
  })

  it('writes the launcher beside rewritten scripts only where no cms.mjs is, never over or through one', async () => {
    const older = () =>
      writeFile(
        join(root, 'package.json'),
        `${JSON.stringify({ name: 'site', scripts: { build: 'cms generate && next build' } })}\n`,
      )
    const build = async () =>
      JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).scripts.build
    // None there: written, so that the script starts something at once.
    await older()
    expect(await writeChanges(root, [])).toEqual({ commandMoved: false, scripts: ['build'] })
    expect(await readFile(join(root, 'cms.mjs'), 'utf8')).toContain('node:url')
    expect(await build()).toBe('node cms.mjs generate && next build')
    // The owner's own file of that name: left as it is, and so is the script, which would
    // otherwise start that file with the word `generate`.
    await older()
    await writeFile(join(root, 'cms.mjs'), 'console.log("mine")\n')
    expect(await writeChanges(root, [])).toEqual({
      commandMoved: false,
      scripts: [],
      ownLauncher: true,
    })
    expect(await readFile(join(root, 'cms.mjs'), 'utf8')).toBe('console.log("mine")\n')
    expect(await build()).toBe('cms generate && next build')
    // A link in its place, to a file that isn't there: nothing is written where it leads.
    const outside = await mkdtemp(join(tmpdir(), 'cms-update-outside-'))
    try {
      await rm(join(root, 'cms.mjs'))
      await symlink(join(outside, 'launcher.mjs'), join(root, 'cms.mjs'))
      expect((await writeChanges(root, [])).ownLauncher).toBe(true)
      expect(await readdir(outside)).toEqual([])
      expect(await build()).toBe('cms generate && next build')
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('reads installed versions from the site’s own install, or its workspace’s, and no other folder above', async () => {
    const installed = async (folder: string, version: string) => {
      const at = join(root, folder, 'node_modules', '@otwdesign', 'next')
      await mkdir(at, { recursive: true })
      await writeFile(
        join(at, 'package.json'),
        JSON.stringify({ name: '@otwdesign/next', version }),
      )
    }
    const site = join(root, 'apps', 'site')
    await mkdir(site, { recursive: true })
    await writeFile(
      join(site, 'package.json'),
      JSON.stringify({ name: 'site', dependencies: { '@otwdesign/next': '^1.25.0' } }),
    )
    await writeFile(join(site, 'cms.config.json'), '{"plugins":[]}')
    // A folder above that is no workspace of the site's: what is installed there is not
    // what the site runs, and is not read as if it were.
    await installed('.', '9.9.9')
    expect((await readSitePackages(site)).installed).toEqual({})
    await writeFile(join(root, 'package.json'), '{"workspaces":["packages/*"]}')
    expect((await readSitePackages(site)).installed).toEqual({})
    // The workspace that lists the site installs for it.
    await writeFile(join(root, 'package.json'), '{"workspaces":["apps/*"]}')
    expect((await readSitePackages(site)).installed).toEqual({ '@otwdesign/next': '9.9.9' })
    // The member's own copy, where it has one, is the one it runs.
    await installed('apps/site', '1.25.0')
    expect((await readSitePackages(site)).installed).toEqual({ '@otwdesign/next': '1.25.0' })
  })

  it('remembers the lockfile with the site’s files, and writes back only what changed', async () => {
    await writeFile(join(root, 'package.json'), '{"name":"site"}\n')
    await writeFile(join(root, 'cms.config.json'), '{"plugins":[]}\n')
    await writeFile(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')
    await writeFile(join(root, 'yarn.lock'), '# yarn\n')
    const putBack = await rememberSiteFiles(root)
    const untouched = (await stat(join(root, 'yarn.lock'))).mtimeMs
    await writeFile(join(root, 'package.json'), '{"name":"site","changed":true}\n')
    await writeFile(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\nhalf: written\n')
    await rm(join(root, 'cms.config.json'))
    await new Promise((wait) => setTimeout(wait, 15))
    // At once: nothing to wait for.
    expect(putBack()).toBeUndefined()
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe('{"name":"site"}\n')
    expect(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')).toBe('lockfileVersion: 9\n')
    expect(readFileSync(join(root, 'cms.config.json'), 'utf8')).toBe('{"plugins":[]}\n')
    // A file that is as it was is not written again, and one that never was isn't made.
    expect((await stat(join(root, 'yarn.lock'))).mtimeMs).toBe(untouched)
    expect(await readdir(root)).not.toContain('package-lock.json')
  })

  it('rewrites the scripts a site was made with, and no script an owner wrote', async () => {
    const CMS = 'node cms.mjs'
    await writeFile(
      join(root, 'package.json'),
      `${JSON.stringify({
        name: 'site',
        scripts: {
          dev: 'cms generate && next dev',
          build: 'cms generate && next build',
          'build:deploy': 'cms generate && cms migrate --no-backup && next build',
          start: 'next start',
          typecheck: 'cms generate && next typegen && tsc --noEmit',
          // The owner's own: not the scaffolder's text, so not this program's to rewrite.
          seed: 'cms generate && tsx scripts/seed.ts',
          'build:fast': 'cms generate  &&  next build',
        },
        dependencies: { '@otwdesign/cli': '^1.25.0', '@otwdesign/next': '^1.25.0' },
      })}\n`,
    )
    const said = await writeChanges(root, [])
    expect(said).toEqual({
      commandMoved: false,
      scripts: ['dev', 'build', 'build:deploy', 'typecheck'],
    })
    expect(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).scripts).toEqual({
      dev: `${CMS} generate && next dev`,
      build: `${CMS} generate && next build`,
      'build:deploy': `${CMS} generate && ${CMS} migrate --no-backup && next build`,
      start: 'next start',
      typecheck: `${CMS} generate && next typegen && tsc --noEmit`,
      seed: 'cms generate && tsx scripts/seed.ts',
      'build:fast': 'cms generate  &&  next build',
    })
    // The file those scripts start is there before any `cms generate` writes it.
    expect(await readFile(join(root, 'cms.mjs'), 'utf8')).toContain('@generated by `cms generate`')
    // Said in words, for whoever ran the update.
    expect(repairsSaid(said)).toEqual([
      expect.stringContaining('rewrote the scripts dev, build, build:deploy, typecheck'),
    ])
    expect(repairsSaid(said)[0]).toContain('node cms.mjs')
    expect(repairsSaid({ commandMoved: true, scripts: [] })).toEqual([
      expect.stringContaining('moved @otwdesign/cli from devDependencies to dependencies'),
    ])
    expect(repairsSaid({ commandMoved: false, scripts: [] })).toEqual([])
    // A second run finds nothing left to do, and writes nothing: the file is not touched to
    // be told it was already right.
    const settled = await readFile(join(root, 'package.json'), 'utf8')
    const { mtimeMs } = await stat(join(root, 'package.json'))
    expect(await writeChanges(root, [])).toEqual({ commandMoved: false, scripts: [] })
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(settled)
    expect((await stat(join(root, 'package.json'))).mtimeMs).toBe(mtimeMs)
  })

  it('leaves a file that needs nothing exactly as its owner wrote it', async () => {
    // `--commit` first makes sure the tree is clean. A rewrite that only reformats (four
    // spaces for two, `1.0` for `1`) would leave it dirty while saying nothing was updated.
    const text =
      '{\n    "name": "site",\n    "ratio": 1.0,\n    "dependencies": {"@otwdesign/cli": "^1.26.0"}\n}'
    await writeFile(join(root, 'package.json'), text)
    expect(await writeChanges(root, [])).toEqual({ commandMoved: false, scripts: [] })
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(text)
    // No launcher is written into a site whose scripts weren't rewritten.
    await expect(stat(join(root, 'cms.mjs'))).rejects.toThrow()
  })

  it('keeps a file’s line ends, byte-order mark and indent, as its owner’s editor wrote them', async () => {
    const body = {
      name: 'site',
      scripts: { deploy: 'cms migrate && next build' },
      dependencies: { '@otwdesign/next': '^1.25.0' },
      devDependencies: { '@otwdesign/cli': '^1.25.0' },
    }
    // Windows line ends, with a blank line after the brace.
    const windows = JSON.stringify(body, null, '\t')
      .replace('{\n', '{\n\n')
      .replaceAll('\n', '\r\n')
    await writeFile(join(root, 'package.json'), `${windows}\r\n`)
    await writeChanges(root, [])
    const written = await readFile(join(root, 'package.json'), 'utf8')
    expect(written.replaceAll('\r\n', '')).not.toContain('\n')
    expect(written.split('\r\n').filter((line) => line === '')).toEqual([''])
    expect(written).toContain('\r\n\t"name": "site"')
    expect(JSON.parse(written).dependencies['@otwdesign/cli']).toBe('^1.25.0')

    // One stray Windows line end in a file is not its style: the rest stays as it was.
    const stray = JSON.stringify(body, null, 2).replace('{\n', '{\r\n')
    await writeFile(join(root, 'package.json'), `${stray}\n`)
    await writeChanges(root, [])
    expect(await readFile(join(root, 'package.json'), 'utf8')).not.toContain('\r')

    // A byte-order mark, which some editors put first.
    await writeFile(join(root, 'package.json'), `\uFEFF${JSON.stringify(body, null, 2)}\n`)
    await writeChanges(root, [])
    const marked = await readFile(join(root, 'package.json'), 'utf8')
    expect(marked.startsWith('\uFEFF{\n  "name"')).toBe(true)
    expect(JSON.parse(marked.slice(1)).devDependencies).toBeUndefined()
  })

  it.each([
    ['^0.1.0', '0.2.0', '^0.2.0'],
    ['~1.2.0', '1.2.5', '~1.2.5'],
    ['1.0.0', '1.1.0', '1.1.0'],
  ])('turns %s into %s → %s', (current, version, expected) => {
    expect(nextSpec(current, version)).toBe(expected)
  })
})

describe('adding and removing a plugin', () => {
  let root: string
  const FORUM = '@acme/forum'
  const json = async (file: string) => JSON.parse(await readFile(join(root, file), 'utf8'))

  /** A site on core 1.3.0 with Commerce and Stripe, as files: what `planInstall` reads. */
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'cms-plugins-'))
    const installed: Record<string, { version: string; peerDependencies?: Peers }> = {
      '@otwdesign/next': { version: '1.3.0' },
      [COMMERCE]: { version: '1.0.0', peerDependencies: { '@otwdesign/sdk': '^1.0.0' } },
      [STRIPE]: {
        version: '1.0.0',
        peerDependencies: { '@otwdesign/sdk': '^1.0.0', [COMMERCE]: '^1.0.0' },
      },
    }
    await writeFile(
      join(root, 'package.json'),
      `${JSON.stringify(
        {
          name: 'site',
          dependencies: {
            '@otwdesign/next': '^1.3.0',
            [COMMERCE]: '^1.0.0',
            [STRIPE]: '^1.0.0',
            next: '^16.4.0',
          },
        },
        null,
        2,
      )}\n`,
    )
    await writeFile(
      join(root, 'cms.config.json'),
      `${JSON.stringify({ brand: { name: 'Acme' }, plugins: [COMMERCE, STRIPE] }, null, 2)}\n`,
    )
    for (const [name, manifest] of Object.entries(installed)) {
      const dir = join(root, 'node_modules', ...name.split('/'))
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name, ...manifest }))
    }
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  const published = (versions: Record<string, string | Peers | null>) => async () =>
    packument(FORUM, versions)

  it('adds the newest version that supports the site’s core, to package.json and cms.config.json', async () => {
    const plan = await planInstall(
      root,
      ` ${FORUM} `,
      published({
        '1.0.0': '^1.0.0',
        '1.4.0': '^1.2.0',
        '2.0.0': '^2.0.0',
        '2.1.0-beta.1': '^1.0.0',
      }),
    )
    expect(plan).toMatchObject({
      changes: [{ name: FORUM, from: '', to: '1.4.0' }],
      blockers: [],
      plugins: [
        { name: FORUM, to: '1.4.0', latest: '2.0.0', note: "2.0.0 doesn't support core 1.3.0" },
      ],
    })

    await writeChanges(root, plan.changes)
    expect(Object.entries((await json('package.json')).dependencies)).toEqual([
      [FORUM, '^1.4.0'],
      ['@otwdesign/next', '^1.3.0'],
      [COMMERCE, '^1.0.0'],
      [STRIPE, '^1.0.0'],
      ['next', '^16.4.0'],
    ])
    // The rest of the site's configuration is as it was.
    expect(await json('cms.config.json')).toEqual({
      brand: { name: 'Acme' },
      plugins: [COMMERCE, STRIPE, FORUM],
    })
  })

  it('refuses what isn’t a plugin for this CMS, what doesn’t support it, and what is there already', async () => {
    const blockers = async (name: string, versions: Record<string, string | Peers | null>) =>
      (await planInstall(root, name, published(versions))).blockers
    expect(await blockers('left-pad', { '1.3.0': null })).toEqual([
      "left-pad isn't a plugin for this CMS: it doesn't say which version of @otwdesign/sdk it works with.",
    ])
    expect(await blockers(FORUM, { '2.0.0': '^2.0.0' })).toEqual([
      `No version of ${FORUM} supports core 1.3.0. The newest is 2.0.0.`,
    ])
    expect(await blockers(FORUM, {})).toEqual([`${FORUM} has no released version.`])
    expect(await blockers(COMMERCE, { '1.0.0': '^1.0.0' })).toEqual([
      `${COMMERCE} is already installed.`,
    ])
    expect(await blockers('@otwdesign/core', {})).toEqual([
      '@otwdesign/core is part of the CMS, not a plugin.',
    ])
    // A version that needs a newer Commerce than the site has.
    expect(
      await blockers(FORUM, { '1.0.0': { '@otwdesign/sdk': '^1.0.0', [COMMERCE]: '^2.0.0' } }),
    ).toEqual([`${FORUM} 1.0.0 needs ${COMMERCE} ^2.0.0; 1.0.0 is installed.`])
  })

  it('says why npm couldn’t find a package', async () => {
    const plan = await planInstall(root, FORUM, async () => {
      throw new Error('404 Not Found')
    })
    expect(plan.blockers).toEqual([
      `npm has no package ${FORUM} that this site can read: 404 Not Found`,
    ])
    expect(plan.changes).toEqual([])
  })

  it.each(['../evil', 'https://example.com/x.tgz', 'forum@latest', 'Forum', 'a b', ''])(
    'takes only a package name, not %j',
    (name) => {
      expect(() => packageName(name)).toThrow("isn't a package name")
    },
  )

  it('removes a plugin from both files, unless another plugin needs it', async () => {
    expect((await planRemove(root, COMMERCE)).blockers).toEqual([
      `${STRIPE} needs ${COMMERCE}: remove that first.`,
    ])
    expect(
      (await planRemove(root, FORUM).catch((error: Error) => error.message)) as string,
    ).toMatch(/is not an installed plugin/)

    // By its short name, as `cms update` takes them.
    const plan = await planRemove(root, 'commerce-stripe')
    expect(plan).toMatchObject({ changes: [{ name: STRIPE, from: '1.0.0', to: '' }], blockers: [] })
    await writeChanges(root, plan.changes)
    expect(await json('package.json')).toEqual({
      name: 'site',
      dependencies: { '@otwdesign/next': '^1.3.0', [COMMERCE]: '^1.0.0', next: '^16.4.0' },
    })
    expect(await json('cms.config.json')).toEqual({ brand: { name: 'Acme' }, plugins: [COMMERCE] })
  })
})
