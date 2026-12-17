import { execFileSync } from 'node:child_process'
import {
  access,
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MARKER } from '../src/generate.ts'
import { COMMAND_PATH, launcherLines } from '../src/launcher.ts'
import { startRelease } from '../src/serve/processes.ts'
import { buildRelease, migrateRelease, removeRelease, writeBack } from '../src/serve/releases.ts'
import { backupDatabase, loadState, restoreDatabase, saveState } from '../src/serve/state.ts'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cms-serve-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

const write = async (path: string, content: string) => {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
}
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  )

/** A site with one local plugin, whose build writes a marker into .next. */
async function site() {
  const dir = join(root, 'site')
  await write(
    join(root, 'plugins', 'forum', 'package.json'),
    json({ name: '@acme/forum', version: '1.0.0' }),
  )
  await write(
    join(dir, 'package.json'),
    json({
      name: 'site',
      private: true,
      scripts: {
        build:
          "node -e \"require('fs').mkdirSync('.next');require('fs').writeFileSync('.next/BUILD_ID','1')\"",
      },
      dependencies: { '@acme/forum': 'file:../plugins/forum' },
    }),
  )
  await write(join(dir, 'cms.config.json'), json({ plugins: ['@acme/forum'] }))
  await write(join(dir, '.env'), 'SITE_URL=https://shop.example\n')
  await write(join(dir, 'src', 'cms', 'site.generated.ts'), `${MARKER}\nexport const site = 1\n`)
  await write(join(dir, '.data', 'pglite', 'PG_VERSION'), '17\n')
  await write(join(dir, '.next', 'old'), 'stale')
  return dir
}

describe('buildRelease', () => {
  it(
    'copies the source only, anchors local packages, installs and builds',
    { timeout: 60_000 },
    async () => {
      const dir = await site()
      const lines: string[] = []
      const release = await buildRelease(
        { site: dir, manager: 'npm', releasesDir: join(dir, '.cms', 'releases') },
        'r1',
        [],
        (line) => lines.push(line),
      )
      expect(release).toMatchObject({ id: 'r1', dir: join(dir, '.cms', 'releases', 'r1') })
      expect(release.versions).toEqual({ '@acme/forum': '1.0.0' })
      const files = await readdir(release.dir)
      expect(files).toEqual(expect.arrayContaining(['.env', 'package.json', 'src', 'node_modules']))
      expect(files).not.toContain('.data')
      expect(files).not.toContain('.cms')
      expect(await readFile(join(release.dir, '.next', 'BUILD_ID'), 'utf8')).toBe('1')
      expect(await exists(join(release.dir, '.next', 'old'))).toBe(false)
      const manifest = JSON.parse(await readFile(join(release.dir, 'package.json'), 'utf8'))
      expect(manifest.dependencies['@acme/forum']).toBe(`file:${join(root, 'plugins', 'forum')}`)
      expect(lines).toContain('$ npm install')
      expect(lines).toContain('$ npm run build')
    },
  )

  it(
    'puts an older site right in the release it builds, and notes it for the update’s last word',
    { timeout: 60_000 },
    async () => {
      // An update from the admin of a site made before 1.26.0: the screen shows the end of a
      // long log, so what was put right and what is left must be in the update's own message.
      const dir = await site()
      const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
      manifest.scripts.typecheck = 'cms generate && next typegen && tsc --noEmit'
      await writeFile(join(dir, 'package.json'), json(manifest))
      await write(join(dir, 'Dockerfile'), 'ENTRYPOINT ["npx", "cms", "migrate"]\n')
      const lines: string[] = []
      const builder = {
        site: dir,
        manager: 'npm' as const,
        releasesDir: join(dir, '.cms', 'releases'),
      }
      const release = await buildRelease(
        builder,
        'r1',
        [{ name: 'not-listed', from: '1.0.0', to: '1.0.1' }],
        (line) => lines.push(line),
      )
      const built = JSON.parse(await readFile(join(release.dir, 'package.json'), 'utf8'))
      expect(built.scripts.typecheck).toBe('node cms.mjs generate && next typegen && tsc --noEmit')
      // In the log as it happens, and in the notes that outlive it.
      expect(lines).toContainEqual(expect.stringMatching(/^cms: rewrote the script typecheck/))
      expect(release.notes).toEqual([
        expect.stringMatching(/^It rewrote the script typecheck in package\.json/),
        'Other files of the site (a Dockerfile, a workflow, a unit file) may still start the command by the name cms: after `npm install` in the site’s folder on the server, `node cms.mjs update --check` shows the lines that hold it.',
      ])
      // A rebuild with nothing to update writes nothing into the site's files, and notes nothing.
      const plain = await buildRelease(builder, 'r2', [], () => {})
      expect(plain.notes).toBeUndefined()
      const untouched = JSON.parse(await readFile(join(plain.dir, 'package.json'), 'utf8'))
      expect(untouched.scripts.typecheck).toBe('cms generate && next typegen && tsc --noEmit')
    },
  )

  it('removes a release that fails to build', { timeout: 60_000 }, async () => {
    const dir = await site()
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    manifest.scripts.build = 'node -e "process.exit(3)"'
    await writeFile(join(dir, 'package.json'), json(manifest))
    const releasesDir = join(dir, '.cms', 'releases')
    await expect(
      buildRelease({ site: dir, manager: 'npm', releasesDir }, 'r1', [], () => {}),
    ).rejects.toThrow('npm run exited with 3')
    expect(await exists(join(releasesDir, 'r1'))).toBe(false)
  })
})

