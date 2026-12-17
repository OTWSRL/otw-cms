import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  installOwed,
  oweInstall,
  settleInstall,
  writeConfig,
  writeManifest,
  type UpdatePlan,
} from '../src/update.ts'
import {
  applyPlugin,
  applyUpdate,
  finishOwedInstall,
  sayMentions,
  type UpdateIo,
} from '../src/update-command.ts'

// What `cms update` and `cms plugin add` do once they know what changes. Run here on real
// files, with the install, the new version's `generate` and git standing in: each line an
// owner is told, and each step that keeps a site whole, is held by a test.

const BRAND = { name: 'OTW CMS' }
let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cms-update-command-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

const text = (file: string) => readFile(join(root, file), 'utf8')
const read = async () => JSON.parse(await text('package.json'))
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
const newerSite = (content?: string) =>
  writeFile(
    join(root, 'package.json'),
    content ??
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

/** The real files and the real note; the install, `generate` and git stand in. */
function io(over: Partial<UpdateIo> = {}) {
  const did: string[] = []
  const said: string[] = []
  const all: UpdateIo = {
    log: (line) => said.push(line),
    writeManifest: async (...args) => {
      did.push('package.json')
      return writeManifest(...args)
    },
    writeConfig: async (...args) => {
      did.push('cms.config.json')
      return writeConfig(...args)
    },
    owe: async (site, owed) => {
      did.push('owe')
      await oweInstall(site, owed)
    },
    owed: installOwed,
    settle: async (site) => {
      did.push('settle')
      await settleInstall(site)
    },
    packageManager: async () => 'npm',
    install: async () => void did.push('install'),
    generateInstalled: async () => void did.push('generate'),
    cleanTree: async () => true,
    changed: async () => ['package.json', 'package-lock.json', 'src/app/(cms)/layout.tsx'],
    commit: async (_root, branch, message) => void did.push(`commit ${branch}: ${message}`),
    migratesAtDeploy: () => false,
    now: () => 1_700_000_000_000,
    ...over,
  }
  return { io: all, did, said }
}
const failing = (message: string): Partial<UpdateIo> => ({
  install: async () => {
    throw new Error(message)
  },
})
const flags = (over: Partial<Parameters<typeof applyUpdate>[3]> = {}) => ({
  check: false,
  force: false,
  commit: false,
  ...over,
})

describe('cms update', () => {
  it('updates: notes the install it owes, writes, installs, has the new version generate', async () => {
    await olderSite()
    const { io: on, did, said } = io()
    await applyUpdate(root, plan(CORE), BRAND, flags(), on)
    // Owed before the first byte is written, settled only after the run's last step: a run
    // cut after its install still owes its generate and its last words (round eight's m4,
    // finding 3).
    expect(did).toEqual(['owe', 'package.json', 'install', 'generate', 'settle'])
    expect(await installOwed(root)).toBeNull()
    expect((await read()).dependencies).toEqual({
      '@otwdesign/cli': '^1.26.0',
      '@otwdesign/next': '^1.26.0',
    })
    expect(said).toEqual([
      expect.stringContaining('cms: moved @otwdesign/cli from devDependencies to dependencies'),
      expect.stringContaining('cms: rewrote the script build'),
      'cms: installing with npm',
      // It rewrote the scripts, so it says what it read of the other files.
      'cms: no line in the 1 file read here holds the word cms by itself.',
      expect.stringContaining('cms: read: the scripts of package.json and 0 files of text'),
      expect.stringContaining('cms: to search everything yourself: grep -rnoE'),
      expect.stringContaining('cms: updated. Stop the site, run `node cms.mjs migrate`'),
    ])
    // No line an owner is told to type starts the command by a name.
    expect(said.join('\n')).not.toMatch(/`cms (migrate|update|generate)|npx (otw-)?cms/)
  })

  it('names the deploy’s own step where migrations run at deploy', async () => {
    await newerSite()
    const { io: on, said } = io({ migratesAtDeploy: () => true })
    await applyUpdate(root, plan(CORE), BRAND, flags(), on)
    expect(said.at(-1)).toBe(
      'cms: updated. Run `node cms.mjs migrate` when you deploy, then `npm run build` and restart.',
    )
  })

  it('puts an older site right though nothing newer is out, and installs for the package that moved', async () => {
    // The update that brought this version in was run by the version before, which moved
    // nothing: this run is the first by the new one.
    await olderSite()
    const { io: on, did, said } = io()
    await applyUpdate(root, plan(), BRAND, flags(), on)
    // No new version's generate to run: this is it.
    expect(did).toEqual(['owe', 'package.json', 'install', 'settle'])
    expect((await read()).scripts.build).toBe('node cms.mjs generate && next build')
    expect((await read()).devDependencies).toBeUndefined()
    expect(said[0]).toContain('moved @otwdesign/cli')
    expect(said).toContain('cms: installing with npm')
    expect(said.at(-1)).toBe(
      'cms: nothing newer to install; package.json was put right as said above.',
    )
  })

  it('installs nothing for scripts alone, and owes nothing after', async () => {
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({
        scripts: { build: 'cms generate && next build' },
        dependencies: { '@otwdesign/cli': '^1.26.0' },
      }),
    )
    const { io: on, did } = io()
    await applyUpdate(root, plan(), BRAND, flags(), on)
    expect(did).toEqual(['owe', 'package.json', 'settle'])
    expect(await installOwed(root)).toBeNull()
  })

  it('says nothing was updated, and leaves nothing behind, where nothing was to do', async () => {
    const content =
      '{\n    "name": "site",\n    "ratio": 1.0,\n    "dependencies": {"@otwdesign/cli": "^1.26.0"}\n}'
    await newerSite(content)
    const { io: on, did, said } = io()
    await applyUpdate(root, plan(), BRAND, flags({ commit: true }), on)
    expect(did).toEqual(['owe', 'package.json', 'settle'])
    expect(said).toEqual(['cms: nothing to update'])
    // `--commit` asked for a clean tree: the file is as it was, and no install is owed.
    expect(await text('package.json')).toBe(content)
    expect(await installOwed(root)).toBeNull()
  })

  it('leaves the files as written when the install fails, and owes the install', async () => {
    await olderSite()
    const { io: on, did } = io(failing('npm ERR! postinstall exited 1'))
    await expect(applyUpdate(root, plan(CORE), BRAND, flags(), on)).rejects.toThrow(
      /npm ERR! postinstall exited 1\ncms: package\.json has the change, and the install for it did not finish[\s\S]*run the same command again: it finishes the install first\./,
    )
    // Not put back: what npm had installed by then can't be. The files say what was meant.
    expect((await read()).dependencies['@otwdesign/next']).toBe('^1.26.0')
    expect(did).toEqual(['owe', 'package.json'])
    expect(await installOwed(root)).not.toBeNull()
  })

  it('finishes an owed install before anything is planned, with the new install’s generate', async () => {
    await olderSite()
    await applyUpdate(root, plan(CORE), BRAND, flags(), io(failing('stopped')).io).catch(() => {})
    expect(await installOwed(root)).not.toBeNull()

    // Any command next: it finishes the update, says what the cut-short run would have said
    // last, the migrate step included, and stops. What was typed now is not guessed at: it
    // is asked for again (round eight's m4, findings 1 and 4).
    const { io: on, did, said } = io()
    expect(await finishOwedInstall(root, on, { typed: 'update core' })).toEqual({
      kind: 'update',
      core: '1.26.0',
      commit: false,
    })
    expect(did).toEqual(['install', 'generate', 'settle'])
    expect(said).toEqual([
      'cms: an earlier update to 1.26.0 wrote package.json and its install did not finish. Finishing it first.',
      'cms: installing with npm',
      expect.stringContaining('cms: updated. Stop the site, run `node cms.mjs migrate`'),
      'cms: that finished the earlier run, and nothing else was done: run `node cms.mjs update core` again for what it asks.',
    ])
    expect(await installOwed(root)).toBeNull()
    // Then it owes nothing, and says nothing.
    expect(await finishOwedInstall(root, on, { typed: 'update core' })).toBeNull()
    expect(did).toHaveLength(3)
  })

  it('still owes what comes after the install when a run is cut there', async () => {
    // Ctrl-C, or a time limit, the moment the new version's generate starts: the install
    // finished, the generate and the last words didn't (round eight's m4, finding 3).
    await olderSite()
    const cut = new Error('cut')
    await expect(
      applyUpdate(
        root,
        plan(CORE),
        BRAND,
        flags(),
        io({ generateInstalled: () => Promise.reject(cut) }).io,
      ),
    ).rejects.toBe(cut)
    expect(await installOwed(root)).toEqual({ kind: 'update', core: '1.26.0', commit: false })
    const { io: on, did, said } = io()
    await finishOwedInstall(root, on, { typed: 'update' })
    expect(did).toEqual(['install', 'generate', 'settle'])
    expect(said).toContainEqual(
      expect.stringContaining('run `node cms.mjs migrate` (it backs up first)'),
    )
    // A commit that was cut before it was made is still owed too.
    await olderSite()
    await expect(
      applyUpdate(
        root,
        plan(CORE),
        BRAND,
        flags({ commit: true }),
        io({ commit: () => Promise.reject(cut) }).io,
      ),
    ).rejects.toBe(cut)
    expect(await installOwed(root)).toMatchObject({ commit: true })
  })

  it('never commits what an earlier --commit run owed, and says which files to commit', async () => {
    // Between the two runs the owner did what the message said, and more: a registry token in
    // .npmrc, work of their own. A finishing run that committed the tree would put them in
    // the update's branch and pull request (round seven's l4, finding 1).
    await olderSite()
    await applyUpdate(
      root,
      plan(CORE),
      BRAND,
      flags({ commit: true }),
      io(failing('stopped')).io,
    ).catch(() => {})
    expect(await installOwed(root)).toMatchObject({ kind: 'update', commit: true })
    for (const asked of [{}, { check: false }]) {
      const again = io({ cleanTree: async () => false })
      await oweInstall(root, { kind: 'update', core: '1.26.0', commit: true })
      await finishOwedInstall(root, again.io, asked)
      expect(again.did).toEqual(['install', 'generate', 'settle'])
      // By path, deletions included, quoted for the shell (round eight's m4, finding 10).
      expect(again.said.join('\n')).toContain(
        "cms: the earlier run had --commit, and this one commits nothing: the tree may hold your own changes since. Commit the update yourself: git add -A -- package.json package-lock.json 'src/app/(cms)/layout.tsx', then git commit. Don’t stash them: those files hold the update.",
      )
      // Nothing it says sends the owner to a command that refuses the changed tree.
      expect(again.said.join('\n')).not.toContain('with --commit')
    }
    // A plugin's: cms.config.json is one of its files.
    await writeFile(join(root, 'cms.config.json'), '{"plugins":[]}\n')
    const plugin = io()
    await oweInstall(root, {
      kind: 'add',
      plugin: { name: '@acme/forum', to: '1.2.0' },
      commit: true,
    })
    await finishOwedInstall(root, plugin.io)
    expect(plugin.did).not.toContainEqual(expect.stringMatching(/^commit /))
    expect(plugin.said.join('\n')).toContain('git add -A -- package.json')
    // Committed already (a run cut after its commit): nothing to tell.
    const committed = io({ changed: async () => [] })
    await oweInstall(root, { kind: 'update', core: '1.26.0', commit: true })
    await finishOwedInstall(root, committed.io)
    expect(committed.said.join('\n')).not.toContain('--commit')
    // And the refusal of a dirty tree says what stashing would lose.
    await expect(
      applyUpdate(
        root,
        plan(CORE),
        BRAND,
        flags({ commit: true }),
        io({ cleanTree: async () => false }).io,
      ),
    ).rejects.toThrow('stashing them loses the update')
  })

  it('still owes the install when finishing it fails too', async () => {
    await oweInstall(root, { kind: 'update', core: '1.26.0', commit: false })
    const { io: on, did } = io(failing('still offline'))
    await expect(finishOwedInstall(root, on, { typed: 'update' })).rejects.toThrow(
      /still offline[\s\S]*the install for it did not finish/,
    )
    expect(did).toEqual([])
    expect(await installOwed(root)).not.toBeNull()
  })

  it('is owed after a run that was killed between the note and the install', async () => {
    // What Ctrl-\, a hard kill or a closed terminal leaves: nothing ran after the write.
    await olderSite()
    const killed = new Error('killed')
    const { io: on } = io({
      packageManager: async () => {
        throw killed
      },
    })
    await expect(applyUpdate(root, plan(CORE), BRAND, flags(), on)).rejects.toBe(killed)
    expect((await read()).dependencies['@otwdesign/next']).toBe('^1.26.0')
    expect(await installOwed(root)).not.toBeNull()
  })

  it('with --check installs nothing for an owed install, and says what finishes it', async () => {
    await oweInstall(root, { kind: 'update', core: '1.26.0', commit: false })
    const { io: on, did, said } = io()
    expect(await finishOwedInstall(root, on, { check: true })).toBeNull()
    expect(did).toEqual([])
    expect(said).toEqual([
      expect.stringContaining('`node cms.mjs update` finishes it first, with npm install'),
    ])
    expect(await installOwed(root)).not.toBeNull()
  })

  it('changes nothing with --check, and shows the lines that hold the word and what it read', async () => {
    await olderSite()
    await writeFile(join(root, 'Dockerfile'), 'RUN if ! cms --no-backup migrate; then exit 1; fi\n')
    const before = await text('package.json')
    const { io: on, did, said } = io()
    await applyUpdate(root, plan(CORE), BRAND, flags({ check: true }), on)
    expect(did).toEqual([])
    expect(await text('package.json')).toBe(before)
    expect(await installOwed(root)).toBeNull()
    expect(said[0]).toContain('cms: 2 lines of this site’s files hold the word cms by itself.')
    expect(said).toContain('  package.json, scripts.build')
    expect(said).toContain('  Dockerfile:1')
    expect(said.at(-1)).toContain('cms: to search everything yourself')

    // In a site with nothing to find it says so, and what "nothing" covers.
    await newerSite()
    await rm(join(root, 'Dockerfile'))
    said.length = 0
    await applyUpdate(root, plan(), BRAND, flags({ check: true }), on)
    expect(said).toEqual([
      'cms: no line in the 1 file read here holds the word cms by itself.',
      expect.stringContaining('Not read: node_modules'),
      expect.stringContaining('cms: to search everything yourself'),
    ])
  })

  it('stops for a plugin that would be switched off, unless forced, before anything is written', async () => {
    await olderSite()
    const before = await text('package.json')
    const blocked = plan(CORE, { blockers: ['forum does not support 1.26.0'] })
    const { io: on, did } = io()
    await expect(applyUpdate(root, blocked, BRAND, flags(), on)).rejects.toThrow('Not updating')
    expect(await text('package.json')).toBe(before)
    expect(did).toEqual([])
    await applyUpdate(root, blocked, BRAND, flags({ force: true }), on)
    expect(did).toEqual(['owe', 'package.json', 'install', 'generate', 'settle'])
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
    // Settled after the commit, the run's last step.
    expect(did.slice(-2)).toEqual([
      'commit cms-update-1.26.0-loyw3v28: Update OTW CMS to 1.26.0',
      'settle',
    ])
    expect(said.at(-1)).toContain('runs `node cms.mjs migrate` if you deploy with CMS_MIGRATIONS')

    await olderSite()
    const repair = io()
    await applyUpdate(root, plan(), BRAND, flags({ commit: true }), repair.io)
    expect(repair.did.slice(-2)).toEqual([
      'commit cms-update-command-loyw3v28: Start the cms command through the site’s own file',
      'settle',
    ])
    expect(repair.said.at(-1)).toBe(
      'cms: committed on cms-update-command-loyw3v28. Push it and open a pull request.',
    )
  })

  it('shows the lines in full when it rewrote the scripts, and in one line on any other update', async () => {
    await olderSite()
    await writeFile(join(root, 'Dockerfile'), 'ENTRYPOINT ["npx", "cms", "migrate"]\n')
    const repair = io()
    await applyUpdate(root, plan(), BRAND, flags(), repair.io)
    const first = repair.said.join('\n')
    expect(first).toContain('rewrote the script build')
    expect(first).toContain('  Dockerfile:1')
    // The script it just rewrote holds the word no more.
    expect(first).not.toContain('scripts.build')

    // Later updates, with something newer or with nothing: one line, and the way to the rest.
    const later = io()
    await applyUpdate(root, plan(), BRAND, flags(), later.io)
    expect(later.said).toEqual([
      'cms: nothing to update',
      'cms: 1 line of this site’s files holds the word cms by itself, and may start the command by its name. `node cms.mjs update --check` shows it.',
    ])
    const newer = io()
    await applyUpdate(root, plan(CORE), BRAND, flags(), newer.io)
    expect(newer.said.filter((line) => line.includes('Dockerfile'))).toEqual([])
    expect(newer.said).toContainEqual(
      expect.stringContaining('`node cms.mjs update --check` shows it.'),
    )
  })

  it('leaves the scripts alone, and says why, where the site has a cms.mjs of its own', async () => {
    await olderSite()
    await writeFile(join(root, 'cms.mjs'), 'console.log("my own tool")\n')
    const { io: on, said } = io()
    await applyUpdate(root, plan(), BRAND, flags(), on)
    expect((await read()).scripts.build).toBe('cms generate && next build')
    expect((await read()).devDependencies).toEqual({ '@otwdesign/cli': '^1.25.0' })
    expect(await text('cms.mjs')).toBe('console.log("my own tool")\n')
    const all = said.join('\n')
    expect(all).toContain(
      'left the scripts in package.json as they are: this site has a cms.mjs of its own',
    )
    expect(all).toContain('this folder has a cms.mjs that is not the launcher this program keeps')
    expect(all).not.toContain('rewrote the script')
    // And the list, asked for, does not send its lines to that file.
    said.length = 0
    await sayMentions(root, on.log, true)
    expect(said[0]).toContain('start it by its path there')
    expect(said[0]).not.toContain('`node cms.mjs …`')
  })
})

describe('cms plugin add and remove', () => {
  const FORUM: UpdatePlan['changes'] = [{ name: '@acme/forum', from: '', to: '1.2.0' }]
  const GONE: UpdatePlan['changes'] = [{ name: '@acme/forum', from: '1.2.0', to: '' }]
  const site = async (plugins: string[] = []) => {
    await newerSite(
      JSON.stringify({
        name: 'site',
        dependencies: Object.fromEntries(plugins.map((name) => [name, '^1.2.0'])),
      }),
    )
    await writeFile(join(root, 'cms.config.json'), `${JSON.stringify({ plugins }, null, 2)}\n`)
  }
  const listed = async () => JSON.parse(await text('cms.config.json')).plugins as string[]

  it('adds: the package, the install, and only then the plugin on the site’s list', async () => {
    await site()
    const { io: on, did, said } = io()
    await applyPlugin(
      root,
      'add',
      plan(FORUM, { warnings: ['forum is new'] }),
      { commit: false },
      on,
    )
    expect(did).toEqual(['owe', 'package.json', 'install', 'cms.config.json', 'generate', 'settle'])
    expect((await read()).dependencies['@acme/forum']).toBe('^1.2.0')
    expect(await listed()).toEqual(['@acme/forum'])
    expect(said).toEqual([
      'cms: forum is new',
      'cms: installing with npm',
      'cms: added @acme/forum 1.2.0. Run `npm run build` and restart, then activate it on the Plugins screen.',
    ])
  })

  it('never lists a plugin whose install failed, and the same command then finishes it', async () => {
    // Listed and not installed, Node would look for it in every folder above the site.
    await site()
    const { io: on, did } = io(failing('E404 @acme/forum'))
    await expect(applyPlugin(root, 'add', plan(FORUM), { commit: false }, on)).rejects.toThrow(
      /E404 @acme\/forum[\s\S]*run the same command again/,
    )
    expect(did).toEqual(['owe', 'package.json'])
    expect(await listed()).toEqual([])
    expect((await read()).dependencies['@acme/forum']).toBe('^1.2.0')
    expect(await installOwed(root)).not.toBeNull()

    // Again, by any command: the owed install is finished and the plugin listed, as the run
    // that was cut short would have done, and said so.
    const again = io()
    expect(await finishOwedInstall(root, again.io)).toEqual({
      kind: 'add',
      plugin: { name: '@acme/forum', to: '1.2.0' },
      commit: false,
    })
    expect(again.did).toEqual(['install', 'cms.config.json', 'generate', 'settle'])
    expect(await listed()).toEqual(['@acme/forum'])
    expect((await read()).dependencies['@acme/forum']).toBe('^1.2.0')
    expect(await installOwed(root)).toBeNull()
    expect(again.said.at(-2)).toBe(
      'cms: added @acme/forum. Run `npm run build` and restart, then activate it on the Plugins screen.',
    )
  })

  it('removes: off the site’s list first, then the package, then the install', async () => {
    await site(['@acme/forum'])
    const { io: on, did, said } = io()
    await applyPlugin(root, 'remove', plan(GONE), { commit: false }, on)
    expect(did).toEqual(['owe', 'cms.config.json', 'package.json', 'install', 'generate', 'settle'])
    expect((await read()).dependencies?.['@acme/forum']).toBeUndefined()
    expect(await listed()).toEqual([])
    expect(said.at(-1)).toBe('cms: removed @acme/forum. Run `npm run build` and restart.')
  })

  it('never leaves a removed plugin listed when the install fails', async () => {
    await site(['@acme/forum'])
    const { io: on } = io(failing('postinstall exited 1'))
    await expect(applyPlugin(root, 'remove', plan(GONE), { commit: false }, on)).rejects.toThrow(
      'postinstall exited 1',
    )
    expect(await listed()).toEqual([])
    expect((await read()).dependencies?.['@acme/forum']).toBeUndefined()
    expect(await installOwed(root)).not.toBeNull()
  })

  it('commits either on a branch of its own, from a clean tree only', async () => {
    await site()
    const dirty = io({ cleanTree: async () => false })
    // As the update's door says it: a stash would lose a plugin this program added and an
    // earlier run left uncommitted (round eight's m4, finding 9).
    await expect(applyPlugin(root, 'add', plan(FORUM), { commit: true }, dirty.io)).rejects.toThrow(
      'Commit or stash your changes first, so this is a commit of its own. If package.json, the lockfile and cms.config.json hold a plugin this program added or removed, commit them yourself: stashing them loses it.',
    )
    expect(dirty.did).toEqual([])
    const clean = io()
    await applyPlugin(root, 'add', plan(FORUM), { commit: true }, clean.io)
    expect(clean.did.slice(-2)).toEqual([
      'commit cms-plugin-add-acme-forum-loyw3v28: Add @acme/forum 1.2.0',
      'settle',
    ])
    expect(clean.said.at(-1)).toBe(
      'cms: committed on cms-plugin-add-acme-forum-loyw3v28. Push it and open a pull request; your host builds it.',
    )
  })

  it('stops before anything is written for a plugin that can’t be added, or for nothing', async () => {
    await site()
    const before = await text('package.json')
    const { io: on, did } = io()
    await expect(
      applyPlugin(root, 'add', plan(FORUM, { blockers: ['needs core 2'] }), { commit: false }, on),
    ).rejects.toThrow('needs core 2')
    await expect(applyPlugin(root, 'add', plan(), { commit: false }, on)).rejects.toThrow(
      'Nothing to add.',
    )
    expect(did).toEqual([])
    expect(await text('package.json')).toBe(before)
    expect(await installOwed(root)).toBeNull()
  })
})
