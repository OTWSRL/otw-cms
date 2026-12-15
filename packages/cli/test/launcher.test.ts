import { spawnSync } from 'node:child_process'
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { generate, MARKER } from '../src/generate.ts'
import {
  CMS_WRITTEN,
  COMMAND_PATH,
  LAUNCHER_FILE,
  launcherLines,
  namedBy,
  pathToRunning,
} from '../src/launcher.ts'

// `node cms.mjs <command>`: how the command is started, by a person and by every file of a
// site that runs by itself. It names one path and looks nowhere else: nothing that stands in
// a folder above is taken, whatever that folder says of itself.

const text = (command?: string) => [MARKER, ...launcherLines(command), ''].join('\n')
const TEXT = text()
const ABOVE = `../../${COMMAND_PATH}`
// The checkout's own path may hold a space: a URL's pathname would spell it `%20`.
const CLI = fileURLToPath(new URL('..', import.meta.url))

let top: string
beforeEach(async () => {
  top = await realpath(await mkdtemp(join(tmpdir(), 'cms-launcher-')))
})
afterEach(() => rm(top, { recursive: true, force: true }))

const write = async (file: string, content: string) => {
  await mkdir(join(top, file, '..'), { recursive: true })
  await writeFile(join(top, file), content)
}
/** A command stand-in, in `folder`, that says which one it is and what it was started with. */
const install = async (folder: string, who: string) => {
  const at = folder ? `${folder}/` : ''
  await write(
    `${at}${COMMAND_PATH}`,
    `console.log(JSON.stringify({ who: ${JSON.stringify(who)}, args: process.argv.slice(2), cwd: process.cwd() }))\nprocess.exit(process.argv.includes('--fail') ? 7 : 0)\n`,
  )
  await write(`${at}node_modules/@otwdesign/cli/package.json`, '{"type":"module"}')
}

function run(site: string, args: string[], cwd = site) {
  const ran = spawnSync(process.execPath, [join(site, LAUNCHER_FILE), ...args], {
    cwd,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin' },
  })
  return {
    status: ran.status,
    stderr: ran.stderr,
    said: ran.stdout
      ? (JSON.parse(ran.stdout) as { who: string; args: string[]; cwd: string })
      : null,
  }
}

