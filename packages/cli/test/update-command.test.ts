import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rememberSiteFiles, writeChanges, type UpdatePlan } from '../src/update.ts'
import { applyUpdate, sayNamedStarts, type UpdateIo } from '../src/update-command.ts'

// What `cms update` does once it knows what is newer. Run here on real files, with the
// install, the new version's `generate` and git standing in: each line an owner is told, and
// each step that keeps a site whole, is held by a test.

const BRAND = { name: 'OTW CMS' }
let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cms-update-command-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

const read = async () => JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const plan = (changes: UpdatePlan['changes'] = [], more: Partial<UpdatePlan> = {}): UpdatePlan => ({
  core: changes.length > 0 ? { from: '1.25.0', to: '1.26.0' } : null,
  plugins: [],
  linked: [],
  warnings: [],
  blockers: [],
  changes,
  ...more,
})
const CORE: UpdatePlan['changes'] = [
  { name: '@otwdesign/next', from: '1.25.0', to: '1.26.0' },
  { name: '@otwdesign/cli', from: '1.25.0', to: '1.26.0' },
]

/** A site as 1.25.0's scaffolder made it. */
const olderSite = () =>
  writeFile(
    join(root, 'package.json'),
    `${JSON.stringify(
      {
        name: 'site',
        scripts: { build: 'cms generate && next build', start: 'next start' },
        dependencies: { '@otwdesign/next': '^1.25.0' },
        devDependencies: { '@otwdesign/cli': '^1.25.0' },
      },
      null,
      2,
    )}\n`,
  )
/** A site with nothing left to put right. */
const newerSite = (text?: string) =>
  writeFile(
    join(root, 'package.json'),
    text ??
      `${JSON.stringify(
        {
          name: 'site',
          scripts: { build: 'node cms.mjs generate && next build' },
          dependencies: { '@otwdesign/cli': '^1.26.0', '@otwdesign/next': '^1.26.0' },
        },
        null,
        2,
      )}\n`,
  )

function io(over: Partial<UpdateIo> = {}) {
  const did: string[] = []
  const said: string[] = []
  const all: UpdateIo = {
    log: (line) => said.push(line),
    writeChanges,
    remember: rememberSiteFiles,
    packageManager: async () => 'npm',
    install: async () => void did.push('install'),
    generateInstalled: async () => void did.push('generate'),
    cleanTree: async () => true,
    commit: async (_root, branch, message) => void did.push(`commit ${branch}: ${message}`),
    migratesAtDeploy: () => false,
    now: () => 1_700_000_000_000,
    ...over,
  }
  return { io: all, did, said }
}
const flags = (over: Partial<Parameters<typeof applyUpdate>[3]> = {}) => ({
  check: false,
  force: false,
  commit: false,
  ...over,
})