describe('a release’s launcher', () => {
  const launcher = (command?: string) => [MARKER, ...launcherLines(command), ''].join('\n')
  const ABOVE = `../../${COMMAND_PATH}`

  it(
    'names the release’s own install, whatever the site’s names, and leaves an owner’s file alone',
    { timeout: 60_000 },
    async () => {
      // A path into the folders above a release would start the site's command, of the
      // version before, to build the new one.
      const dir = await site()
      const builder = {
        site: dir,
        manager: 'npm' as const,
        releasesDir: join(dir, '.cms', 'releases'),
      }
      await write(join(dir, 'cms.mjs'), launcher(ABOVE))
      const named = await buildRelease(builder, 'r1', [], () => {})
      expect(await readFile(join(named.dir, 'cms.mjs'), 'utf8')).toBe(launcher())
      // The site's own is not this build's to change.
      expect(await readFile(join(dir, 'cms.mjs'), 'utf8')).toBe(launcher(ABOVE))

      await write(join(dir, 'cms.mjs'), '// mine\n')
      const own = await buildRelease(builder, 'r2', [], () => {})
      expect(await readFile(join(own.dir, 'cms.mjs'), 'utf8')).toBe('// mine\n')
    },
  )

  it(
    'is written for the release’s own install where an older site had none',
    { timeout: 60_000 },
    async () => {
      // The command running now is the supervisor's, in the folders above the release: a
      // launcher written there must not name it.
      const dir = await site()
      const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
      manifest.scripts.typecheck = 'cms generate && next typegen && tsc --noEmit'
      await writeFile(join(dir, 'package.json'), json(manifest))
      // As under cms serve: this program is the site's own install, three folders above the
      // release it builds.
      await mkdir(join(dir, 'node_modules', '@otwdesign'), { recursive: true })
      await symlink(
        fileURLToPath(new URL('..', import.meta.url)),
        join(dir, 'node_modules', '@otwdesign', 'cli'),
      )
      const release = await buildRelease(
        { site: dir, manager: 'npm', releasesDir: join(dir, '.cms', 'releases') },
        'r1',
        [{ name: 'not-listed', from: '1.0.0', to: '1.0.1' }],
        () => {},
      )
      expect(await readFile(join(release.dir, 'cms.mjs'), 'utf8')).toBe(launcher())
    },
  )

  it('comes back to the site with the other files, unless the site’s names another install', async () => {
    const dir = join(root, 'site')
    const release = { id: 'r2', dir: join(root, 'release'), createdAt: '', versions: {} }
    await write(join(dir, 'package.json'), json({ dependencies: {} }))
    await write(join(release.dir, 'package.json'), json({ dependencies: {} }))
    await write(join(release.dir, 'cms.mjs'), launcher())
    // An older launcher, naming the site's own install: brought up to the release's.
    await write(join(dir, 'cms.mjs'), `${MARKER}\n// older\nconst COMMAND = '${COMMAND_PATH}'\n`)
    await writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, [])
    expect(await readFile(join(dir, 'cms.mjs'), 'utf8')).toBe(launcher())
    // One that names a folder above: the site's own, kept.
    await write(join(dir, 'cms.mjs'), launcher(ABOVE))
    await writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, [])
    expect(await readFile(join(dir, 'cms.mjs'), 'utf8')).toBe(launcher(ABOVE))
    // The owner's own file, as every file without the marker: kept.
    await write(join(dir, 'cms.mjs'), '// mine\n')
    await writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, [])
    expect(await readFile(join(dir, 'cms.mjs'), 'utf8')).toBe('// mine\n')
    // And a site with none gets the release's.
    await rm(join(dir, 'cms.mjs'))
    await writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, [])
    expect(await readFile(join(dir, 'cms.mjs'), 'utf8')).toBe(launcher())

    // An older launcher that is a second name of a file elsewhere (a hard link): replaced by
    // a file of its own, the other name keeping what it held (round six's k4, finding 8).
    const outside = join(root, 'outside.mjs')
    const older = `${MARKER}\n// older, linked\nconst COMMAND = '${COMMAND_PATH}'\n`
    await writeFile(outside, older)
    await rm(join(dir, 'cms.mjs'))
    await link(outside, join(dir, 'cms.mjs'))
    await writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, [])
    expect(await readFile(join(dir, 'cms.mjs'), 'utf8')).toBe(launcher())
    expect(await readFile(outside, 'utf8')).toBe(older)
  })
})

