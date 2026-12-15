import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rememberSiteFiles, writeChanges, type UpdatePlan } from '../src/update.ts'
import { applyPlugin, applyUpdate, sayNamedStarts, type UpdateIo } from '../src/update-command.ts'

// What `cms update` and `cms plugin add` do once they know what changes. Run here on real
// files, with the install, the new version's `generate` and git standing in: each line an
// owner is told, and each step that keeps a site whole, is held by a test.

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
    onInterrupt: () => () => void did.push('unwatched'),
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
    expect(did).toEqual(['install', 'unwatched', 'generate'])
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
    expect(did).toEqual(['install', 'unwatched'])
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
      /ERR_PNPM_FETCH_404[\s\S]*the install failed, so the site’s files were put back as they were\. Run the same command again once npm install works\./,
    )
    // Left as written, the next run would find nothing to do, and a server would refuse a
    // lockfile that no longer matches package.json.
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(before)
    expect(did).toEqual(['unwatched'])

    fail = false
    said.length = 0
    did.length = 0
    await applyUpdate(root, plan(CORE), BRAND, flags(), on)
    expect(did).toEqual(['install', 'unwatched', 'generate'])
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
    expect(said.at(-1)).toContain(
      'cms: looked in 1 file of this folder (package.json) for three spellings',
    )

    // In a site with nothing to find it says so, and what "nothing" covers.
    await newerSite()
    said.length = 0
    await applyUpdate(root, plan(), BRAND, flags({ check: true }), on)
    expect(said).toEqual([
      'cms: found no line that starts the cms command by its name.',
      expect.stringContaining(
        'cms: looked in 1 file of this folder (package.json) for three spellings',
      ),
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
    expect(did).toEqual(['install', 'unwatched', 'generate'])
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
      'unwatched',
      'generate',
      'commit cms-update-1.26.0-loyw3v28: Update OTW CMS to 1.26.0',
    ])
    expect(said.at(-1)).toContain('runs `node cms.mjs migrate` if you deploy with CMS_MIGRATIONS')

    await olderSite()
    const repair = io()
    await applyUpdate(root, plan(), BRAND, flags({ commit: true }), repair.io)
    expect(repair.did).toEqual([
      'install',
      'unwatched',
      'commit cms-update-command-loyw3v28: Start the cms command through the site’s own file',
    ])
    expect(repair.said.at(-1)).toBe(
      'cms: committed on cms-update-command-loyw3v28. Push it and open a pull request.',
    )
  })

  it('puts the files back at once when told to end while it installs', async () => {
    // Ctrl-C, a process manager's stop, a CI job's time limit: each ends the command in the
    // middle of the install, with package.json already rewritten.
    await olderSite()
    await writeFile(join(root, 'package-lock.json'), '{"lockfileVersion":3}\n')
    const before = await readFile(join(root, 'package.json'), 'utf8')
    let interrupt = () => {}
    let stopped: AbortSignal | undefined
    const {
      io: on,
      did,
      said,
    } = io({
      onInterrupt: (stop) => {
        interrupt = stop
        return () => void did.push('unwatched')
      },
      install: (_root, _manager, signal) =>
        new Promise((_resolve, reject) => {
          stopped = signal
          // The package manager had begun to write its lockfile.
          void writeFile(join(root, 'package-lock.json'), '{"lockfileVersion":3,"half":true}\n')
            .then(() => new Promise((wait) => setTimeout(wait, 20)))
            .then(() => {
              interrupt()
              // Not a moment later: the next thing the process does is end.
              expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(before)
              reject(new Error('The operation was aborted'))
            })
        }),
    })
    await expect(applyUpdate(root, plan(CORE), BRAND, flags(), on)).rejects.toThrow('aborted')
    // The install was told to stop before the files went back, so it writes nothing after.
    expect(stopped?.aborted).toBe(true)
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(before)
    expect(await readFile(join(root, 'package-lock.json'), 'utf8')).toBe('{"lockfileVersion":3}\n')
    expect(said).toContain(
      'cms: stopped while installing, so the site’s files were put back as they were.',
    )
    expect(did).toEqual(['unwatched'])
    // The same command again finds everything still to do.
    const again = io()
    await applyUpdate(root, plan(CORE), BRAND, flags(), again.io)
    expect(again.did).toEqual(['install', 'unwatched', 'generate'])
  })

  it('says where the site still starts cms by its name when nothing was to update, and after a repair alone', async () => {
    // Neither path runs a new version's `generate`, which would have said it.
    await newerSite()
    await writeFile(join(root, 'Dockerfile'), 'ENTRYPOINT ["npx", "cms", "migrate"]\n')
    const nothing = io()
    await applyUpdate(root, plan(), BRAND, flags(), nothing.io)
    expect(nothing.said[0]).toBe('cms: nothing to update')
    expect(nothing.said[1]).toContain('still starts the cms command by its name in 1 place')
    expect(nothing.said).toContain('  Dockerfile:1: ENTRYPOINT ["npx", "cms", "migrate"]')

    await olderSite()
    const repair = io()
    await applyUpdate(root, plan(), BRAND, flags(), repair.io)
    expect(repair.did).toEqual(['install', 'unwatched'])
    const text = repair.said.join('\n')
    expect(text).toContain('rewrote the script build')
    // The scripts are put right; the Dockerfile's line is the owner's, and is said.
    expect(text).toContain('still starts the cms command by its name in 1 place')
    expect(text).toContain('  Dockerfile:1: ENTRYPOINT ["npx", "cms", "migrate"]')
    expect(text).not.toContain('scripts.build')
  })

  it('leaves the scripts alone, and says why, where the site has a cms.mjs of its own', async () => {
    await olderSite()
    await writeFile(join(root, 'cms.mjs'), 'console.log("my own tool")\n')
    const { io: on, said } = io()
    await applyUpdate(root, plan(), BRAND, flags(), on)
    expect((await read()).scripts.build).toBe('cms generate && next build')
    expect(await readFile(join(root, 'cms.mjs'), 'utf8')).toBe('console.log("my own tool")\n')
    const text = said.join('\n')
    expect(text).toContain(
      'left the scripts in package.json as they are: this site has a cms.mjs of its own',
    )
    expect(text).toContain('this folder has a cms.mjs that is not the launcher this program keeps')
    expect(text).not.toContain('rewrote the script')
  })
})