describe('cms update', () => {
  it('updates: writes, installs, has the new version generate, and says how to finish', async () => {
    await olderSite()
    const { io: on, did, said } = io()
    await applyUpdate(root, plan(CORE), BRAND, flags(), on)
    expect(did).toEqual(['install', 'generate'])
    expect((await read()).dependencies).toEqual({
      '@otwdesign/cli': '^1.26.0',
      '@otwdesign/next': '^1.26.0',
    })
    expect(said).toEqual([
      expect.stringContaining('cms: moved @otwdesign/cli from devDependencies to dependencies'),
      expect.stringContaining('cms: rewrote the script build'),
      'cms: installing with npm',
      expect.stringContaining('cms: updated. Stop the site, run `npx otw-cms migrate`'),
    ])
    // No line an owner is told to type starts the command by its bare name.
    expect(said.join('\n')).not.toMatch(/`cms (migrate|update|generate)/)
  })

  it('names the deploy’s own step where migrations run at deploy', async () => {
    await newerSite()
    const { io: on, said } = io({ migratesAtDeploy: () => true })
    await applyUpdate(root, plan(CORE), BRAND, flags(), on)
    expect(said.at(-1)).toBe(
      'cms: updated. Run `npx otw-cms migrate` when you deploy, then `npm run build` and restart.',
    )
  })

  it('puts an older site right though nothing newer is out, and installs for the package that moved', async () => {
    // The update that brought this version in was run by the version before, which moved
    // nothing: this run is the first by the new one.
    await olderSite()
    const { io: on, did, said } = io()
    await applyUpdate(root, plan(), BRAND, flags(), on)
    // No new version's generate to run: this is it.
    expect(did).toEqual(['install'])
    expect((await read()).scripts.build).toBe('node cms.mjs generate && next build')
    expect((await read()).devDependencies).toBeUndefined()
    expect(said[0]).toContain('moved @otwdesign/cli')
    expect(said).toContain('cms: installing with npm')
    expect(said.at(-1)).toBe(
      'cms: nothing newer to install; package.json was put right as said above.',
    )
  })

  it('says nothing was updated, and touches nothing, where nothing was to do', async () => {
    const text =
      '{\n    "name": "site",\n    "ratio": 1.0,\n    "dependencies": {"@otwdesign/cli": "^1.26.0"}\n}'
    await newerSite(text)
    const { io: on, did, said } = io()
    await applyUpdate(root, plan(), BRAND, flags({ commit: true }), on)
    expect(did).toEqual([])
    expect(said).toEqual(['cms: nothing to update'])
    // `--commit` asked for a clean tree: it is still one.
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(text)
  })

  it('puts the files back when the install fails, so that the same command mends it', async () => {
    await olderSite()
    const before = await readFile(join(root, 'package.json'), 'utf8')
    let fail = true
    const {
      io: on,
      did,
      said,
    } = io({
      install: async () => {
        if (fail) throw new Error('ERR_PNPM_FETCH_404')
        did.push('install')
      },
    })
    await expect(applyUpdate(root, plan(CORE), BRAND, flags(), on)).rejects.toThrow(
      /ERR_PNPM_FETCH_404[\s\S]*the install failed, so package\.json was put back as it was/,
    )
    // Left as written, the next run would find nothing to do, and a server would refuse a
    // lockfile that no longer matches package.json.
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(before)
    expect(did).toEqual([])

    fail = false
    said.length = 0
    await applyUpdate(root, plan(CORE), BRAND, flags(), on)
    expect(did).toEqual(['install', 'generate'])
    expect((await read()).dependencies['@otwdesign/cli']).toBe('^1.26.0')
  })

  it('changes nothing with --check, and says what an update would put right and where it looked', async () => {
    await olderSite()
    const before = await readFile(join(root, 'package.json'), 'utf8')
    const { io: on, did, said } = io()
    await applyUpdate(root, plan(CORE), BRAND, flags({ check: true }), on)
    expect(did).toEqual([])
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(before)
    expect(said[0]).toContain('still starts the cms command by its name in 2 places')
    expect(said.at(-1)).toContain('cms: looked in package.json, for the spellings it knows')

    // In a site with nothing to find it says so, and what "nothing" covers.
    await newerSite()
    said.length = 0
    await applyUpdate(root, plan(), BRAND, flags({ check: true }), on)
    expect(said).toEqual([
      'cms: found no line that starts the cms command by its name.',
      expect.stringContaining('cms: looked in package.json, for the spellings it knows'),
    ])
  })

  it('stops for a plugin that would be switched off, unless forced, before anything is written', async () => {
    await olderSite()
    const before = await readFile(join(root, 'package.json'), 'utf8')
    const blocked = plan(CORE, { blockers: ['forum does not support 1.26.0'] })
    const { io: on, did } = io()
    await expect(applyUpdate(root, blocked, BRAND, flags(), on)).rejects.toThrow('Not updating')
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(before)
    await applyUpdate(root, blocked, BRAND, flags({ force: true }), on)
    expect(did).toEqual(['install', 'generate'])
  })

  it('commits an update, or a repair alone, on a branch of its own, from a clean tree only', async () => {
    await olderSite()
    const dirty = io({ cleanTree: async () => false })
    await expect(
      applyUpdate(root, plan(CORE), BRAND, flags({ commit: true }), dirty.io),
    ).rejects.toThrow('Commit or stash your changes first')
    expect(dirty.did).toEqual([])

    const { io: on, did, said } = io()
    await applyUpdate(root, plan(CORE), BRAND, flags({ commit: true }), on)
    expect(did).toEqual([
      'install',
      'generate',
      'commit cms-update-1.26.0-loyw3v28: Update OTW CMS to 1.26.0',
    ])
    expect(said.at(-1)).toContain('runs `node cms.mjs migrate` if you deploy with CMS_MIGRATIONS')

    await olderSite()
    const repair = io()
    await applyUpdate(root, plan(), BRAND, flags({ commit: true }), repair.io)
    expect(repair.did).toEqual([
      'install',
      'commit cms-update-command-loyw3v28: Start the cms command through the site’s own file',
    ])
    expect(repair.said.at(-1)).toBe(
      'cms: committed on cms-update-command-loyw3v28. Push it and open a pull request.',
    )
  })
})

describe('what `generate` says of a site', () => {
  it('lists the lines that start cms by its name, and is silent where there are none', async () => {
    const said: string[] = []
    await newerSite()
    await sayNamedStarts(root, (line) => said.push(line))
    expect(said).toEqual([])
    await olderSite()
    await sayNamedStarts(root, (line) => said.push(line))
    expect(said[0]).toContain('still starts the cms command by its name in 2 places')
    expect(said).toContain('  package.json, scripts.build: cms generate && next build')
  })
})