describe('writeBack', () => {
  it('brings the new versions and route files back, leaving the site’s own files', async () => {
    const dir = join(root, 'site')
    const release = { id: 'r2', dir: join(root, 'release'), createdAt: '', versions: {} }
    await write(join(dir, 'package.json'), json({ dependencies: { '@acme/forum': '^1.0.0' } }))
    await write(join(dir, 'src', 'app', '(cms)', 'layout.tsx'), `${MARKER}\nold\n`)
    await write(join(dir, 'src', 'app', '(site)', 'layout.tsx'), 'mine\n')
    await write(
      join(release.dir, 'package.json'),
      json({ dependencies: { '@acme/forum': '^1.1.0' } }),
    )
    await write(join(release.dir, 'package-lock.json'), '{"lockfileVersion":3}\n')
    await write(join(release.dir, 'src', 'app', '(cms)', 'layout.tsx'), `${MARKER}\nnew\n`)
    await write(
      join(release.dir, 'src', 'app', '(cms)', 'admin', 'new-file.tsx'),
      `${MARKER}\nadded\n`,
    )
    await write(join(release.dir, 'src', 'app', '(site)', 'layout.tsx'), `${MARKER}\ntemplate\n`)
    await write(join(release.dir, 'node_modules', 'x', 'index.ts'), `${MARKER}\nnot this\n`)

    const skipped = await writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, [
      { name: '@acme/forum', from: '1.0.0', to: '1.1.0' },
    ])
    expect(skipped).toEqual([])
    expect(JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))).toEqual({
      dependencies: { '@acme/forum': '^1.1.0' },
    })
    expect(await readFile(join(dir, 'package-lock.json'), 'utf8')).toBe('{"lockfileVersion":3}\n')
    expect(await readFile(join(dir, 'src', 'app', '(cms)', 'layout.tsx'), 'utf8')).toContain('new')
    expect(await exists(join(dir, 'src', 'app', '(cms)', 'admin', 'new-file.tsx'))).toBe(true)
    expect(await readFile(join(dir, 'src', 'app', '(site)', 'layout.tsx'), 'utf8')).toBe('mine\n')
    expect(await exists(join(dir, 'node_modules'))).toBe(false)
  })

  it('removes route files the new release no longer has, unless the site owns them', async () => {
    const dir = join(root, 'site')
    const release = { id: 'r2', dir: join(root, 'release'), createdAt: '', versions: {} }
    const retired = join(dir, 'src', 'app', '(site)', '[[...slug]]', 'page.tsx')
    const own = join(dir, 'src', 'app', '(site)', 'about', 'page.tsx')
    await write(join(dir, 'package.json'), json({ dependencies: {} }))
    await write(retired, `${MARKER}\nold catch-all\n`)
    await write(own, 'mine\n')
    await write(join(release.dir, 'package.json'), json({ dependencies: {} }))
    await write(join(release.dir, 'src', 'app', '(site)', 'page.tsx'), `${MARKER}\nhome\n`)

    await writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, [])
    expect(await exists(join(retired, '..'))).toBe(false)
    expect(await readFile(own, 'utf8')).toBe('mine\n')
    expect(await exists(join(dir, 'src', 'app', '(site)', 'page.tsx'))).toBe(true)
  })

  it('keeps the site’s lockfile when the release anchored local packages, and says what to run', async () => {
    // Its lockfile names them by the release's own folder. Left unsaid, the site's lockfile
    // builds the next update or install from the versions before, undoing a Roll back
    // without a word (round eight's m3, finding 8).
    const dir = join(root, 'site')
    const release = { id: 'r2', dir: join(root, 'release'), createdAt: '', versions: {} }
    await write(join(dir, 'package.json'), json({ dependencies: {} }))
    await write(join(dir, 'cms.config.json'), json({ plugins: [] }))
    await write(join(dir, 'package-lock.json'), 'site lock\n')
    await write(join(release.dir, 'package.json'), json({ dependencies: { a: 'file:/abs/a' } }))
    await write(join(release.dir, 'package-lock.json'), 'release lock\n')
    expect(await writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, [])).toEqual([])
    // cms serve's own package is never named: installed as printed after a Roll back, it put
    // an older cms serve in front of the site (round nine's n3, finding 1).
    const back = [
      { name: '@otwdesign/cli', from: '1.26.3', to: '1.26.2' },
      { name: '@otwdesign/next', from: '1.26.3', to: '1.26.2' },
      { name: '@acme/forum', from: '', to: '1.1.0' },
      { name: '@acme/gone', from: '2.0.0', to: '' },
    ]
    const said = await writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, back)
    expect(said).toEqual([
      'The site’s package-lock.json was left as it was: the release names its local packages (file: or link:) by its own folder, which would be wrong in the site. So that the next update or install builds from what runs now, run in the site’s folder: npm install @otwdesign/next@1.26.2 @acme/forum@1.1.0',
    ])
    expect(await readFile(join(dir, 'package-lock.json'), 'utf8')).toBe('site lock\n')
    // Each manager's own command; one that only removes reinstalls.
    const only = [{ name: '@acme/gone', from: '2.0.0', to: '' }]
    for (const [manager, lockfile, command] of [
      ['pnpm', 'pnpm-lock.yaml', 'pnpm add @otwdesign/next@1.26.2'],
      ['yarn', 'yarn.lock', 'yarn add @otwdesign/next@1.26.2'],
      ['bun', 'bun.lock', 'bun add @otwdesign/next@1.26.2'],
    ] as const) {
      await write(join(release.dir, lockfile), 'release lock\n')
      const [line] = await writeBack(
        { site: dir, manager, releasesDir: '' },
        release,
        back.slice(1, 2),
      )
      expect(line, manager).toContain(`The site’s ${lockfile} was left as it was`)
      expect(line, manager).toMatch(new RegExp(`: ${command.replace(/[.@/]/g, '\\$&')}$`))
      expect(await writeBack({ site: dir, manager, releasesDir: '' }, release, only)).toEqual([
        expect.stringMatching(new RegExp(`: ${manager} install$`)),
      ])
    }
  })

  it('writes nothing through a link in the site, nor into a folder that leads outside it', async () => {
    // generate's guards, which the copy back had not (round nine's n4, finding 5): a linked
    // route folder, a linked route file and a linked lockfile each led outside the site.
    const outside = await mkdtemp(join(tmpdir(), 'cms-writeback-outside-'))
    try {
      const dir = join(root, 'site')
      const release = { id: 'r2', dir: join(root, 'release'), createdAt: '', versions: {} }
      await write(join(dir, 'package.json'), json({ dependencies: {} }))
      await mkdir(join(dir, 'src', 'app'), { recursive: true })
      await mkdir(join(outside, 'cms-folder'))
      await symlink(join(outside, 'cms-folder'), join(dir, 'src', 'app', '(cms)'))
      await write(join(outside, 'page.tsx'), 'theirs\n')
      await mkdir(join(dir, 'src', 'app', '(site)'), { recursive: true })
      await symlink(join(outside, 'page.tsx'), join(dir, 'src', 'app', '(site)', 'page.tsx'))
      await write(join(outside, 'lock'), 'their lock\n')
      await symlink(join(outside, 'lock'), join(dir, 'package-lock.json'))
      await write(join(release.dir, 'package.json'), json({ dependencies: {} }))
      await write(join(release.dir, 'package-lock.json'), 'release lock\n')
      await write(join(release.dir, 'src', 'app', '(cms)', 'layout.tsx'), `${MARKER}\nnew\n`)
      await write(join(release.dir, 'src', 'app', '(site)', 'page.tsx'), `${MARKER}\nhome\n`)
      const said = await writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, [])
      expect(await readdir(join(outside, 'cms-folder'))).toEqual([])
      expect(await readFile(join(outside, 'page.tsx'), 'utf8')).toBe('theirs\n')
      expect(await readFile(join(outside, 'lock'), 'utf8')).toBe('their lock\n')
      // In the job's last word, in any order.
      expect(said).toHaveLength(3)
      expect(said).toEqual(
        expect.arrayContaining([
          expect.stringContaining('package-lock.json is a link, or not a file (a folder, a pipe)'),
          expect.stringContaining(
            'src/app/(cms)/layout.tsx was not copied back: its folder leads outside the site',
          ),
          expect.stringContaining('src/app/(site)/page.tsx was not copied back: it is a link'),
        ]),
      )
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('writes into no hard link of the site’s: each file it copies is a new one', async () => {
    // generate replaces a managed file; the copy back wrote into it, and into the lockfile, so a
    // hard link to a file outside the site took the release's route code and lockfile (round
    // ten's o3, finding 6).
    const outside = await mkdtemp(join(tmpdir(), 'cms-writeback-outside-'))
    try {
      const dir = join(root, 'site')
      const release = { id: 'r2', dir: join(root, 'release'), createdAt: '', versions: {} }
      await write(join(dir, 'package.json'), json({ dependencies: {} }))
      await write(join(outside, 'layout.tsx'), `${MARKER}\ntheirs\n`)
      await mkdir(join(dir, 'src', 'app', '(cms)'), { recursive: true })
      await link(join(outside, 'layout.tsx'), join(dir, 'src', 'app', '(cms)', 'layout.tsx'))
      await write(join(outside, 'lock'), 'their lock\n')
      await link(join(outside, 'lock'), join(dir, 'package-lock.json'))
      await write(join(release.dir, 'package.json'), json({ dependencies: {} }))
      await write(join(release.dir, 'package-lock.json'), 'release lock\n')
      await write(join(release.dir, 'src', 'app', '(cms)', 'layout.tsx'), `${MARKER}\nnew\n`)
      expect(await writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, [])).toEqual(
        [],
      )
      expect(await readFile(join(outside, 'layout.tsx'), 'utf8')).toBe(`${MARKER}\ntheirs\n`)
      expect(await readFile(join(outside, 'lock'), 'utf8')).toBe('their lock\n')
      expect(await readFile(join(dir, 'src', 'app', '(cms)', 'layout.tsx'), 'utf8')).toBe(
        `${MARKER}\nnew\n`,
      )
      expect(await readFile(join(dir, 'package-lock.json'), 'utf8')).toBe('release lock\n')
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('reads only plain files of at most a megabyte for what generate keeps, and no link', async () => {
    // It read every .ts and .tsx whole and through links: one to /dev/zero filled cms serve's
    // memory, a dangling one failed every copy back (round ten's o4, finding 6). Here a link to
    // a file of generate's stands for the device, which is not read in a test.
    const outside = await mkdtemp(join(tmpdir(), 'cms-writeback-outside-'))
    try {
      const dir = join(root, 'site')
      const release = { id: 'r2', dir: join(root, 'release'), createdAt: '', versions: {} }
      await write(join(dir, 'package.json'), json({ dependencies: {} }))
      await write(join(release.dir, 'package.json'), json({ dependencies: {} }))
      await write(join(outside, 'theirs.tsx'), `${MARKER}\nfrom outside\n`)
      for (const tree of [dir, release.dir]) {
        await mkdir(join(tree, '.x'), { recursive: true })
        await symlink(join(outside, 'theirs.tsx'), join(tree, '.x', 'evil.tsx'))
        await mkdir(join(tree, 'src'), { recursive: true })
        await symlink(join(tree, 'gone.tsx'), join(tree, 'src', 'gone.tsx'))
      }
      // Over a megabyte: the site's own, whatever its first line says.
      await write(join(release.dir, 'src', 'big.tsx'), `${MARKER}\n${'x'.repeat(1024 * 1024)}\n`)
      expect(await writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, [])).toEqual(
        [],
      )
      expect(await exists(join(dir, 'src', 'big.tsx'))).toBe(false)
      expect(await readFile(join(outside, 'theirs.tsx'), 'utf8')).toBe(`${MARKER}\nfrom outside\n`)
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('leaves a pipe where generate’s file would be, unread, and copies the rest', async () => {
    // A pipe at a route file's path held the update job for good (round ten's o4, finding 6).
    const dir = join(root, 'site')
    const release = { id: 'r2', dir: join(root, 'release'), createdAt: '', versions: {} }
    await write(join(dir, 'package.json'), json({ dependencies: {} }))
    await write(join(release.dir, 'package.json'), json({ dependencies: {} }))
    await write(join(release.dir, 'src', 'app', '(cms)', 'layout.tsx'), `${MARKER}\nnew\n`)
    await mkdir(join(dir, 'src', 'app', '(cms)'), { recursive: true })
    for (const tree of [dir, release.dir]) {
      execFileSync('mkfifo', [join(tree, 'src', 'other.tsx')])
    }
    execFileSync('mkfifo', [join(dir, 'src', 'app', '(cms)', 'layout.tsx')])
    const said = await writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, [])
    expect(said).toEqual([
      expect.stringContaining('src/app/(cms)/layout.tsx was not copied back: it is a link'),
    ])
  })

  it('writes no lockfile over a pipe or a folder of the site’s, and says so', async () => {
    // Only the link half of that guard was held by a test (round ten's o4, finding 8: WB4).
    for (const make of ['pipe', 'folder'] as const) {
      const dir = join(root, `site-${make}`)
      const release = { id: 'r2', dir: join(root, `release-${make}`), createdAt: '', versions: {} }
      await write(join(dir, 'package.json'), json({ dependencies: {} }))
      await write(join(release.dir, 'package.json'), json({ dependencies: {} }))
      await write(join(release.dir, 'package-lock.json'), 'release lock\n')
      if (make === 'pipe') execFileSync('mkfifo', [join(dir, 'package-lock.json')])
      else await mkdir(join(dir, 'package-lock.json'))
      const said = await writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, [])
      expect(said, make).toEqual([
        expect.stringContaining('package-lock.json is a link, or not a file (a folder, a pipe)'),
      ])
    }
  })

  it('fails where the site’s lockfile can’t be written, as for any other file', async () => {
    // Swallowed, the job said "Updated" while package.json and the lockfile disagreed, and
    // npm ci refused the site (round eight's m3, finding 4).
    const dir = join(root, 'site')
    const release = { id: 'r2', dir: join(root, 'release'), createdAt: '', versions: {} }
    await write(join(dir, 'package.json'), json({ dependencies: {} }))
    await write(join(dir, 'package-lock.json'), 'site lock\n')
    await write(join(release.dir, 'package.json'), json({ dependencies: {} }))
    await write(join(release.dir, 'package-lock.json'), 'release lock\n')
    // A file is replaced, not written into: what stops it is a folder that can't be written.
    await chmod(dir, 0o555)
    try {
      await expect(
        writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, []),
      ).rejects.toThrow(/EACCES/)
    } finally {
      await chmod(dir, 0o755)
    }
    expect(await readFile(join(dir, 'package-lock.json'), 'utf8')).toBe('site lock\n')
    // Only a lockfile that isn't there is nothing to copy: any other answer about it (here a
    // link that leads to itself) fails the copy (round nine's n3, finding 10: n23).
    await rm(join(release.dir, 'package-lock.json'))
    await symlink(join(release.dir, 'package-lock.json'), join(release.dir, 'package-lock.json'))
    await expect(
      writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, []),
    ).rejects.toThrow(/ELOOP/)
    await rm(join(release.dir, 'package-lock.json'))
    await write(join(release.dir, 'package-lock.json'), 'release lock\n')
    // A manager's lockfile the release doesn't have is nothing to copy: no failure.
    await rm(join(release.dir, 'package-lock.json'))
    await expect(
      writeBack({ site: dir, manager: 'npm', releasesDir: '' }, release, []),
    ).resolves.toEqual([])
    expect(await readFile(join(dir, 'package-lock.json'), 'utf8')).toBe('site lock\n')
  })
})