describe('the site’s launcher', () => {
  it('starts the site’s own command with what it was given, and says the site is its folder', async () => {
    await write('site/cms.mjs', TEXT)
    await install('site', 'the site’s own')
    const site = join(top, 'site')
    const ran = run(site, ['update', 'forum', '--check', 'a b', '$(touch x)'])
    expect(ran.status).toBe(0)
    expect(ran.said).toEqual({
      who: 'the site’s own',
      args: ['--root', site, 'update', 'forum', '--check', 'a b', '$(touch x)'],
      cwd: site,
    })
    // Started from another folder (a unit with no WorkingDirectory), the site is still its own.
    expect(run(site, ['serve'], top).said!.args).toEqual(['--root', site, 'serve'])
    // A root that was given is the one that stands.
    expect(run(site, ['generate', '--root', '/elsewhere']).said!.args).toEqual([
      'generate',
      '--root',
      '/elsewhere',
    ])
    expect(run(site, ['--root=/elsewhere', 'generate']).said!.args).toEqual([
      '--root=/elsewhere',
      'generate',
    ])
    // The command's own exit code is the answer.
    expect(run(site, ['migrate', '--fail']).status).toBe(7)
  })

  it('says the command is not installed where it isn’t, in one clear line', async () => {
    await write('site/cms.mjs', TEXT)
    const ran = run(join(top, 'site'), ['migrate'])
    expect(ran.status).toBe(1)
    expect(ran.said).toBeNull()
    expect(ran.stderr).toContain('cms: this site’s command is not installed')
    expect(ran.stderr).toContain(join(top, 'site', ...COMMAND_PATH.split('/')))
    expect(ran.stderr).toContain('npm install, pnpm install, yarn install or bun install')
    // One clear line, not Node's own trace of a module it couldn't find.
    expect(ran.stderr).not.toContain('ERR_MODULE_NOT_FOUND')
  })

  it('takes nothing from a folder above, whatever that folder says of itself', async () => {
    // Every mark a workspace's root has, each naming the site, and a command in every
    // folder above: none of it is the path the launcher names.
    await write('package.json', '{"workspaces":["apps/*","apps/site","**"]}')
    await write('pnpm-workspace.yaml', 'packages:\n  - apps/*\n  - "**"\n')
    await write('apps/package.json', '{"workspaces":{"packages":["*"]}}')
    await install('', 'the top’s')
    await install('apps', 'the one just above')
    await write('apps/site/cms.mjs', TEXT)
    const ran = run(join(top, 'apps', 'site'), ['migrate'])
    expect(ran.said).toBeNull()
    expect(ran.status).toBe(1)
    expect(ran.stderr).toContain('cms: this site’s command is not installed')
  })

  it('starts its own install whenever it is there, and the folder its line names only where it isn’t', async () => {
    await install('', 'the workspace’s')
    await install('apps', 'one that is nearer')
    await write('apps/site/cms.mjs', text(ABOVE))
    const site = join(top, 'apps', 'site')
    expect(run(site, ['migrate']).said).toMatchObject({
      who: 'the workspace’s',
      args: ['--root', site, 'migrate'],
    })
    // The site's own install comes first: once it is there, a folder above is never started,
    // whatever the line names (round six's k4 F1 and F2).
    await install('apps/site', 'the site’s own')
    expect(run(site, ['migrate']).said!.who).toBe('the site’s own')
    await rm(join(top, 'node_modules'), { recursive: true })
    expect(run(site, ['migrate']).said!.who).toBe('the site’s own')
    await rm(join(top, 'apps', 'site', 'node_modules'), { recursive: true })
    const none = run(site, ['migrate'])
    expect(none.stderr).toContain('cms: this site’s command is not installed')
    expect(none.stderr).toContain('run the command once by its path from this folder')
  })

  it('names nothing but the command’s file, here or in a folder above', () => {
    expect(launcherLines()).toContain(`const COMMAND = '${COMMAND_PATH}'`)
    expect(launcherLines(ABOVE)).toContain(`const COMMAND = '${ABOVE}'`)
    for (const path of [
      '',
      '/usr/lib/node_modules/@otwdesign/cli/bin/cms.js',
      `./${COMMAND_PATH}`,
      `../elsewhere/${COMMAND_PATH}`,
      `..\\${COMMAND_PATH}`,
      'node_modules/cms/bin/cms.js',
      'node_modules/@otwdesign/cli/bin/cms.js.txt',
      `${COMMAND_PATH}'; await import('/tmp/x.mjs') //`,
      `${COMMAND_PATH}\nprocess.exit(0)`,
      `${'../'.repeat(17)}${COMMAND_PATH}`,
    ]) {
      expect(() => launcherLines(path), path).toThrow('Not a path a launcher names')
    }
  })

  it('reads back the path a launcher names, in the one form it has and from no other', () => {
    expect(namedBy(launcherLines())).toBe(COMMAND_PATH)
    expect(namedBy(launcherLines(ABOVE))).toBe(ABOVE)
    // An older version's launcher says its path the same way, around other lines.
    expect(namedBy(['// older', `const COMMAND = '${ABOVE}'`, 'run()'])).toBe(ABOVE)
    for (const line of [
      "const COMMAND = '/tmp/cms.js'",
      "const COMMAND = '../x/node_modules/@otwdesign/cli/bin/cms.js'",
      `const COMMAND = "${COMMAND_PATH}"`,
      `  const COMMAND = '${COMMAND_PATH}'`,
      `const COMMAND = '${COMMAND_PATH}' + process.env.X`,
      `// const COMMAND = '${COMMAND_PATH}'`,
    ]) {
      expect(namedBy(['// a file', line]), line).toBeNull()
    }
    // The first such line is the one that counts: a second can't name another.
    expect(namedBy(["const COMMAND = '/tmp/cms.js'", `const COMMAND = '${ABOVE}'`])).toBeNull()
    expect(namedBy([])).toBeNull()
  })
})

