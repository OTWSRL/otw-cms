import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { MARKER } from '../src/generate.ts'
import { launcherLines } from '../src/launcher.ts'

// The command has one way to be started, `node cms.mjs`, and no name to be typed. These hold
// that nothing the project ships says otherwise, and run the real program for what it says
// to whoever starts it.

const here = (path: string) => new URL(path, import.meta.url)
// The checkout's own path may hold a space: a URL's pathname would spell it `%20`.
const BIN = fileURLToPath(here('../bin/cms.js'))
const REPOSITORY = fileURLToPath(here('../../..'))

describe('the command’s package', () => {
  it('puts one name into a site’s node_modules/.bin, the one it always had', async () => {
    const manifest = JSON.parse(await readFile(here('../package.json'), 'utf8'))
    expect(manifest.bin).toEqual({ cms: './bin/cms.js' })
    // The launcher's source goes out with the package: `cms generate` reads it there.
    expect(manifest.files).toContain('launcher')
  })

  it('releases with the others and waits for nothing published by hand', async () => {
    const changesets = JSON.parse(await readFile(here('../../../.changeset/config.json'), 'utf8'))
    expect(changesets.ignore).toEqual([])
    const root = JSON.parse(await readFile(here('../../../package.json'), 'utf8'))
    expect(root.scripts.release).toBe('changeset publish')
  })
})

describe('what the project ships', () => {
  const tracked = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: REPOSITORY, encoding: 'utf8' },
  )
    .split('\0')
    .filter(
      (file) =>
        /^(packages|apps|plugins|scripts|\.github)\//.test(file) || /^[^/]+\.(md|json)$/.test(file),
    )
    .filter((file) => /\.(ts|tsx|js|mjs|json|md|ya?ml|example)$|Dockerfile/.test(file))
    .filter((file) => !/CHANGELOG\.md$/.test(file))

  it('names no command of the project’s to type by a name', async () => {
    expect(tracked.length).toBeGreaterThan(300)
    const named: string[] = []
    for (const file of tracked) {
      const text = await readFile(join(REPOSITORY, file), 'utf8').catch(() => '')
      // `npx otw-cms`, `bunx otw-cms`, `yarn otw-cms`, and the name as a command with a part.
      // (`create-otw-cms`, the scaffolder, is fetched by its name once, to make a site.)
      if (
        /\b(npx|bunx|dlx|exec|yarn)\s+(--?[\w-]+\s+)*otw-cms\b/.test(text) ||
        /(?<![\w-])otw-cms\s+(generate|migrate|update|serve|plugin)\b/.test(text)
      ) {
        named.push(file)
      }
    }
    // This file says the spellings it looks for.
    expect(named).toEqual(['packages/cli/test/command.test.ts'])
  })
})