describe('migrateRelease', () => {
  const postgres = { DATABASE_URL: 'postgres://cms:secret@db.invalid:5432/cms' }
  const now = () => new Date('2026-11-01T10:00:00.000Z')
  let path: string | undefined
  beforeEach(async () => {
    // A pg_dump that writes the file it is given, first on the PATH.
    const bin = join(root, 'bin')
    await write(
      join(bin, 'pg_dump'),
      '#!/bin/sh\nfor arg in "$@"; do case "$arg" in --file=*) echo dump > "${arg#--file=}";; esac; done\n',
    )
    await chmod(join(bin, 'pg_dump'), 0o755)
    path = process.env.PATH
    process.env.PATH = `${bin}${delimiter}${path}`
  })
  afterEach(() => {
    process.env.PATH = path
  })

  /** A release whose `cms migrate` records its arguments and backs up into `--root`, as the real one does. */
  async function release(site: string) {
    const dir = join(site, '.cms', 'releases', 'r1')
    const cli = join(dir, 'node_modules', '@otwdesign', 'cli')
    await write(join(cli, 'package.json'), json({ name: '@otwdesign/cli', type: 'module' }))
    await write(
      join(cli, 'bin', 'cms.js'),
      [
        "import { mkdirSync, writeFileSync } from 'node:fs'",
        "import { join } from 'node:path'",
        'const args = process.argv.slice(2)',
        "writeFileSync('migrate-args.json', JSON.stringify(args))",
        "if (!args.includes('--no-backup')) {",
        "  const backups = join(args[args.indexOf('--root') + 1], '.data', 'backups')",
        '  mkdirSync(backups, { recursive: true })',
        "  writeFileSync(join(backups, 'postgres.dump'), 'dump')",
        '}',
      ].join('\n'),
    )
    return { id: 'r1', dir, createdAt: now().toISOString(), versions: {} }
  }
  const backups = (dir: string) => readdir(join(dir, '.data', 'backups')).catch(() => [])
  const args = async (dir: string) =>
    JSON.parse(await readFile(join(dir, 'migrate-args.json'), 'utf8')) as string[]

  it('dumps Postgres into the site’s own .data/backups, which outlive the release', async () => {
    const site = join(root, 'site')
    const built = await release(site)
    await migrateRelease(built, () => {}, {
      site,
      siteEnv: postgres,
      backup: true,
      releaseEnv: {},
      now,
    })
    expect(await backups(site)).toEqual(['postgres-2026-11-01T10-00-00-000Z.dump'])
    expect(await backups(built.dir)).toEqual([])
    expect(await args(built.dir)).toEqual(['migrate', '--root', built.dir, '--no-backup'])

    // Pruned, as the fourth release prunes the first.
    await removeRelease(built)
    expect(await backups(site)).toHaveLength(1)
  })

  it('takes no dump when the host takes backups, or for the embedded database', async () => {
    const site = join(root, 'site')
    const built = await release(site)
    for (const [siteEnv, backup] of [
      [postgres, false],
      [{}, true],
    ] as const) {
      await migrateRelease(built, () => {}, { site, siteEnv, backup, releaseEnv: {}, now })
      expect(await args(built.dir)).toContain('--no-backup')
    }
    expect(await backups(site)).toEqual([])
    expect(await backups(built.dir)).toEqual([])
  })

  it('without pg_dump, stops before migrating and names the serve option that skips the dump', async () => {
    const site = join(root, 'site')
    const built = await release(site)
    process.env.PATH = join(root, 'empty-bin')
    await expect(
      migrateRelease(built, () => {}, {
        site,
        siteEnv: postgres,
        backup: true,
        releaseEnv: {},
        now,
      }),
    ).rejects.toThrow('`node cms.mjs serve --no-backup`')
    await expect(access(join(built.dir, 'migrate-args.json'))).rejects.toThrow()
  })
})

