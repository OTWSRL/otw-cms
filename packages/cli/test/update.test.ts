import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MARKER } from '../src/generate.ts'
import { COMMAND_PATH, launcherLines } from '../src/launcher.ts'
import {
  installOwed,
  nextSpec,
  oweInstall,
  repairsSaid,
  npmView,
  packageName,
  planInstall,
  planRemove,
  planUpdate,
  readSitePackages,
  resolveTargets,
  settleInstall,
  updateCommitMessage,
  updateFiles,
  writeChanges,
  writeConfig,
  writeManifest,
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

  it('gives up on a registry that doesn’t answer, and ends npm', { timeout: 15_000 }, async () => {
    // npm's own timeouts and retries held a check, and with it every Update and Roll back,
    // for sixteen minutes (round eight's m3, finding 9). A real process, ended for real.
    const dir = await mkdtemp(join(tmpdir(), 'cms-view-'))
    try {
      const pidFile = join(dir, 'pid')
      const hanging = join(dir, 'npm')
      await writeFile(hanging, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 30\n`, {
        mode: 0o755,
      })
      const { execFile } = await import('node:child_process')
      const { promisify } = await import('node:util')
      const real = promisify(execFile)
      const started = Date.now()
      await expect(
        npmView(dir, (_file, args, options) => real(hanging, args, options), 2_000)('x', '1.0.0'),
      ).rejects.toThrow('npm didn’t answer in 2 seconds')
      expect(Date.now() - started).toBeLessThan(8_000)
      const pid = Number(await readFile(pidFile, 'utf8'))
      expect(() => process.kill(pid, 0)).toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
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

  it('moves the command’s package with the scripts it rewrites, once, whatever else the update changes', async () => {
    // A site made before 1.26.0 lists @otwdesign/cli as a development dependency. A server
    // installed without those has no command of its own, and a line of another file that
    // says `npx cms` there fetches the package of that name from npm, which is someone else's.
    const BUILD = { build: 'cms generate && next build' }
    const manifest = (extra: object) =>
      writeFile(
        join(root, 'package.json'),
        `${JSON.stringify({
          name: 'site',
          scripts: BUILD,
          dependencies: { '@otwdesign/next': '^1.25.0', next: '^16.4.6' },
          devDependencies: { '@otwdesign/cli': '^1.25.0', typescript: '~6.0.3' },
          ...extra,
        })}\n`,
      )
    const read = async () => JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))

    await manifest({})
    expect(
      await writeManifest(root, [
        { name: '@otwdesign/next', from: '1.25.0', to: '1.25.1' },
        { name: '@otwdesign/cli', from: '1.25.0', to: '1.25.1' },
      ]),
    ).toEqual({ commandMoved: true, scripts: ['build'] })
    expect(await read()).toEqual({
      name: 'site',
      scripts: { build: 'node cms.mjs generate && next build' },
      dependencies: { '@otwdesign/cli': '^1.25.1', '@otwdesign/next': '^1.25.1', next: '^16.4.6' },
      devDependencies: { typescript: '~6.0.3' },
    })
    // Once: the next write finds nothing of its own to change.
    const before = await readFile(join(root, 'package.json'), 'utf8')
    expect(await writeManifest(root, [])).toEqual({ commandMoved: false, scripts: [] })
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(before)

    // The update that brought this version in was run by the version before, which moved
    // nothing. So the next thing this version writes does: another package's update, a
    // plugin, or nothing at all (`cms update` with nothing newer).
    for (const changes of [[{ name: 'next', from: '16.4.6', to: '16.4.7' }], []]) {
      await rm(join(root, 'cms.mjs'), { force: true })
      await manifest({})
      expect(await writeManifest(root, changes)).toEqual({ commandMoved: true, scripts: ['build'] })
      expect((await read()).devDependencies).toEqual({ typescript: '~6.0.3' })
      expect((await read()).dependencies['@otwdesign/cli']).toBe('^1.25.0')
    }

    // An owner's own order of dependencies is left as it is: the command goes at the end.
    await manifest({ dependencies: { zod: '^4.0.0', '@otwdesign/next': '^1.25.0' } })
    await writeManifest(root, [{ name: '@otwdesign/cli', from: '1.25.0', to: '1.25.1' }])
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
    await writeManifest(root, [])
    const names = Object.keys((await read()).dependencies)
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en')))
    expect(names).toContain('@otwdesign/cli')

    // Listed in both places by hand: the newer of the two stands, the other goes.
    await manifest({
      dependencies: { '@otwdesign/cli': '1.20.0', '@otwdesign/next': '^1.25.0' },
    })
    await writeManifest(root, [])
    expect((await read()).dependencies['@otwdesign/cli']).toBe('^1.25.0')
    expect((await read()).devDependencies).toEqual({ typescript: '~6.0.3' })
  })

  it('moves nothing for a script of the owner’s own, for another file, or against the owner’s choice', async () => {
    // Decided by package.json's own scripts, to the letter: nothing else is read for it.
    const write = (scripts: object) =>
      writeFile(
        join(root, 'package.json'),
        `${JSON.stringify({ name: 'site', scripts, devDependencies: { '@otwdesign/cli': '^1.26.0' } })}\n`,
      )
    await writeFile(join(root, 'Dockerfile'), 'ENTRYPOINT ["npx", "cms", "migrate"]\n')
    await writeFile(join(root, 'README.md'), 'Run `npx cms update` to update.\n')
    for (const scripts of [
      { deploy: 'cms migrate && next build' },
      { build: 'node cms.mjs generate && next build' },
      {},
    ]) {
      await write(scripts)
      const before = await readFile(join(root, 'package.json'), 'utf8')
      expect(await writeManifest(root, [])).toEqual({ commandMoved: false, scripts: [] })
      expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(before)
    }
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
    expect(await writeManifest(root, [])).toEqual({ commandMoved: false, scripts: ['build'] })
    expect(await readFile(join(root, 'cms.mjs'), 'utf8')).toContain(
      "const COMMAND = 'node_modules/@otwdesign/cli/bin/cms.js'",
    )
    expect(await build()).toBe('node cms.mjs generate && next build')
    // This program's own launcher, naming a workspace's install above: kept as it is, its
    // line included, while the scripts are put right (m4's survivor U3, three rounds on).
    await older()
    const member = [
      MARKER,
      ...launcherLines('../../node_modules/@otwdesign/cli/bin/cms.js'),
      '',
    ].join('\n')
    await writeFile(join(root, 'cms.mjs'), member)
    expect(await writeManifest(root, [])).toEqual({ commandMoved: false, scripts: ['build'] })
    expect(await readFile(join(root, 'cms.mjs'), 'utf8')).toBe(member)
    expect(await build()).toBe('node cms.mjs generate && next build')
    await rm(join(root, 'cms.mjs'))
    // The owner's own file of that name: left as it is, and so is the script, which would
    // otherwise start that file with the word `generate`.
    await older()
    await writeFile(join(root, 'cms.mjs'), 'console.log("mine")\n')
    expect(await writeManifest(root, [])).toEqual({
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
      expect((await writeManifest(root, [])).ownLauncher).toBe(true)
      expect(await readdir(outside)).toEqual([])
      expect(await build()).toBe('cms generate && next build')
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('reads installed versions from the site’s own install, or the one its launcher names, and no other folder above', async () => {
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
    // A folder above is not the site's because of what it says of itself: no workspace's
    // list is read, whether it names the site or not.
    await installed('.', '9.9.9')
    expect((await readSitePackages(site)).installed).toEqual({})
    await writeFile(join(root, 'package.json'), '{"workspaces":["apps/*"]}')
    await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n')
    expect((await readSitePackages(site)).installed).toEqual({})
    // It is the site's where the site's own launcher names it.
    await writeFile(
      join(site, 'cms.mjs'),
      [MARKER, ...launcherLines('../../node_modules/@otwdesign/cli/bin/cms.js'), ''].join('\n'),
    )
    expect((await readSitePackages(site)).installed).toEqual({ '@otwdesign/next': '9.9.9' })
    // The member's own copy, where it has one, is the one it runs.
    await installed('apps/site', '1.25.0')
    expect((await readSitePackages(site)).installed).toEqual({ '@otwdesign/next': '1.25.0' })
  })

  it('notes an install that is owed where no commit and no image carries it, until one finished', async () => {
    expect(await installOwed(root)).toBeNull()
    const owed = {
      kind: 'add',
      plugin: { name: '@acme/forum', to: '1.2.0' },
      commit: true,
    } as const
    await oweInstall(root, owed)
    expect(await installOwed(root)).toEqual(owed)
    const note = join(root, 'node_modules', '.cache', 'otw-cms', 'install-owed')
    expect(await readFile(note, 'utf8')).toContain('node cms.mjs update finishes it.')
    // A note cut short, or an older one's, is an update's: it is finished all the same.
    await writeFile(note, 'cms update wrote this site’s package.json\n')
    expect(await installOwed(root)).toEqual({ kind: 'update', commit: false })
    await writeFile(note, 'owed: {"kind":"nonsense"}\n')
    expect(await installOwed(root)).toEqual({ kind: 'update', commit: false })
    // Fields that aren't what this program writes are not taken: no plugin to list, no commit.
    await writeFile(
      note,
      'owed: {"kind":"add","plugin":{"name":7,"to":["1.2.0"]},"commit":"yes","core":1}\n',
    )
    expect(await installOwed(root)).toEqual({ kind: 'add', commit: false })
    await writeFile(note, 'owed: {"kind":"remove","plugin":{"name":"@acme/forum"},"commit":1}\n')
    expect(await installOwed(root)).toEqual({ kind: 'remove', commit: false })
    // Owed twice is owed once; settled twice is settled.
    await oweInstall(root, { kind: 'update', commit: false })
    await settleInstall(root)
    expect(await installOwed(root)).toBeNull()
    await settleInstall(root)
    expect(await installOwed(root)).toBeNull()
  })

  it('reads the note only as a file of its own, small, and writes it through no link', async () => {
    // A repository can commit that path (`git add -f`), and an install keeps it (round
    // eight's m4, finding 2): a link to /dev/zero there brought a machine down.
    const note = join(root, 'node_modules', '.cache', 'otw-cms', 'install-owed')
    await mkdir(join(note, '..'), { recursive: true })
    const outside = await mkdtemp(join(tmpdir(), 'cms-outside-'))
    try {
      await writeFile(join(outside, 'any'), 'owed: {"kind":"update","commit":false}\n')
      await symlink(join(outside, 'any'), note)
      await expect(installOwed(root)).rejects.toThrow('install-owed is a link, and is not read')
      await rm(note)
      await symlink('/dev/zero', note)
      await expect(installOwed(root)).rejects.toThrow('install-owed is a link, and is not read')
      await rm(note)
      await writeFile(note, `owed: ${'x'.repeat(1024)}`)
      await expect(installOwed(root)).rejects.toThrow('more than the 1024 read here')
      // Written: a link there is taken away, never written through, a dangling one included.
      await rm(note)
      await symlink(join(outside, 'made-by-the-note'), note)
      await oweInstall(root, { kind: 'update', commit: false })
      expect(await installOwed(root)).toEqual({ kind: 'update', commit: false })
      expect(await readdir(outside)).toEqual(['any'])
      // A folder on the way that is a link: neither written into nor read, nor settled.
      await rm(join(root, 'node_modules', '.cache'), { recursive: true })
      await symlink(outside, join(root, 'node_modules', '.cache'))
      await mkdir(join(outside, 'otw-cms'))
      await writeFile(join(outside, 'otw-cms', 'install-owed'), 'theirs\n')
      await expect(oweInstall(root, { kind: 'update', commit: false })).rejects.toThrow(
        'node_modules/.cache is not a folder (a link, say): the note of an owed install is kept in no other',
      )
      await expect(installOwed(root)).rejects.toThrow('node_modules/.cache is not a folder')
      await settleInstall(root)
      expect(await readFile(join(outside, 'otw-cms', 'install-owed'), 'utf8')).toBe('theirs\n')
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('names the update’s own changed files for a commit by hand, those deleted included', async () => {
    // A workspace: the lockfile is the repository's, above the site.
    const { execFileSync } = await import('node:child_process')
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=t',
          '-c',
          'user.email=t@example.com',
          '-c',
          'commit.gpgsign=false',
          ...args,
        ],
        { cwd: root, stdio: 'pipe' },
      )
    const site = join(root, 'apps', 'site')
    const put = async (path: string, text: string) => {
      await mkdir(join(path, '..'), { recursive: true })
      await writeFile(path, text)
    }
    await put(join(site, 'package.json'), '{}\n')
    await put(join(site, 'cms.config.json'), '{"plugins":["@acme/forum"]}\n')
    await put(join(site, 'src', 'app', '(cms)', 'layout.tsx'), `${MARKER}\nold\n`)
    await put(join(site, 'src', 'proxy.ts'), `${MARKER}\nproxy\n`)
    await put(join(site, 'src', 'mine.ts'), 'mine\n')
    await put(join(site, 'README.md'), 'readme\n')
    await put(join(root, 'pnpm-lock.yaml'), 'old\n')
    await put(join(root, 'apps', 'other', 'route.ts'), `${MARKER}\nother site\n`)
    await put(join(root, 'apps', 'other', 'package-lock.json'), 'other\n')
    git('init', '--quiet')
    git('add', '--all')
    git('commit', '--quiet', '--message', 'site')
    // The update's changes, and the owner's own beside them.
    await writeFile(join(site, 'package.json'), '{"x":1}\n')
    await writeFile(join(site, 'cms.config.json'), '{"plugins":[]}\n')
    await writeFile(join(site, 'src', 'app', '(cms)', 'layout.tsx'), `${MARKER}\nnew\n`)
    await put(join(site, 'src', 'app', '(cms)', 'admin', 'page.tsx'), `${MARKER}\nadded\n`)
    await rm(join(site, 'src', 'proxy.ts'))
    await rm(join(site, 'src', 'mine.ts'))
    await writeFile(join(site, 'README.md'), 'mine\n')
    await writeFile(join(site, '.npmrc'), '//registry.example/:_authToken=secret\n')
    await writeFile(join(root, 'pnpm-lock.yaml'), 'new\n')
    await writeFile(join(root, 'apps', 'other', 'route.ts'), `${MARKER}\nchanged\n`)
    // Another member's lockfile is that member's, not this site's.
    await writeFile(join(root, 'apps', 'other', 'package-lock.json'), 'other, changed\n')
    expect((await updateFiles(site)).sort()).toEqual([
      '../../pnpm-lock.yaml',
      'cms.config.json',
      'package.json',
      'src/app/(cms)/admin/page.tsx',
      'src/app/(cms)/layout.tsx',
      'src/proxy.ts',
    ])
  })

  it('lists and unlists plugins apart from package.json, and touches nothing for an update', async () => {
    await writeFile(join(root, 'cms.config.json'), '{\n  "plugins": ["@acme/a"]\n}\n')
    const { mtimeMs } = await stat(join(root, 'cms.config.json'))
    await writeConfig(root, [{ name: '@otwdesign/next', from: '1.25.0', to: '1.26.0' }])
    expect((await stat(join(root, 'cms.config.json'))).mtimeMs).toBe(mtimeMs)
    await writeConfig(root, [
      { name: '@acme/b', from: '', to: '1.0.0' },
      { name: '@acme/a', from: '1.0.0', to: '' },
    ])
    expect(JSON.parse(await readFile(join(root, 'cms.config.json'), 'utf8'))).toEqual({
      plugins: ['@acme/b'],
    })
    // And package.json was not this function's to write.
    await expect(stat(join(root, 'package.json'))).rejects.toThrow()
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
      scripts: { build: 'cms generate && next build' },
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

describe('the launcher an update writes for an older site', () => {
  let top: string
  beforeEach(async () => {
    top = await mkdtemp(join(tmpdir(), 'cms-update-launcher-'))
  })
  afterEach(() => rm(top, { recursive: true, force: true }))

  it('names the site’s own install where it has one, never the folder above that runs it', async () => {
    // This program, linked into the top folder of a workspace, updates a member that has its
    // own install: the file the rewritten scripts start names the member's own.
    const site = join(top, 'apps', 'site')
    await mkdir(join(top, 'node_modules', '@otwdesign'), { recursive: true })
    await symlink(
      fileURLToPath(new URL('..', import.meta.url)),
      join(top, 'node_modules', '@otwdesign', 'cli'),
    )
    await mkdir(join(site, 'node_modules', '@otwdesign', 'cli', 'bin'), { recursive: true })
    await writeFile(join(site, ...COMMAND_PATH.split('/')), '')
    await writeFile(
      join(site, 'package.json'),
      `${JSON.stringify({ name: 'site', scripts: { dev: 'cms generate && next dev' } })}\n`,
    )
    await writeManifest(site, [])
    expect(await readFile(join(site, 'cms.mjs'), 'utf8')).toBe(
      [MARKER, ...launcherLines(COMMAND_PATH), ''].join('\n'),
    )
  })
})