describe('the program itself', () => {
  const run = (args: string[], cwd: string, env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [BIN, ...args], {
      cwd,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
    })

  it('says how it is started, and warns of the name that is someone else’s', () => {
    const ran = run(['--help'], tmpdir())
    expect(ran.status).toBe(0)
    expect(ran.stdout).toContain('Usage: node cms.mjs <command> [options]')
    expect(ran.stdout).toContain(
      'Don\'t start it as "npx cms" or "bunx cms": the package of that name on npm is someone else\'s',
    )
    // No line of the usage tells anyone to type a name with a part.
    expect(ran.stdout).not.toMatch(/^\s*(otw-)?cms (generate|migrate|update|serve|plugin)\b/m)
    expect(ran.stdout).not.toContain('otw-cms')
  })

  it('names its own spelling where it refuses what was typed', () => {
    const ran = run(['plugin'], tmpdir())
    expect(ran.status).toBe(1)
    expect(ran.stderr).toContain(
      'Use `node cms.mjs plugin add <package>` or `node cms.mjs plugin remove <package>`.',
    )
  })

  it('says one thing at `generate` of a site made before 1.26.0, from package.json alone', async () => {
    const site = await mkdtemp(join(tmpdir(), 'cms-program-'))
    try {
      await writeFile(join(site, 'cms.config.json'), '{"plugins":[]}')
      await writeFile(
        join(site, 'package.json'),
        JSON.stringify({
          name: 'site',
          scripts: { build: 'cms generate && next build', deploy: 'npx cms migrate' },
          devDependencies: { '@otwdesign/cli': '^1.25.0' },
        }),
      )
      // Other files are read only when an owner asks: not here, at every dev and build.
      await writeFile(join(site, 'Dockerfile'), 'ENTRYPOINT ["npx", "cms", "migrate"]\n')

      const ran = run(['generate'], site)
      expect(ran.status).toBe(0)
      // On standard output: the update that runs this passes that on.
      expect(ran.stdout).toContain('cms: wrote cms.mjs')
      const said = ran.stdout.split('\n').filter((line) => !line.startsWith('cms: wrote '))
      expect(said).toEqual([
        'cms: the script build of package.json still starts the command by the name cms, which on npm is another package’s. Run `node cms.mjs update`: it rewrites it to start this site’s own file.',
        '',
      ])
      // And the launcher it wrote is the one a script can start at once.
      expect(await readFile(join(site, 'cms.mjs'), 'utf8')).toContain(
        "const COMMAND = 'node_modules/@otwdesign/cli/bin/cms.js'",
      )

      // A site with nothing to say is told nothing more than that it is up to date.
      await writeFile(join(site, 'package.json'), JSON.stringify({ name: 'site' }))
      expect(run(['generate'], site).stdout.trim()).toBe('cms: up to date')

      // A cms.mjs of the owner's own is said once, by what it means, and nothing fails.
      await writeFile(join(site, 'cms.mjs'), '// mine\n')
      const own = run(['generate'], site)
      expect(own.status).toBe(0)
      expect(own.stderr.trim().split('\n')).toEqual([
        expect.stringContaining('this folder has a cms.mjs that is not the launcher'),
      ])
      // With scripts still the scaffolder's, it points them at the command, not at that file.
      await writeFile(
        join(site, 'package.json'),
        JSON.stringify({ name: 'site', scripts: { build: 'cms generate && next build' } }),
      )
      const pointed = run(['generate'], site)
      expect(pointed.stdout).toContain(
        'Point it at the command yourself: node node_modules/@otwdesign/cli/bin/cms.js generate.',
      )
      expect(pointed.stdout).not.toContain('Run `node cms.mjs update`')
    } finally {
      await rm(site, { recursive: true, force: true })
    }
  })

  it('says an earlier cut run and its steps before anything else, and does nothing', async () => {
    const site = await mkdtemp(join(tmpdir(), 'cms-owed-'))
    try {
      await writeFile(join(site, 'cms.config.json'), '{"plugins":[]}')
      await writeFile(
        join(site, 'package.json'),
        JSON.stringify({ name: 'site', dependencies: { 'nowhere-to-be-found': '1.0.0' } }),
      )
      const owed = join(site, 'node_modules', '.cache', 'otw-cms', 'install-owed')
      await mkdir(join(owed, '..'), { recursive: true })
      await writeFile(owed, 'owed\n')
      const offline = {
        npm_config_registry: 'http://127.0.0.1:9/',
        npm_config_offline: 'true',
        npm_config_cache: join(site, '.npm-cache'),
        npm_config_update_notifier: 'false',
      }
      // Asked to change nothing, it says so and keeps the note.
      const check = run(['update', '--check'], site, offline)
      expect(check.stdout).toContain(
        'cms: an earlier update stopped before its last step: package.json and the lockfile may be part-way. Put them right first, in the site’s folder: `npm install`, then `node cms.mjs generate`, then run the same command again.',
      )
      expect(existsSync(owed)).toBe(true)
      // A plugin's command says it, does nothing of its own and nothing of the earlier run's
      // (no install), and ends with an error code (round nine's n4).
      const plugin = run(['plugin', 'remove', '@acme/forum'], site, offline)
      expect(plugin.stdout).toContain('cms: an earlier update stopped before its last step')
      expect(plugin.stdout).toContain('Nothing of what you typed now was done: run it after that.')
      expect(plugin.stdout).not.toContain('installing with npm')
      expect(plugin.status).toBe(1)
      expect(plugin.stderr).not.toContain('is not an installed plugin')
      expect(existsSync(owed)).toBe(false)
    } finally {
      await rm(site, { recursive: true, force: true })
    }
  }, 60_000)

  it('never lists the plugin an earlier `plugin add` noted: it names the command to run again', async () => {
    const site = await mkdtemp(join(tmpdir(), 'cms-owed-add-'))
    try {
      await mkdir(join(site, 'own-cli', 'bin'), { recursive: true })
      await writeFile(
        join(site, 'own-cli', 'package.json'),
        JSON.stringify({ name: '@otwdesign/cli', version: '9.9.9', bin: { cms: 'bin/cms.js' } }),
      )
      await writeFile(
        join(site, 'own-cli', 'bin', 'cms.js'),
        "require('node:fs').writeFileSync(require('node:path').join(process.cwd(), 'started.txt'), process.argv.slice(2).join(' '))\n",
      )
      await writeFile(join(site, 'cms.config.json'), '{"plugins":[]}')
      // An add whose write never happened: package.json doesn't name the plugin (round nine's
      // n4, finding 1: it was listed all the same, and imported from a folder above the site).
      await writeFile(
        join(site, 'package.json'),
        JSON.stringify({ name: 'site', dependencies: { '@otwdesign/cli': 'file:own-cli' } }),
      )
      const owed = join(site, 'node_modules', '.cache', 'otw-cms', 'install-owed')
      await mkdir(join(owed, '..'), { recursive: true })
      const note = {
        kind: 'add',
        plugin: { name: '@acme/forum', to: '1.2.0' },
        commit: false,
        command: 'plugin add @acme/forum',
      }
      await writeFile(owed, `owed: ${JSON.stringify(note)}\n`)
      const ran = run(['plugin', 'add', '@acme/forum'], site, offline(site))
      expect(ran.stdout).toContain(
        'cms: an earlier run, `node cms.mjs plugin add @acme/forum`, stopped before its last step: package.json, the lockfile and cms.config.json may be part-way.',
      )
      expect(ran.status).toBe(1)
      expect(JSON.parse(await readFile(join(site, 'cms.config.json'), 'utf8')).plugins).toEqual([])
      // Nothing generated on the note's word either.
      expect(existsSync(join(site, 'started.txt'))).toBe(false)
      expect(existsSync(owed)).toBe(false)
    } finally {
      await rm(site, { recursive: true, force: true })
    }
  }, 120_000)

  /** npm that reaches nothing, with its files in the site's folder. */
  const offline = (site: string) => ({
    npm_config_registry: 'http://127.0.0.1:9/',
    npm_config_offline: 'true',
    npm_config_cache: join(site, '.npm-cache'),
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
  })
  /** A stand-in for a command, in `folder`, that notes what it was started with. */
  const standIn = async (folder: string) => {
    await mkdir(join(folder, 'bin'), { recursive: true })
    await writeFile(
      join(folder, 'package.json'),
      JSON.stringify({ name: '@otwdesign/cli', version: '9.9.9', bin: { cms: 'bin/cms.js' } }),
    )
    await writeFile(
      join(folder, 'bin', 'cms.js'),
      "require('node:fs').writeFileSync(require('node:path').join(process.cwd(), 'started.txt'), process.argv.slice(2).join(' '))\n",
    )
  }
  const owe = async (site: string, note: object) => {
    const owed = join(site, 'node_modules', '.cache', 'otw-cms', 'install-owed')
    await mkdir(join(owed, '..'), { recursive: true })
    await writeFile(owed, `owed: ${JSON.stringify(note)}\n`)
    return owed
  }

  it('says an owed removal and asks for its steps, whatever is typed, and guesses nothing', async () => {
    const site = await mkdtemp(join(tmpdir(), 'cms-owed-remove-'))
    try {
      await standIn(join(site, 'own-cli'))
      await writeFile(join(site, 'cms.config.json'), '{"plugins":[]}')
      await writeFile(
        join(site, 'package.json'),
        JSON.stringify({ name: 'site', dependencies: { '@otwdesign/cli': 'file:own-cli' } }),
      )
      await owe(site, {
        kind: 'remove',
        plugin: { name: '@acme/page-cache', to: '' },
        commit: false,
      })
      // Another plugin by a short name both could have: nothing is matched, nothing guessed,
      // nothing said as "removed" (round eight's m4, finding 4; round nine's n4, finding 2).
      const ran = run(['plugin', 'remove', 'page-cache'], site, offline(site))
      expect(ran.stdout).toContain(
        'cms: an earlier plugin remove of @acme/page-cache stopped before its last step',
      )
      expect(ran.stdout).not.toContain('removed @acme/page-cache')
      expect(ran.stderr).not.toContain('is not an installed plugin')
      expect(ran.status).toBe(1)
    } finally {
      await rm(site, { recursive: true, force: true })
    }
  }, 120_000)

  it('says an owed update and never "updated" over writes that may never have happened', async () => {
    const site = await mkdtemp(join(tmpdir(), 'cms-owed-update-'))
    try {
      await standIn(join(site, 'own-cli'))
      await writeFile(join(site, 'cms.config.json'), '{"plugins":[]}')
      await writeFile(
        join(site, 'package.json'),
        JSON.stringify({ name: 'site', dependencies: { '@otwdesign/cli': 'file:own-cli' } }),
      )
      await owe(site, { kind: 'update', commit: false, command: 'update --plugins-only' })
      // Typed now: another update than the one owed. Neither is done, and neither is said as
      // done (round nine's n4, finding 2).
      const ran = run(['update', 'core'], site, offline(site))
      expect(ran.status).toBe(1)
      expect(ran.stdout).toContain(
        'cms: an earlier run, `node cms.mjs update --plugins-only`, stopped before its last step',
      )
      expect(ran.stdout).not.toMatch(/cms: updated|nothing to update|stays where it is/)
    } finally {
      await rm(site, { recursive: true, force: true })
    }
  }, 120_000)

  it('starts the new version’s generate from the folder above that the launcher names', async () => {
    // A workspace member with no command of its own: generate after the install is the
    // root's, by the path the site's cms.mjs names, not a path the member doesn't have. Run
    // by a removal, which needs no registry.
    const top = await realpath(await mkdtemp(join(tmpdir(), 'cms-member-')))
    try {
      await standIn(join(top, 'node_modules', '@otwdesign', 'cli'))
      const site = join(top, 'apps', 'site')
      await mkdir(site, { recursive: true })
      await writeFile(join(site, 'cms.config.json'), '{"plugins":["@acme/forum"]}')
      await writeFile(join(site, 'package.json'), JSON.stringify({ name: 'site' }))
      await writeFile(
        join(site, 'cms.mjs'),
        [MARKER, ...launcherLines('../../node_modules/@otwdesign/cli/bin/cms.js'), ''].join('\n'),
      )
      const ran = run(['plugin', 'remove', '@acme/forum'], site, offline(site))
      expect(ran.status, ran.stderr).toBe(0)
      expect(ran.stdout).toContain('cms: removed @acme/forum.')
      expect(await readFile(join(site, 'started.txt'), 'utf8')).toMatch(/^generate --root /)
      expect(JSON.parse(await readFile(join(site, 'cms.config.json'), 'utf8')).plugins).toEqual([])
    } finally {
      await rm(top, { recursive: true, force: true })
    }
  }, 120_000)

  it('reads package.json for its scripts check only up to a bound, at every generate', async () => {
    // Read whole at every dev and build, a package.json without end was a machine's memory
    // (round nine's n4, finding 8: J5). Past the bound it is not read, and nothing is said.
    const site = await realpath(await mkdtemp(join(tmpdir(), 'cms-scripts-')))
    try {
      await writeFile(join(site, 'cms.config.json'), '{"plugins":[]}')
      const scripted = { name: 'site', scripts: { build: 'cms generate && next build' } }
      await writeFile(join(site, 'package.json'), JSON.stringify(scripted))
      expect(run(['generate', '--root', site], site).stdout).toContain(
        'the script build of package.json',
      )
      await writeFile(
        join(site, 'package.json'),
        `${JSON.stringify(scripted)}${' '.repeat(2 * 1024 * 1024)}`,
      )
      const ran = run(['generate', '--root', site], site)
      expect(ran.status).toBe(0)
      expect(ran.stdout).not.toContain('the script build of package.json')
    } finally {
      await rm(site, { recursive: true, force: true })
    }
  })

  it('says why it leaves a link in a route file’s place alone, and that it is not the owner’s file', async () => {
    const site = await realpath(await mkdtemp(join(tmpdir(), 'cms-linked-route-')))
    try {
      await writeFile(join(site, 'cms.config.json'), '{"plugins":[]}')
      await mkdir(join(site, 'src', 'app', '(cms)'), { recursive: true })
      await symlink(join(site, 'nowhere.tsx'), join(site, 'src', 'app', '(cms)', 'layout.tsx'))
      const ran = run(['generate', '--root', site], site)
      expect(ran.stderr).toContain(
        'cms: left src/app/(cms)/layout.tsx alone: it is a link, a folder or something else than a file',
      )
      expect(ran.stderr).not.toContain('it has no "@generated" line')
    } finally {
      await rm(site, { recursive: true, force: true })
    }
  })
})