describe('state and backups', () => {
  it('starts empty, and saves atomically', async () => {
    const file = join(root, '.cms', 'state.json')
    expect(await loadState(file)).toEqual({
      current: null,
      releases: [],
      autoUpdate: 'off',
      lastCheck: null,
    })
    await saveState(file, { current: 'r1', releases: [], autoUpdate: 'patch', lastCheck: null })
    expect((await loadState(file)).autoUpdate).toBe('patch')
    expect(await readdir(join(root, '.cms'))).toEqual(['state.json'])
    // Two saves at once (a job, and the automatic-updates setting beside it) each write a
    // temporary file of their own: with one name per process, one rename found the other's
    // file gone (round nine's n3, finding 5).
    const saves = Array.from({ length: 20 }, (_, i) =>
      saveState(file, { current: `r${i}`, releases: [], autoUpdate: 'off', lastCheck: null }),
    )
    await expect(Promise.all(saves)).resolves.toHaveLength(20)
    expect(await readdir(join(root, '.cms'))).toEqual(['state.json'])
  })

  it('copies the embedded database aside, keeps three, and puts one back', async () => {
    const data = join(root, '.data', 'pglite')
    const backups = join(root, '.cms', 'backups')
    await write(join(data, 'PG_VERSION'), 'one')
    let last = ''
    for (let i = 0; i < 4; i++) {
      last = await backupDatabase(data, backups, new Date(Date.UTC(2026, 10, 1, 10, i)))
    }
    expect(await readdir(backups)).toHaveLength(3)
    await writeFile(join(data, 'PG_VERSION'), 'migrated')
    await restoreDatabase(last, data)
    expect(await readFile(join(data, 'PG_VERSION'), 'utf8')).toBe('one')
  })
})