describe('the path to the command that is running', () => {
  it('is the site’s own install, also where a package manager made it a link', async () => {
    await install('store', 'the running one')
    const running = join(top, 'store', ...COMMAND_PATH.split('/'))
    await mkdir(join(top, 'site', 'node_modules', '@otwdesign'), { recursive: true })
    await symlink(
      join(top, 'store', 'node_modules', '@otwdesign', 'cli'),
      join(top, 'site', 'node_modules', '@otwdesign', 'cli'),
    )
    expect(pathToRunning(join(top, 'site'), running)).toBe(COMMAND_PATH)
  })

  it('is a folder above where that is where it runs from, past a copy that is not it', async () => {
    await install('', 'the running one')
    await install('apps', 'another')
    await install('apps/site', 'another still')
    const running = join(top, ...COMMAND_PATH.split('/'))
    expect(pathToRunning(join(top, 'apps', 'site'), running)).toBe(ABOVE)
    expect(pathToRunning(join(top, 'apps'), running)).toBe(`../${COMMAND_PATH}`)
    expect(pathToRunning(top, running)).toBe(COMMAND_PATH)
  })

  it('is none where the running command is installed for no folder of the site’s', async () => {
    await install('elsewhere', 'the running one')
    await install('apps/site', 'the site’s, which is not running')
    const running = join(top, 'elsewhere', ...COMMAND_PATH.split('/'))
    expect(pathToRunning(join(top, 'apps', 'site'), running)).toBeNull()
    // As here: these tests run from the checkout, which is installed for no temporary folder.
    expect(pathToRunning(join(top, 'apps', 'site'))).toBeNull()
    // Deeper than a launcher's line may reach is not named either.
    const deep = join(top, ...Array.from({ length: 17 }, (_, i) => `d${i}`))
    await mkdir(deep, { recursive: true })
    await install('', 'far above')
    expect(pathToRunning(deep, join(top, ...COMMAND_PATH.split('/')))).toBeNull()
  })
})