describe('cms plugin add and remove', () => {
  const FORUM: UpdatePlan['changes'] = [{ name: '@acme/forum', from: '', to: '1.2.0' }]
  const GONE: UpdatePlan['changes'] = [{ name: '@acme/forum', from: '1.2.0', to: '' }]
  const site = async (plugins: string[] = []) => {
    await newerSite()
    await writeFile(join(root, 'cms.config.json'), `${JSON.stringify({ plugins }, null, 2)}\n`)
  }
  const config = async () => JSON.parse(await readFile(join(root, 'cms.config.json'), 'utf8'))

  it('adds: writes both files, installs, and has the new install generate', async () => {
    await site()
    const { io: on, did, said } = io()
    await applyPlugin(
      root,
      'add',
      plan(FORUM, { warnings: ['forum is new'] }),
      { commit: false },
      on,
    )
    // The new install's own generate: it writes the plugin's route files, and says which
    // names in node_modules/.bin the package just added has taken.
    expect(did).toEqual(['install', 'unwatched', 'generate'])
    expect((await read()).dependencies['@acme/forum']).toBe('^1.2.0')
    expect((await config()).plugins).toEqual(['@acme/forum'])
    expect(said).toEqual([
      'cms: forum is new',
      'cms: installing with npm',
      'cms: added @acme/forum 1.2.0. Run `npm run build` and restart, then activate it on the Plugins screen.',
    ])
  })

  it('puts both files back when the install fails, and generates nothing', async () => {
    await site()
    const [before, configBefore] = [
      await readFile(join(root, 'package.json'), 'utf8'),
      await readFile(join(root, 'cms.config.json'), 'utf8'),
    ]
    const { io: on, did } = io({
      install: async () => {
        throw new Error('E404 @acme/forum')
      },
    })
    await expect(applyPlugin(root, 'add', plan(FORUM), { commit: false }, on)).rejects.toThrow(
      /E404 @acme\/forum[\s\S]*the install failed, so the site’s files were put back/,
    )
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(before)
    expect(await readFile(join(root, 'cms.config.json'), 'utf8')).toBe(configBefore)
    expect(did).toEqual(['unwatched'])
  })

  it('removes, and commits either on a branch of its own from a clean tree', async () => {
    await site(['@acme/forum'])
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'site', dependencies: { '@acme/forum': '^1.2.0' } }),
    )
    const { io: on, did, said } = io()
    await applyPlugin(root, 'remove', plan(GONE), { commit: false }, on)
    expect(did).toEqual(['install', 'unwatched', 'generate'])
    expect((await read()).dependencies?.['@acme/forum']).toBeUndefined()
    expect((await config()).plugins).toEqual([])
    expect(said.at(-1)).toBe('cms: removed @acme/forum. Run `npm run build` and restart.')

    const dirty = io({ cleanTree: async () => false })
    await expect(applyPlugin(root, 'add', plan(FORUM), { commit: true }, dirty.io)).rejects.toThrow(
      'Commit or stash your changes first',
    )
    expect(dirty.did).toEqual([])
    const clean = io()
    await applyPlugin(root, 'add', plan(FORUM), { commit: true }, clean.io)
    expect(clean.did.at(-1)).toBe(
      'commit cms-plugin-add-acme-forum-loyw3v28: Add @acme/forum 1.2.0',
    )
    expect(clean.said.at(-1)).toBe(
      'cms: committed on cms-plugin-add-acme-forum-loyw3v28. Push it and open a pull request; your host builds it.',
    )
  })

  it('stops before anything is written for a plugin that can’t be added, or for nothing', async () => {
    await site()
    const before = await readFile(join(root, 'package.json'), 'utf8')
    const { io: on, did } = io()
    await expect(
      applyPlugin(root, 'add', plan(FORUM, { blockers: ['needs core 2'] }), { commit: false }, on),
    ).rejects.toThrow('needs core 2')
    await expect(applyPlugin(root, 'add', plan(), { commit: false }, on)).rejects.toThrow(
      'Nothing to add.',
    )
    expect(did).toEqual([])
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(before)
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