describe('startRelease', () => {
  /** A release whose `next` is a tiny server, or a script that fails. */
  async function release(script: string) {
    const dir = join(root, 'release')
    await write(join(dir, 'node_modules', 'next', 'dist', 'bin', 'next'), script)
    return { id: 'r1', dir, createdAt: '', versions: {} }
  }

  it('resolves once the release answers, passing it the environment', async () => {
    const served = await release(`
      require('node:http').createServer((req, res) => {
        res.writeHead(req.url === '/admin/login' ? 200 : 404, { 'x-env': process.env.CMS_SUPERVISOR_URL })
        res.end(process.argv.slice(2).join(' '))
      }).listen(Number(process.env.PORT), '127.0.0.1')
    `)
    const running = await startRelease(served, () => {}, {
      env: { CMS_SUPERVISOR_URL: 'http://127.0.0.1:1' },
      output: () => {},
    })
    const response = await fetch(`http://127.0.0.1:${running.port}/admin/login`)
    expect(response.headers.get('x-env')).toBe('http://127.0.0.1:1')
    expect(await response.text()).toBe(`start --port ${running.port} --hostname 127.0.0.1`)
    await running.stop()
    await expect(fetch(`http://127.0.0.1:${running.port}/admin/login`)).rejects.toThrow()
  })

  it('rejects when the release exits or never answers', async () => {
    const crashing = await release(`console.error('Cannot find module x'); process.exit(1)`)
    const lines: string[] = []
    await expect(
      startRelease(crashing, (line) => lines.push(line), { env: {}, output: () => {} }),
    ).rejects.toThrow('The release r1 exited (code 1) before it answered.')
    expect(lines).toContain('[r1] Cannot find module x')

    const silent = await release(`setInterval(() => {}, 1000)`)
    await expect(
      startRelease(silent, () => {}, { env: {}, output: () => {}, timeoutMs: 1_000, graceMs: 500 }),
    ).rejects.toThrow('did not answer within 1 seconds')
  })

  it('is given up on at once when a signal kills the release, not after the whole wait', async () => {
    // Killed while it starts (out of memory, an operator's kill): it has no exit code, only
    // the signal, and visitors of the embedded database wait for nothing (round six's K3-11).
    const killed = await release(`process.kill(process.pid, 'SIGKILL')`)
    const start = Date.now()
    await expect(
      startRelease(killed, () => {}, { env: {}, output: () => {}, timeoutMs: 30_000 }),
    ).rejects.toThrow('The release r1 exited (SIGKILL) before it answered.')
    expect(Date.now() - start).toBeLessThan(10_000)
  })
})

