import { spawnSync } from 'node:child_process'
import {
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
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { generate, MARKER } from '../src/generate.ts'
import { CMS_WRITTEN, LAUNCHER_FILE, LAUNCHER_LINES } from '../src/launcher.ts'
import { LAYOUTS } from './workspace-layouts.ts'

// `node cms.mjs <command>`: what every file of a site that runs by itself starts the command
// through. It must find the site's own install in every layout a package manager makes, and
// nothing that merely stands in a folder above.

const TEXT = [MARKER, ...LAUNCHER_LINES, ''].join('\n')
const COMMAND = 'node_modules/@otwdesign/cli/bin/cms.js'

let top: string
beforeEach(async () => {
  top = await realpath(await mkdtemp(join(tmpdir(), 'cms-launcher-')))
})
afterEach(() => rm(top, { recursive: true, force: true }))

const write = async (file: string, text: string) => {
  await mkdir(join(top, file, '..'), { recursive: true })
  await writeFile(join(top, file), text)
}
/** A command stand-in that says which one it is and what it was started with. */
const command = (who: string) =>
  `console.log(JSON.stringify({ who: ${JSON.stringify(who)}, args: process.argv.slice(2), cwd: process.cwd() }))\nprocess.exit(process.argv.includes('--fail') ? 7 : 0)\n`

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
    await write(`site/${COMMAND}`, command('the site’s own'))
    await write('site/node_modules/@otwdesign/cli/package.json', '{"type":"module"}')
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

  it('says the site is not installed where it isn’t, in one clear line', async () => {
    await write('site/cms.mjs', TEXT)
    const ran = run(join(top, 'site'), ['migrate'])
    expect(ran.status).toBe(1)
    expect(ran.said).toBeNull()
    expect(ran.stderr).toContain('cms: this site is not installed')
    expect(ran.stderr).toContain('npm install, pnpm install, yarn install or bun install')
    // One clear line, not Node's own trace of a module it couldn't find.
    expect(ran.stderr).not.toContain('ERR_MODULE_NOT_FOUND')
  })

  it.each(LAYOUTS)('above the site, $name: found $found', async ({ files, site, found }) => {
    // The same table `installFolder()` and the otw-cms package are asked: a workspace whose
    // own list names the site installs for it, and nothing else above is the site's.
    await write(COMMAND, command('the one above'))
    await write('node_modules/@otwdesign/cli/package.json', '{"type":"module"}')
    for (const [file, text] of Object.entries(files)) await write(file, text)
    await write(`${site}/cms.mjs`, TEXT)
    const folder = join(top, ...site.split('/'))
    const ran = run(folder, ['migrate'])
    if (found) {
      expect(ran.said).toMatchObject({ who: 'the one above', args: ['--root', folder, 'migrate'] })
      expect(ran.status).toBe(0)
    } else {
      expect(ran.said).toBeNull()
      expect(ran.status).toBe(1)
      expect(ran.stderr).toContain('cms: this site is not installed')
    }
  })

  it('takes the member’s own copy before its workspace’s', async () => {
    await write('package.json', '{"workspaces":["apps/*"]}')
    await write(COMMAND, command('the workspace’s'))
    await write('node_modules/@otwdesign/cli/package.json', '{"type":"module"}')
    await write('apps/site/cms.mjs', TEXT)
    const site = join(top, 'apps', 'site')
    expect(run(site, ['migrate']).said!.who).toBe('the workspace’s')
    // Where the member has a copy of its own (its version differs from its neighbours'), that
    // one is the site's: the workspace's would migrate its database with another version.
    await write(`apps/site/${COMMAND}`, command('the member’s own'))
    await write('apps/site/node_modules/@otwdesign/cli/package.json', '{"type":"module"}')
    expect(run(site, ['migrate']).said!.who).toBe('the member’s own')
  })

  it('is one of the files `cms generate` keeps, in the site’s root whatever its layout', async () => {
    await write('cms.config.json', '{"plugins":[]}')
    await mkdir(join(top, 'src', 'app'), { recursive: true })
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

  it('is never written through a link, to a file that is there or to one that isn’t', async () => {
    // Whoever wrote the repository wrote the link: followed, the file would land outside
    // the site, with whatever the link's target was overwritten.
    await write('cms.config.json', '{"plugins":[]}')
    await mkdir(join(top, 'src', 'app'), { recursive: true })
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

  it('is what a new site and the repository’s own site already have, to the letter', async () => {
    // A script says `node cms.mjs generate` before generate has ever run: the file comes
    // with the site.
    const here = (path: string) => new URL(path, import.meta.url)
    expect(await readFile(here('../../create-otw-cms/template/cms.mjs'), 'utf8')).toBe(TEXT)
    expect(await readFile(here('../../../apps/web/cms.mjs'), 'utf8')).toBe(TEXT)
    expect(CMS_WRITTEN).toBe('node cms.mjs')
  })
})
