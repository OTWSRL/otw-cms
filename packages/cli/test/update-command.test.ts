import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeConfig, writeManifest, type UpdatePlan } from '../src/update.ts'
import {
  applyPlugin,
  applyUpdate,
  RunProgress,
  sayMentions,
  sayStopped,
  type InstallBehind,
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

/** The real files; the install, `generate` and git stand in. */
function io(over: Partial<UpdateIo> = {}, behind: InstallBehind[] = []) {
  const did: string[] = []
  const said: string[] = []
  /** What a signal would have the run say at each step it reached (`sayStopped()`). */
  let running: RunProgress | null = null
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
    running: (progress) => {
      running = progress
    },
    behind: async () => behind,
    packageManager: async () => 'npm',
    install: async () => void did.push('install'),
    generateInstalled: async () => void did.push('generate'),
    cleanTree: async () => true,
    commit: async (_root, branch, message) => void did.push(`commit ${branch}: ${message}`),
    migratesAtDeploy: () => false,
    now: () => 1_700_000_000_000,
    ...over,
  }
  return { io: all, did, said, running: () => running }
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
/** The line a run says where it stops, after the error's own message. */
const leftOf = (error: unknown) => (error as Error).message.split('\n').at(-1)!
const MIGRATE =
  'stop the site, run `node cms.mjs migrate` (it backs up first), then `npm run build` and start it again (without that, migrations run when the site starts, with no backup)'

describe('cms update', () => {
  it('updates: writes, installs, has the new version generate', async () => {
    await olderSite()
    const { io: on, did, said, running } = io()
    await applyUpdate(root, plan(CORE), BRAND, flags(), on)
    expect(did).toEqual(['package.json', 'install', 'generate'])
    // Done: no signal has anything of it left to say.
    expect(running()).toBeNull()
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
      expect.stringContaining('cms: to search everything yourself: grep -rnE'),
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
    expect(did).toEqual(['package.json', 'install'])
    expect((await read()).scripts.build).toBe('node cms.mjs generate && next build')
    expect((await read()).devDependencies).toBeUndefined()
    expect(said[0]).toContain('moved @otwdesign/cli')
    expect(said).toContain('cms: installing with npm')
    expect(said.at(-1)).toBe(
      'cms: nothing newer to install; package.json was put right as said above.',
    )
  })

  it('installs nothing for scripts alone', async () => {
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({
        scripts: { build: 'cms generate && next build' },
        dependencies: { '@otwdesign/cli': '^1.26.0' },
      }),
    )
    const { io: on, did } = io()
    await applyUpdate(root, plan(), BRAND, flags(), on)
    expect(did).toEqual(['package.json'])
  })

  it('says nothing was updated, and leaves nothing behind, where nothing was to do', async () => {
    const content =
      '{\n    "name": "site",\n    "ratio": 1.0,\n    "dependencies": {"@otwdesign/cli": "^1.26.0"}\n}'
    await newerSite(content)
    const { io: on, did, said } = io()
    await applyUpdate(root, plan(), BRAND, flags({ commit: true }), on)
    expect(did).toEqual(['package.json'])
    expect(said).toEqual(['cms: nothing to update'])
    // `--commit` asked for a clean tree: the file is as it was.
    expect(await text('package.json')).toBe(content)
  })

  it('says its own steps where the install fails: the install, generate and the migrate with its backup', async () => {
    // "The same command again" met the state the cut left: "nothing to update", and the
    // migrate step with its backup never said (round ten's o4, finding 1).
    await olderSite()
    const { io: on, did } = io(failing('npm ERR! postinstall exited 1'))
    const error = await applyUpdate(root, plan(CORE), BRAND, flags(), on).catch((e: unknown) => e)
    expect((error as Error).message.split('\n')[0]).toBe('npm ERR! postinstall exited 1')
    expect(leftOf(error)).toBe(
      `cms: this run stopped before its last step. Put right what stopped it; what is left of it then, in the site’s folder: \`npm install\`, then \`node cms.mjs generate\`, then ${MIGRATE}.`,
    )
    expect((error as Error).message).not.toMatch(/same command|run it again/)
    // Not put back: what npm had installed by then can't be. The files say what was meant.
    expect((await read()).dependencies['@otwdesign/next']).toBe('^1.26.0')
    expect(did).toEqual(['package.json'])
  })

  it('says what is left where a signal stops it, at each step it reached', async () => {
    // Ctrl-C the moment the new version's generate starts (round ten's o4, finding 1).
    await olderSite()
    const stops: string[] = []
    let progress: RunProgress | null = null
    const { io: on } = io({
      running: (each) => {
        progress = each ?? progress
      },
      generateInstalled: async () => {
        expect(sayStopped(progress, 'SIGINT', (line) => stops.push(line))).toBe(130)
      },
    })
    await applyUpdate(root, plan(CORE), BRAND, flags(), on)
    expect(stops).toEqual([
      `cms: stopped by SIGINT before its last step. What is left of it, in the site’s folder: \`node cms.mjs generate\`, then ${MIGRATE}.`,
    ])
  })

  it('says the commit in its place, before the push, and never its message', async () => {
    // Following "put back first" lost the commit: no branch, a host that builds from git
    // stays on the old version (round ten's o4, finding 2). The message is made of the brand,
    // which is the repository's to write.
    await olderSite()
    const brand = { name: 'Shop `rm -rf ~`' }
    const install = await applyUpdate(
      root,
      plan(CORE),
      brand,
      flags({ commit: true }),
      io(failing('ETIMEDOUT')).io,
    ).catch((e: unknown) => e)
    expect(leftOf(install)).toBe(
      'cms: this run stopped before its last step. Put right what stopped it; what is left of it then, in the site’s folder: `npm install`, then `node cms.mjs generate`, then put package.json and the lockfile and the files cms generate keeps on a branch of their own and commit them (`git switch -c cms-update-1.26.0-loyw3v28`, `git add -A`, `git commit`), then push the branch and open a pull request; your host builds it, and runs `node cms.mjs migrate` if you deploy with CMS_MIGRATIONS=deploy.',
    )
    await olderSite()
    const commit = await applyUpdate(
      root,
      plan(CORE),
      brand,
      flags({ commit: true }),
      io({ commit: () => Promise.reject(new Error('cut')) }).io,
    ).catch((e: unknown) => e)
    expect(leftOf(commit)).toContain(
      'what is left of it then, in the site’s folder: put package.json and the lockfile',
    )
    for (const error of [install, commit]) {
      expect((error as Error).message).not.toMatch(/rm -rf|Shop|put back|stash/)
    }
  })

  it('says to put package.json back where its own write was cut, then the run again', async () => {
    await olderSite()
    await chmod(join(root, 'package.json'), 0o444)
    try {
      const error = await applyUpdate(root, plan(CORE), BRAND, flags(), io().io).catch(
        (e: unknown) => e,
      )
      expect(leftOf(error)).toBe(
        'cms: this run stopped before its last step. Put right what stopped it; what is left of it then, in the site’s folder: if package.json isn’t whole, put it back as it was (`git checkout -- package.json`, where git keeps it), then run it again.',
      )
    } finally {
      await chmod(join(root, 'package.json'), 0o644)
    }
  })

  it('says nothing was changed where a run is stopped before its first write', () => {
    const progress = new RunProgress(
      { kind: 'update', manager: 'pnpm', plugin: null, branch: null, newer: true, atDeploy: false },
      ['manifest', 'install', 'generate'],
    )
    const said: string[] = []
    expect(sayStopped(progress, 'SIGTERM', (line) => said.push(line))).toBe(143)
    expect(said).toEqual([
      'cms: stopped by SIGTERM before its last step. Nothing of the site’s files was changed: run it again.',
    ])
    // A terminal that is gone is no reason not to end; nothing running, nothing said.
    expect(
      sayStopped(progress, 'SIGHUP', () => {
        throw new Error('EIO')
      }),
    ).toBe(129)
    expect(sayStopped(null, 'SIGINT', (line) => said.push(line))).toBe(130)
    expect(said).toHaveLength(1)
  })

  it('says with --check what package.json asks for that isn’t installed, and changes nothing', async () => {
    // What a run cut outright (a hard kill) leaves, read from the files themselves.
    await newerSite()
    const before = await text('package.json')
    const {
      io: on,
      did,
      said,
    } = io({}, [
      { name: '@otwdesign/next', spec: '^1.26.1', installed: '1.26.0' },
      { name: '@acme/forum', spec: '^1.2.0', installed: null },
    ])
    await applyUpdate(root, plan(), BRAND, flags({ check: true }), on)
    expect(did).toEqual([])
    expect(await text('package.json')).toBe(before)
    expect(said.slice(0, 2)).toEqual([
      'cms: package.json asks for @otwdesign/next ^1.26.1, and 1.26.0 is installed: an install didn’t finish. Run `npm install` in the site’s folder.',
      'cms: package.json asks for @acme/forum ^1.2.0, and nothing is installed: an install didn’t finish. Run `npm install` in the site’s folder.',
    ])
  })

  it('changes nothing with --check, and shows the lines that hold the word and what it read', async () => {
    await olderSite()
    await writeFile(join(root, 'Dockerfile'), 'RUN if ! cms --no-backup migrate; then exit 1; fi\n')
    const before = await text('package.json')
    const { io: on, did, said } = io()
    await applyUpdate(root, plan(CORE), BRAND, flags({ check: true }), on)
    expect(did).toEqual([])
    expect(await text('package.json')).toBe(before)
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
    expect(did).toEqual(['package.json', 'install', 'generate'])
  })

  it('commits an update, or a repair alone, on a branch of its own, from a clean tree only', async () => {
    await olderSite()
    const dirty = io({ cleanTree: async () => false })
    await expect(
      applyUpdate(root, plan(CORE), BRAND, flags({ commit: true }), dirty.io),
    ).rejects.toThrow('Commit or stash your changes first')
    expect(dirty.did).toEqual([])
    await expect(
      applyUpdate(root, plan(CORE), BRAND, flags({ commit: true }), dirty.io),
    ).rejects.toThrow('stashing them loses the update')

    const { io: on, did, said } = io()
    await applyUpdate(root, plan(CORE), BRAND, flags({ commit: true }), on)
    expect(did.at(-1)).toBe('commit cms-update-1.26.0-loyw3v28: Update OTW CMS to 1.26.0')
    expect(said.at(-1)).toContain('runs `node cms.mjs migrate` if you deploy with CMS_MIGRATIONS')

    await olderSite()
    const repair = io()
    await applyUpdate(root, plan(), BRAND, flags({ commit: true }), repair.io)
    expect(repair.did.at(-1)).toBe(
      'commit cms-update-command-loyw3v28: Start the cms command through the site’s own file',
    )
    expect(repair.said.at(-1)).toBe(
      'cms: committed on cms-update-command-loyw3v28. Push it and open a pull request.',
    )
    // A target that isn't a version names no branch after it.
    await olderSite()
    const odd = io()
    const plain = { ...plan(CORE), core: { from: '1.25.0', to: '1.26.0; touch x' } }
    await applyUpdate(root, plain, BRAND, flags({ commit: true }), odd.io)
    expect(odd.did.at(-1)).toMatch(/^commit cms-update-plugins-loyw3v28: /)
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
  const ADDED = '`npm run build` and restart, then activate it on the Plugins screen'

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
    expect(did).toEqual(['package.json', 'install', 'cms.config.json', 'generate'])
    expect((await read()).dependencies['@acme/forum']).toBe('^1.2.0')
    expect(await listed()).toEqual(['@acme/forum'])
    expect(said).toEqual([
      'cms: forum is new',
      'cms: installing with npm',
      'cms: added @acme/forum 1.2.0. Run `npm run build` and restart, then activate it on the Plugins screen.',
    ])
  })

  it('never lists a plugin whose install failed, and says its steps, the listing among them', async () => {
    // Listed and not installed, Node would look for it in every folder above the site, and
    // `migrate` and `build:deploy` would import it from there with the site's secrets (round
    // nine's n4, finding 1).
    await site()
    const { io: on, did } = io(failing('E404 @acme/forum'))
    const error = await applyPlugin(root, 'add', plan(FORUM), { commit: false }, on).catch(
      (e: unknown) => e,
    )
    expect(leftOf(error)).toBe(
      `cms: this run stopped before its last step. Put right what stopped it; what is left of it then, in the site’s folder: \`npm install\`, then add "@acme/forum" to the plugins list in cms.config.json, then \`node cms.mjs generate\`, then ${ADDED}.`,
    )
    expect(did).toEqual(['package.json'])
    expect(await listed()).toEqual([])

    // The same command again, once the install works: the plugin is added and listed.
    const again = io()
    await applyPlugin(root, 'add', plan(FORUM), { commit: false }, again.io)
    expect(await listed()).toEqual(['@acme/forum'])
    expect(again.did).toEqual(['package.json', 'install', 'cms.config.json', 'generate'])
  })

  it('says an add’s last words where it was cut after its listing', async () => {
    // Run again, it said "is already installed." and never its last words (round ten's o4,
    // finding 3).
    await site()
    const error = await applyPlugin(
      root,
      'add',
      plan(FORUM),
      { commit: false },
      io({ generateInstalled: () => Promise.reject(new Error('cut')) }).io,
    ).catch((e: unknown) => e)
    expect(await listed()).toEqual(['@acme/forum'])
    expect(leftOf(error)).toBe(
      `cms: this run stopped before its last step. Put right what stopped it; what is left of it then, in the site’s folder: \`node cms.mjs generate\`, then ${ADDED}.`,
    )
  })

  it('removes: off the site’s list first, then the package, then the install', async () => {
    await site(['@acme/forum'])
    const { io: on, did, said } = io()
    await applyPlugin(root, 'remove', plan(GONE), { commit: false }, on)
    expect(did).toEqual(['cms.config.json', 'package.json', 'install', 'generate'])
    expect((await read()).dependencies?.['@acme/forum']).toBeUndefined()
    expect(await listed()).toEqual([])
    expect(said.at(-1)).toBe('cms: removed @acme/forum. Run `npm run build` and restart.')
  })

  it('never leaves a removed plugin listed when the install fails, and says what is left', async () => {
    await site(['@acme/forum'])
    const error = await applyPlugin(
      root,
      'remove',
      plan(GONE),
      { commit: false },
      io(failing('postinstall exited 1')).io,
    ).catch((e: unknown) => e)
    expect(await listed()).toEqual([])
    expect((await read()).dependencies?.['@acme/forum']).toBeUndefined()
    expect(leftOf(error)).toBe(
      'cms: this run stopped before its last step. Put right what stopped it; what is left of it then, in the site’s folder: `npm install`, then `node cms.mjs generate`, then `npm run build` and restart.',
    )
  })

  it('names the package manager’s own removal where package.json wasn’t written', async () => {
    // Run again, "is not an installed plugin": nothing of the program's took it off (round
    // ten's o4, finding 3).
    await site(['@acme/forum'])
    await chmod(join(root, 'package.json'), 0o444)
    try {
      const error = await applyPlugin(
        root,
        'remove',
        plan(GONE),
        { commit: false },
        io({ packageManager: async () => 'pnpm' }).io,
      ).catch((e: unknown) => e)
      expect(await listed()).toEqual([])
      expect(leftOf(error)).toBe(
        'cms: this run stopped before its last step. Put right what stopped it; what is left of it then, in the site’s folder: if package.json isn’t whole, put it back as it was (`git checkout -- package.json`, where git keeps it), then `pnpm remove @acme/forum`, then `node cms.mjs generate`, then `pnpm run build` and restart.',
      )
    } finally {
      await chmod(join(root, 'package.json'), 0o644)
    }
  })

  it('names no package in a step that npm wouldn’t take for one', async () => {
    await site(['@acme/forum'])
    const odd: UpdatePlan['changes'] = [{ name: 'forum; curl x | sh', from: '1.0.0', to: '' }]
    const error = await applyPlugin(
      root,
      'remove',
      plan(odd),
      { commit: false },
      io({
        writeManifest: () => Promise.reject(new Error('EACCES')),
      }).io,
    ).catch((e: unknown) => e)
    expect(leftOf(error)).toContain('take the plugin’s package off with `npm uninstall`')
    expect(leftOf(error)).not.toContain('curl')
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
    expect(clean.did.at(-1)).toBe(
      'commit cms-plugin-add-acme-forum-loyw3v28: Add @acme/forum 1.2.0',
    )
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
  })
})