describe('what an administrator is told when cms serve itself is behind the release it runs', () => {
  it('says to install and start it again, and says nothing when they are the same version', async () => {
    const { staleServe } = await import('../src/serve/supervisor.ts')
    // An update from the admin builds a new release and can't replace the program doing it.
    const said = staleServe('1.25.0', { '@otwdesign/cli': '1.26.0', '@otwdesign/next': '1.26.0' })
    expect(said).toContain('cms serve itself is still version 1.25.0')
    expect(said).toContain('start cms serve again')
    expect(said).toContain('1.26.0')
    expect(staleServe('1.26.0', { '@otwdesign/cli': '1.26.0' })).toBeNull()
    // Nothing to compare: a release that doesn't say, or a program that doesn't know itself.
    expect(staleServe('1.26.0', {})).toBeNull()
    expect(staleServe(undefined, { '@otwdesign/cli': '1.26.0' })).toBeNull()
    // Never toward an older version: after a Roll back the release is older than cms serve,
    // and the advice would put an older cms serve back in front (round seven's l3, finding 1).
    expect(staleServe('1.26.0', { '@otwdesign/cli': '1.25.0' })).toBeNull()
    expect(staleServe('1.26.1', { '@otwdesign/cli': '1.26.0' })).toBeNull()
    expect(staleServe('1.26.0', { '@otwdesign/cli': 'workspace:*' })).toBeNull()
    expect(staleServe('1.26.0', { '@otwdesign/cli': '1.26.1' })).toContain('still version 1.26.0')
  })
})

describe('cms serve as it stops', () => {
  it('ends the lookups in flight, closes its servers and stops the release', async () => {
    // Removable with no test failing (round ten's o3, finding 9: o23).
    const { stopServing } = await import('../src/serve/index.ts')
    const stopping = new AbortController()
    const did: string[] = []
    await stopServing({
      output: (line) => void did.push(line),
      stopping,
      servers: [
        { close: () => void did.push('proxy closed') },
        { close: () => void did.push('control closed') },
      ],
      supervisor: { stop: async () => void did.push('release stopped') },
    })
    expect(stopping.signal.aborted).toBe(true)
    expect(did).toEqual(['cms: stopping', 'proxy closed', 'control closed', 'release stopped'])
  })
})