describe('`cms generate` and the launcher', () => {
  const site = async () => {
    await write('cms.config.json', '{"plugins":[]}')
    await mkdir(join(top, 'src', 'app'), { recursive: true })
  }

  it('keeps it in the site’s root whatever its layout, naming the site’s own install', async () => {
    await site()
    const first = await generate({ root: top })
    expect(first.files).toContainEqual({ path: LAUNCHER_FILE, status: 'written' })
    expect(await readFile(join(top, LAUNCHER_FILE), 'utf8')).toBe(TEXT)
    expect((await generate({ root: top })).files).toContainEqual({
      path: LAUNCHER_FILE,
      status: 'unchanged',
    })
    // An owner who takes the marker line off keeps their own.
    await writeFile(join(top, LAUNCHER_FILE), '// mine\n')
    expect((await generate({ root: top })).files).toContainEqual({
      path: LAUNCHER_FILE,
      status: 'kept',
    })
    expect(await readFile(join(top, LAUNCHER_FILE), 'utf8')).toBe('// mine\n')
  })

  it('leaves the line a launcher has when it is run from somewhere that is not the site’s install', async () => {
    // As a test is, and a checkout: it can't know better than the line that is there.
    await site()
    await writeFile(join(top, LAUNCHER_FILE), text(ABOVE))
    expect((await generate({ root: top })).files).toContainEqual({
      path: LAUNCHER_FILE,
      status: 'unchanged',
    })
    // One that carries the marker and is not the launcher is written again, as every file
    // with that line is: with the path it named, or the site's own where it named none.
    await writeFile(
      join(top, LAUNCHER_FILE),
      `${MARKER}\nconst COMMAND = '${ABOVE}'\nawait import('/tmp/x.mjs')\n`,
    )
    expect((await generate({ root: top })).files).toContainEqual({
      path: LAUNCHER_FILE,
      status: 'written',
    })
    expect(await readFile(join(top, LAUNCHER_FILE), 'utf8')).toBe(text(ABOVE))
    await writeFile(join(top, LAUNCHER_FILE), `${MARKER}\nawait import('/tmp/x.mjs')\n`)
    await generate({ root: top })
    expect(await readFile(join(top, LAUNCHER_FILE), 'utf8')).toBe(TEXT)
  })

  it('writes the path of the command that runs it, for a site whose workspace installs in its root', async () => {
    // The real program, installed in the top folder as npm, Yarn and Bun install for a
    // member: run once by its path, it names that path, and the site's file works from then on.
    await mkdir(join(top, 'node_modules', '@otwdesign'), { recursive: true })
    await symlink(CLI, join(top, 'node_modules', '@otwdesign', 'cli'))
    await write('apps/site/cms.config.json', '{"plugins":[]}')
    await write('apps/site/package.json', '{"name":"site"}')
    const folder = join(top, 'apps', 'site')
    const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' }
    const real = (file: string, args: string[]) =>
      spawnSync(process.execPath, [file, ...args], { cwd: folder, encoding: 'utf8', env })

    const first = real(join(top, ...COMMAND_PATH.split('/')), ['generate'])
    expect(first.stderr).toBe('')
    expect(first.stdout).toContain('cms: wrote cms.mjs')
    expect(await readFile(join(folder, LAUNCHER_FILE), 'utf8')).toBe(text(ABOVE))

    // A command that then appears nearer, in a folder between, is not taken.
    await install('apps', 'one that is nearer')
    const again = real(join(folder, LAUNCHER_FILE), ['generate'])
    expect(again.stderr).toBe('')
    expect(again.stdout.trim()).toBe('cms: up to date')
    expect(await readFile(join(folder, LAUNCHER_FILE), 'utf8')).toBe(text(ABOVE))

    // Once the site has its own install, the line is put back to it, by the first generate
    // through the file: the line doesn't confirm itself (round six's k4 F1).
    await mkdir(join(folder, 'node_modules', '@otwdesign'), { recursive: true })
    await symlink(CLI, join(folder, 'node_modules', '@otwdesign', 'cli'))
    const own = real(join(folder, LAUNCHER_FILE), ['generate'])
    expect(own.stderr).toBe('')
    expect(own.stdout).toContain('cms: wrote cms.mjs')
    expect(await readFile(join(folder, LAUNCHER_FILE), 'utf8')).toBe(TEXT)
  }, 60_000)

  it('never writes through a link, to a file that is there or to one that isn’t', async () => {
    // Whoever wrote the repository wrote the link: followed, the file would land outside
    // the site, with whatever the link's target was overwritten.
    await site()
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'cms-launcher-outside-')))
    try {
      for (const target of ['not-there.mjs', 'there.mjs']) {
        await writeFile(join(outside, 'there.mjs'), '// someone else’s\n')
        await rm(join(top, LAUNCHER_FILE), { force: true })
        await symlink(join(outside, target), join(top, LAUNCHER_FILE))
        expect((await generate({ root: top })).files).toContainEqual({
          path: LAUNCHER_FILE,
          status: 'kept',
        })
        expect((await readdir(outside)).sort()).toEqual(['there.mjs'])
        expect(await readFile(join(outside, 'there.mjs'), 'utf8')).toBe('// someone else’s\n')
      }
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('never writes into a file that has a second name elsewhere', async () => {
    // A hard link: the same file under two names. An old launcher that is one is replaced
    // by a new file; what the other name holds stays.
    await site()
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'cms-launcher-outside-')))
    try {
      const old = `${MARKER}\n// an older launcher\n`
      await writeFile(join(outside, 'other-name.mjs'), old)
      await link(join(outside, 'other-name.mjs'), join(top, LAUNCHER_FILE))
      expect((await generate({ root: top })).files).toContainEqual({
        path: LAUNCHER_FILE,
        status: 'written',
      })
      expect(await readFile(join(top, LAUNCHER_FILE), 'utf8')).toBe(TEXT)
      expect(await readFile(join(outside, 'other-name.mjs'), 'utf8')).toBe(old)
      // And nothing of the writing is left beside it.
      expect((await readdir(top)).filter((name) => name.endsWith('.new'))).toEqual([])
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('leaves a folder of that name alone, and goes on', async () => {
    await site()
    await mkdir(join(top, LAUNCHER_FILE))
    const { files } = await generate({ root: top })
    expect(files).toContainEqual({ path: LAUNCHER_FILE, status: 'kept' })
    expect(files.some(({ status }) => status === 'written')).toBe(true)
  })

  it('is what a new site and the repository’s own site already have, to the letter', async () => {
    // A script says `node cms.mjs generate` before generate has ever run: the file comes
    // with the site.
    const here = (path: string) => new URL(path, import.meta.url)
    expect(await readFile(here('../../create-otw-cms/template/cms.mjs'), 'utf8')).toBe(TEXT)
    expect(await readFile(here('../../../apps/web/cms.mjs'), 'utf8')).toBe(TEXT)
    expect(CMS_WRITTEN).toBe('node cms.mjs')
  })
})

describe('`cms generate` run from a folder above a site that has its own install', () => {
  it('names the site’s own, never the one that is running it (round six’s k4, finding 1)', async () => {
    // The workspace's command (this program, linked into the top folder) runs generate for
    // the member: the member's own install is the one its launcher names, once it has one.
    await mkdir(join(top, 'node_modules', '@otwdesign'), { recursive: true })
    await symlink(CLI, join(top, 'node_modules', '@otwdesign', 'cli'))
    await write('apps/site/cms.config.json', '{"plugins":[]}')
    await mkdir(join(top, 'apps', 'site', 'src', 'app'), { recursive: true })
    const folder = join(top, 'apps', 'site')
    expect(pathToRunning(folder)).toBe(ABOVE)
    await generate({ root: folder })
    expect(await readFile(join(folder, LAUNCHER_FILE), 'utf8')).toBe(text(ABOVE))
    await install('apps/site', 'the site’s own')
    await generate({ root: folder })
    expect(await readFile(join(folder, LAUNCHER_FILE), 'utf8')).toBe(TEXT)
  })
})
