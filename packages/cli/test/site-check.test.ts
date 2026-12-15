import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MARKER } from '../src/generate.ts'
import { COMMAND_PATH, launcherLines } from '../src/launcher.ts'
import {
  commandFile,
  findMentions,
  installFolders,
  launcherNames,
  launcherState,
  mentions,
  mentionsReport,
  ownLauncherReport,
  printable,
  repairManifest,
  scriptsByName,
  scriptsReport,
  SEARCH,
  withoutSecrets,
  type ManifestLike,
} from '../src/site-check.ts'

// What the program reads of a site that was made before 1.26.0: package.json by the letter,
// which it repairs, and for every other file only the lines that hold the word, shown to an
// owner who asked and deciding nothing.

let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'cms-site-check-')))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const write = async (file: string, content: string | Buffer) => {
  await mkdir(join(root, file, '..'), { recursive: true })
  await writeFile(join(root, file), content)
}
const LAUNCHER = [MARKER, ...launcherLines(), ''].join('\n')
const ABOVE = `../../${COMMAND_PATH}`

/** A site's package.json as 1.25.0's scaffolder wrote it. */
const older = (): ManifestLike => ({
  scripts: {
    dev: 'cms generate && next dev',
    build: 'cms generate && next build',
    'build:deploy': 'cms generate && cms migrate --no-backup && next build',
    start: 'next start',
    typecheck: 'cms generate && next typegen && tsc --noEmit',
  },
  dependencies: { '@otwdesign/next': '^1.25.0' },
  devDependencies: { '@otwdesign/cli': '^1.25.0', typescript: '^5.9.0' },
})

describe('repairManifest', () => {
  it('rewrites the scaffolder’s own scripts and, with them, moves the package', () => {
    const manifest = older()
    expect(repairManifest(manifest)).toEqual({
      commandMoved: true,
      scripts: ['dev', 'build', 'build:deploy', 'typecheck'],
    })
    expect(manifest.scripts).toEqual({
      dev: 'node cms.mjs generate && next dev',
      build: 'node cms.mjs generate && next build',
      'build:deploy': 'node cms.mjs generate && node cms.mjs migrate --no-backup && next build',
      start: 'next start',
      typecheck: 'node cms.mjs generate && next typegen && tsc --noEmit',
    })
    expect(manifest.dependencies).toEqual({
      '@otwdesign/next': '^1.25.0',
      '@otwdesign/cli': '^1.25.0',
    })
    expect(manifest.devDependencies).toEqual({ typescript: '^5.9.0' })
    // Once: a second run finds nothing that is its own to change.
    expect(repairManifest(manifest)).toEqual({ commandMoved: false, scripts: [] })
  })

  it('changes only a script that is the scaffolder’s text to the letter', () => {
    const manifest = older()
    manifest.scripts = {
      dev: 'cms generate  && next dev',
      build: 'cms generate && next build --debug',
      typecheck: 'CMS generate && next typegen && tsc --noEmit',
      deploy: 'cms generate && next build',
      start: 'cms serve',
    }
    const before = JSON.stringify(manifest)
    expect(repairManifest(manifest)).toEqual({ commandMoved: false, scripts: [] })
    expect(JSON.stringify(manifest)).toBe(before)
  })

  it('leaves the package where the owner keeps it once no script is the scaffolder’s', () => {
    // Moved back by hand after the repair, or a site whose scripts were always its own: the
    // program decides by package.json's scripts alone, and has nothing to decide by here.
    const manifest = older()
    repairManifest(manifest)
    manifest.devDependencies = { '@otwdesign/cli': '^1.26.0' }
    delete manifest.dependencies!['@otwdesign/cli']
    const before = JSON.stringify(manifest)
    expect(repairManifest(manifest)).toEqual({ commandMoved: false, scripts: [] })
    expect(JSON.stringify(manifest)).toBe(before)
  })

  it('rewrites the scripts of a site that already lists the package where it belongs', () => {
    const manifest = older()
    manifest.dependencies!['@otwdesign/cli'] = '^1.25.0'
    manifest.devDependencies = { typescript: '^5.9.0' }
    expect(repairManifest(manifest)).toMatchObject({ commandMoved: false })
    expect(manifest.scripts!.build).toBe('node cms.mjs generate && next build')
  })

  it('drops an emptied devDependencies, and keeps the newer of two pins listed in both', () => {
    const only = older()
    only.devDependencies = { '@otwdesign/cli': '^1.25.0' }
    repairManifest(only)
    expect(only).not.toHaveProperty('devDependencies')

    for (const [listed, development, stands] of [
      ['^1.26.0', '^1.25.0', '^1.26.0'],
      ['^1.25.0', '^1.26.0', '^1.26.0'],
      ['1.25.0', 'workspace:*', '1.25.0'],
    ] as const) {
      const both = older()
      both.dependencies!['@otwdesign/cli'] = listed
      both.devDependencies!['@otwdesign/cli'] = development
      expect(repairManifest(both).commandMoved).toBe(true)
      expect(both.dependencies!['@otwdesign/cli']).toBe(stands)
    }
  })

  it('leaves the scripts alone where the site’s cms.mjs is the owner’s own, and says so', () => {
    const manifest = older()
    const before = JSON.stringify(manifest)
    expect(repairManifest(manifest, false)).toEqual({
      commandMoved: false,
      scripts: [],
      ownLauncher: true,
    })
    expect(JSON.stringify(manifest)).toBe(before)
    // With nothing of the scaffolder's left there is nothing to say either.
    expect(repairManifest({ scripts: { build: 'next build' } }, false)).toEqual({
      commandMoved: false,
      scripts: [],
    })
  })

  it('isn’t stopped by a script named as something every object has', () => {
    const manifest = JSON.parse(
      '{"scripts":{"constructor":"cms generate && next dev","__proto__":"cms generate && next build","build":"cms generate && next build"}}',
    ) as ManifestLike
    expect(repairManifest(manifest).scripts).toEqual(['build'])
    expect(manifest.scripts!.constructor).toBe('cms generate && next dev')
  })
})

describe('what `generate` says of package.json', () => {
  it('names the scripts that are still the scaffolder’s, and how they are put right', () => {
    expect(scriptsByName(older())).toEqual(['dev', 'build', 'build:deploy', 'typecheck'])
    const [line, ...more] = scriptsReport(JSON.stringify(older()))
    expect(more).toEqual([])
    expect(line).toContain(
      'the scripts dev, build, build:deploy, typecheck of package.json still start',
    )
    expect(line).toContain('Run `node cms.mjs update`: it rewrites them')
    const [one] = scriptsReport('\ufeff{"scripts":{"build":"cms generate && next build"}}')
    expect(one).toContain('the script build of package.json still starts')
    expect(one).toContain('it rewrites it to')
  })

  it('tells a site with a cms.mjs of its own to point them itself', () => {
    const [line] = scriptsReport(JSON.stringify(older()), false)
    expect(line).toContain(`Point them at the command yourself: node ${COMMAND_PATH} generate.`)
    expect(line).not.toContain('node cms.mjs update')
  })

  it('says nothing of a site made the new way, of an owner’s own scripts, or of what is no package.json', () => {
    const repaired = older()
    repairManifest(repaired)
    for (const text of [
      JSON.stringify(repaired),
      '{"scripts":{"build":"cms generate && next build && echo done","x":"npx cms migrate"}}',
      '{"scripts":"cms generate && next build"}',
      '{"scripts":null}',
      '{}',
      '[]',
      'null',
      '',
      '{"scripts":{"build":"cms generate && next build"',
    ]) {
      expect(scriptsReport(text), text).toEqual([])
    }
  })
})

describe('the site’s cms.mjs', () => {
  it('is the launcher where there is none yet, or the file `generate` wrote', async () => {
    expect(await launcherState(root)).toBe('none')
    expect(await launcherNames(root)).toBeNull()
    await write('cms.mjs', LAUNCHER)
    expect(await launcherState(root)).toBe('ours')
    expect(await launcherNames(root)).toBe(COMMAND_PATH)
    expect(ownLauncherReport('ours')).toEqual([])
    expect(ownLauncherReport('none')).toEqual([])
  })

  it('is the owner’s where it is their own file, a link or a folder, and the site is told', async () => {
    await write('real.mjs', LAUNCHER)
    for (const make of [
      () => write('cms.mjs', '// mine\n'),
      () => symlink(join(root, 'real.mjs'), join(root, 'cms.mjs')),
      () => mkdir(join(root, 'cms.mjs')),
    ]) {
      await rm(join(root, 'cms.mjs'), { recursive: true, force: true })
      await make()
      expect(await launcherState(root)).toBe('theirs')
      expect(await launcherNames(root)).toBeNull()
    }
    const [line] = ownLauncherReport('theirs')
    expect(line).toContain('does not start the cms command')
    expect(line).toContain(`node ${COMMAND_PATH} <command>`)
  })

  it('says where the site’s packages are installed: its own folder, and the one it names', async () => {
    expect(await installFolders(root)).toEqual([root])
    expect(await commandFile(root)).toBe(join(root, ...COMMAND_PATH.split('/')))
    await write('apps/site/cms.mjs', [MARKER, ...launcherLines(ABOVE), ''].join('\n'))
    const site = join(root, 'apps', 'site')
    expect(await installFolders(site)).toEqual([site, root])
    expect(await commandFile(site)).toBe(join(root, ...COMMAND_PATH.split('/')))
  })

  it('takes the folder of the command that runs it, where the site has no launcher yet', async () => {
    // The first run by its path, in a workspace that keeps its packages in its root: this
    // program, installed in the folder above, is the one running.
    const cli = fileURLToPath(new URL('..', import.meta.url))
    await mkdir(join(root, 'node_modules', '@otwdesign'), { recursive: true })
    await symlink(cli, join(root, 'node_modules', '@otwdesign', 'cli'))
    const site = join(root, 'apps', 'site')
    await mkdir(site, { recursive: true })
    expect(await installFolders(site)).toEqual([site, root])
    expect(await commandFile(site)).toBe(join(root, ...COMMAND_PATH.split('/')))
  })

  it('takes no folder from a file that names none in a launcher’s form, or that is the owner’s', async () => {
    const site = join(root, 'apps', 'site')
    await write('apps/site/cms.mjs', `${MARKER}\nconst COMMAND = '../../elsewhere/cms.js'\n`)
    expect(await launcherNames(site)).toBeNull()
    expect(await installFolders(site)).toEqual([site])
    // Without the marker the file is the owner's, whatever it says.
    await write('apps/site/cms.mjs', `const COMMAND = '${ABOVE}'\n`)
    expect(await launcherNames(site)).toBeNull()
    expect(await installFolders(site)).toEqual([site])
  })
})

// Lines as people and tools write them. The first list holds what three readers of
// spellings missed between them, each started by a real sh, make, npm or Docker.
const HOLD = [
  'cms migrate',
  'npx cms update',
  'bunx cms generate',
  'cms --no-backup migrate',
  'cms $X',
  'if ! cms --no-backup migrate; then exit 1; fi',
  'for c in generate migrate; do cms $c; done',
  'if cms "$@"; then echo ok; fi',
  '{ cms $X; }',
  'eval cms',
  'trap cms EXIT',
  '2>&1 cms $X',
  'cms>/dev/null',
  'node_modules/.bin//cms',
  'cd node_modules/.bin && ./cms',
  'npx npm:cms@9.9.9',
  'exec cms "$@"',
  'OUT=$(cms --dry-run migrate)',
  'time cms $X',
  'echo migrate | xargs cms',
  'web: cms --port $PORT serve',
  'entrypoint: cms',
  'command: ["cms"]',
  'sh "cms ${params.STEP}"',
  '$ cms migrate',
  'ENTRYPOINT ["npx", "cms", "migrate"]',
  'RUN ["/bin/sh","-c","if cms --dry-run migrate; then true; fi"]',
  'RUN { cms $STEP; }',
  'CMS=cms; $CMS generate',
  'Run `cms update` on the server.',
  '(cms)',
  'cms',
  '\tcms\tmigrate',
  'ExecStart=/usr/bin/env cms serve',
  '  @npx cms migrate',
  'npx cms \\',
  // A line that starts nothing holds the word too: it is the owner who judges.
  'docker compose run --rm cms migrate',
  'git commit -m "cms update"',
  'Description=cms serve for example.com',
]
const HOLD_NOT = [
  'node cms.mjs migrate',
  'node node_modules/@otwdesign/cli/bin/cms.js update',
  'cat cms.config.json',
  'uses: ./.github/workflows/cms-update.yml',
  'cookie: cms_session=abc',
  'CMS_SECRET=x CMS_TRUST_PROXY=1',
  'OTW CMS 1.26.0',
  'npx create-otw-cms my-site',
  "import { site } from '@/cms/site.generated'",
  'rm -rf .cms/releases',
  'https://example.com/cms/admin',
  'mycms migrate',
  'cmsx migrate',
  'acme-cms deploy',
  'npm install @acme/cms-tools',
  '',
]

describe('a line that holds the word', () => {
  it.each(HOLD)('does: %s', (line) => {
    expect(mentions(line)).toBe(true)
  })
  it.each(HOLD_NOT)('does not: %s', (line) => {
    expect(mentions(line)).toBe(false)
  })

  it('is the line the search it prints finds, run by a real grep', async () => {
    const lines = [...HOLD, ...HOLD_NOT]
    await write('lines.txt', `${lines.join('\n')}\n`)
    await write('node_modules/pkg/readme.txt', 'cms migrate\n')
    await write('.next/trace.txt', 'cms migrate\n')
    const ran = spawnSync('sh', ['-c', SEARCH], { cwd: root, encoding: 'utf8' })
    const found = ran.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => /^\.\/lines\.txt:(\d+):/.exec(line)?.[1])
    // Every line it printed is of the one file: what is installed or built is left out.
    expect(found.every((at) => at !== undefined)).toBe(true)
    expect(found.map(Number)).toEqual(lines.flatMap((line, i) => (mentions(line) ? [i + 1] : [])))
    expect(found).toHaveLength(HOLD.length)
  })

  it('takes no longer than a line is long', () => {
    for (const piece of ['cms', 'cms.', '-cms', 'cms cms-', ' cms/', '.cms ', 'cmscms']) {
      const line = piece.repeat(Math.ceil(400_000 / piece.length))
      const start = performance.now()
      mentions(line)
      expect(performance.now() - start, piece).toBeLessThan(200)
    }
  })
})

describe('findMentions', () => {
  it('finds the lines of a site’s scripts and of its files of text, whatever they are called', async () => {
    await write(
      'package.json',
      JSON.stringify({
        scripts: {
          build: 'cms generate && next build',
          start: 'node cms.mjs serve',
          lint: 'eslint .',
          release: 'if ! cms --no-backup migrate; then exit 1; fi',
        },
      }),
    )
    await write('Dockerfile', 'FROM node:22\nRUN if ! cms --no-backup migrate; then exit 1; fi\n')
    await write('deploy/release.mk', 'deploy:\n\t@npx cms migrate\n')
    await write('docs/deploy.html', '<pre>\nnpx cms update\n</pre>\n')
    await write('deploy.yml.example', 'run: npx cms update --commit\n')
    await write('Procfile', 'web: cms --port $PORT serve\r\nrelease: node cms.mjs migrate\r\n')
    await write('.github/workflows/cms-update.yml', 'steps:\n  - run: npx cms update --commit\n')
    // As Windows tools save text: two bytes a letter, behind a mark.
    await write(
      'scripts/deploy.ps1',
      Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from('# deploy\r\nnpx cms migrate\r\n', 'utf16le'),
      ]),
    )
    await write('run.cmd', '\ufeffnpx cms %*\n')

    const { found, read, left } = await findMentions(root)
    expect(found.map(({ where, text }) => `${where} | ${text}`).sort()).toEqual(
      [
        'package.json, scripts.build | cms generate && next build',
        'package.json, scripts.release | if ! cms --no-backup migrate; then exit 1; fi',
        'Dockerfile:2 | RUN if ! cms --no-backup migrate; then exit 1; fi',
        'deploy/release.mk:2 | @npx cms migrate',
        'docs/deploy.html:2 | npx cms update',
        'deploy.yml.example:1 | run: npx cms update --commit',
        'Procfile:1 | web: cms --port $PORT serve',
        '.github/workflows/cms-update.yml:2 | - run: npx cms update --commit',
        'scripts/deploy.ps1:2 | npx cms migrate',
        // The mark a Windows editor puts first is no part of the line.
        'run.cmd:1 | npx cms %*',
      ].sort(),
    )
    expect(read).toBe(9)
    expect(left).toEqual([])
  })

  it('leaves the site’s code, its installs, its secrets, what it wrote itself and what is no text', async () => {
    await write('package.json', '{"scripts":{}}')
    for (const file of [
      'node_modules/pkg/README.md',
      '.git/hooks/pre-commit',
      '.next/server/app.js',
      '.cms/releases/1/Dockerfile',
      'src/lib/run.ts',
      'app/page.tsx',
      'content/post.md',
      'TESTS/deploy.sh',
      '.env',
      '.env.production',
      '.envrc',
      'pnpm-lock.yaml',
      'package-lock.json',
      'packages/other/package.json',
      'cms.config.json',
      'build.log',
    ]) {
      await write(file, 'npx cms migrate\n')
    }
    await write('cms.mjs', LAUNCHER)
    await write('proxy.ts', `${MARKER}\n// npx cms migrate\n`)
    await write(
      'logo.png',
      Buffer.concat([Buffer.from([0x89, 0x50, 0, 0]), Buffer.from('\nnpx cms migrate\n')]),
    )
    const { found, read, left } = await findMentions(root)
    expect(found).toEqual([])
    // package.json alone: nothing else was text an owner wrote a command into.
    expect(read).toBe(1)
    expect(left).toEqual([])
  })

  it('follows no link, opens no pipe, and names what it could not or would not read', async () => {
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'cms-site-check-outside-')))
    try {
      await writeFile(join(outside, 'deploy.sh'), 'npx cms migrate\n')
      await symlink(join(outside, 'deploy.sh'), join(root, 'deploy.sh'))
      await symlink(outside, join(root, 'ops'))
      execFileSync('mkfifo', [join(root, 'Makefile')])
      await write('big.txt', `${'x'.repeat(512 * 1024)}\nnpx cms migrate\n`)
      await write('locked.sh', 'npx cms migrate\n')
      await chmod(join(root, 'locked.sh'), 0o000)
      await write('deploy.txt', 'npx cms migrate\n')

      const start = performance.now()
      const { found, left } = await findMentions(root)
      expect(performance.now() - start).toBeLessThan(2000)
      expect(found.map(({ where }) => where)).toEqual(['deploy.txt:1'])
      expect(left).toContain('deploy.sh (a link)')
      expect(left).toContain('ops (a link)')
      expect(left).toContain('big.txt (longer than 512 kB)')
      // Whoever runs as root can open anything.
      if (userInfo().uid !== 0) expect(left).toContain('locked.sh (could not be opened)')
    } finally {
      await chmod(join(root, 'locked.sh'), 0o600).catch(() => {})
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('is not kept from the files beside a large folder, and says what it left of that one', async () => {
    // A folder of pages or of translations, in name order before the workflow the
    // scaffolder itself wrote.
    await write('package.json', '{}')
    await mkdir(join(root, 'docs'))
    await mkdir(join(root, 'locales'))
    await Promise.all(
      Array.from({ length: 260 }, async (_, i) => {
        const name = String(i).padStart(3, '0')
        await writeFile(join(root, 'docs', `page-${name}.md`), 'Run `npx cms update`.\n')
        await writeFile(join(root, 'locales', `l${name}.json`), '{"cms":"CMS"}\n')
      }),
    )
    await write('.github/workflows/cms-update.yml', 'steps:\n  - run: npx cms update --commit\n')
    await write('zz/deploy.sh', 'npx cms migrate\n')

    const { found, left } = await findMentions(root)
    const places = found.map(({ where }) => where)
    expect(places).toContain('.github/workflows/cms-update.yml:2')
    expect(places).toContain('zz/deploy.sh:1')
    expect(places).toContain('docs/page-199.md:1')
    expect(places).not.toContain('docs/page-200.md:1')
    expect(left).toContain('docs/ (60 files after its first 200)')
    expect(left).toContain('locales/ (60 files after its first 200)')
  })

  it('stops at a bound for the whole site, and names the folders it did not look into', async () => {
    // Two thousand folders and more, before the one that holds a line.
    await Promise.all(
      Array.from({ length: 2100 }, (_, i) => mkdir(join(root, `f${String(i).padStart(4, '0')}`))),
    )
    await write('zz/deploy.sh', 'npx cms migrate\n')
    const start = performance.now()
    const { found, left } = await findMentions(root)
    expect(performance.now() - start).toBeLessThan(5000)
    expect(found).toEqual([])
    expect(left).toContain('zz/ (not looked into: this site holds more than is read at once)')
    expect(left).toContain('f2099/ (not looked into: this site holds more than is read at once)')
    expect(left).not.toContain(
      'f0010/ (not looked into: this site holds more than is read at once)',
    )
  })

  it('looks six folders down, and names the folder it stopped at', async () => {
    await write('a/b/c/d/e/f/deep.sh', 'npx cms migrate\n')
    await write('a/b/c/d/e/f/g/deeper.sh', 'npx cms migrate\n')
    const { found, left } = await findMentions(root)
    expect(found.map(({ where }) => where)).toEqual(['a/b/c/d/e/f/deep.sh:1'])
    expect(left).toEqual(['a/b/c/d/e/f/g/ (more than six folders down)'])
  })

  it('looks at no more of a line than a person writes', async () => {
    await write('long.txt', `${'x '.repeat(2001)}cms migrate\n${'x '.repeat(1990)}cms migrate\n`)
    expect((await findMentions(root)).found.map(({ where }) => where)).toEqual(['long.txt:2'])
  })

  it('reads a folder that is no site without complaint', async () => {
    expect(await findMentions(root)).toEqual({ found: [], read: 0, left: [] })
    await write('package.json', '{"scripts":{"build":"cms generate"')
    expect(await findMentions(root)).toEqual({ found: [], read: 0, left: [] })
  })
})

describe('what an owner who asked is told', () => {
  it('shows each line, says they are theirs to judge, what was not read, and a search', async () => {
    const lines = mentionsReport({
      found: [
        { where: 'Dockerfile:3', text: 'RUN npx cms migrate' },
        { where: 'README.md:9', text: 'Never run `npx cms update` outside the site.' },
      ],
      read: 12,
      left: ['deploy.sh (a link)'],
    })
    expect(lines[0]).toContain('cms: 2 lines of this site’s files hold the word cms by itself.')
    expect(lines[0]).toContain('They are for you to judge')
    expect(lines[0]).toContain('start the site’s own file there: `node cms.mjs …`')
    expect(lines.slice(1, 3)).toEqual([
      '  Dockerfile:3: RUN npx cms migrate',
      '  README.md:9: Never run `npx cms update` outside the site.',
    ])
    expect(lines[3]).toContain('the scripts of package.json and 11 files of text')
    expect(lines[3]).toContain('Left unread here: deploy.sh (a link).')
    expect(lines[3]).toContain('a systemd unit, a deploy script on a server')
    expect(lines[4]).toBe(`cms: to search everything yourself: ${SEARCH}`)
    expect(lines).toHaveLength(5)
  })

  it('never says none is left: with nothing found it says what it read, and what it did not', () => {
    const lines = mentionsReport({ found: [], read: 1, left: [] })
    expect(lines[0]).toBe('cms: no line in the 1 file read here holds the word cms by itself.')
    expect(lines[1]).toContain('Not read: node_modules, .git, .next')
    expect(lines[1]).not.toContain('Left unread here')
    expect(lines[2]).toContain(SEARCH)
    expect(lines.join('\n')).not.toMatch(/none (is )?left|nothing left|every line/i)
  })

  it('points a site whose cms.mjs is its own at the command’s path, not at that file', () => {
    const [line] = mentionsReport(
      { found: [{ where: 'Dockerfile:3', text: 'RUN npx cms migrate' }], read: 2, left: [] },
      false,
    )
    expect(line).toContain(`start it by its path there: node ${COMMAND_PATH} …`)
    expect(line).not.toContain('node cms.mjs')
    expect(line).toContain('1 line of this site’s files holds')
  })

  it('shows a bounded number of lines, however many there are', () => {
    const found = Array.from({ length: 6000 }, (_, i) => ({
      where: `docs/runbook-${i % 100}.md:${i}`,
      text: `npx cms migrate ${'x'.repeat(500)}`,
    }))
    const left = Array.from({ length: 500 }, (_, i) => `folder-${i}/ (a link)`)
    const lines = mentionsReport({ found, read: 101, left })
    expect(lines).toHaveLength(44)
    expect(lines[41]).toBe('  … and 5960 more, in 100 files.')
    expect(lines[42]).toContain('folder-11/ (a link) and 488 more.')
    expect(lines.join('\n').length).toBeLessThan(12_000)
  })

  it('prints a site’s text without what a terminal would act on', () => {
    const lines = mentionsReport({
      found: [{ where: 'a\u001b[2Jb.sh:1', text: 'npx cms\u0007 \u202emigrate\u2028x\r\ny' }],
      read: 2,
      left: ['c\u001b]0;x\u0007d (a link)'],
    })
    // eslint-disable-next-line no-control-regex
    expect(lines.join('\n').replaceAll('\n', '')).not.toMatch(/[\u0000-\u001f\u007f\u202e\u2028]/)
    expect(printable('a\tb')).toBe('a?b')
    expect(printable('x'.repeat(200))).toHaveLength(160)
  })
})

describe('what the list prints of a line', () => {
  it('hides the password of an address and the value of a setting named as a secret', () => {
    // A database or its user named cms puts its address on a line that holds the word, and
    // what is printed may end in a CI's log (round six's k4, finding 6).
    expect(withoutSecrets('DATABASE_URL: postgres://cms:s3cr3t@db:5432/cms')).toBe(
      'DATABASE_URL: postgres://cms:***@db:5432/cms',
    )
    expect(
      withoutSecrets('export DATABASE_URL=postgresql://cms:pw@host/cms && npx cms migrate'),
    ).toBe('export DATABASE_URL=postgresql://cms:***@host/cms && npx cms migrate')
    expect(withoutSecrets('CMS_SECRET=abc123 npx cms migrate')).toBe(
      'CMS_SECRET=*** npx cms migrate',
    )
    expect(withoutSecrets('password: "hunter2" # cms')).toBe('password: *** # cms')
    expect(withoutSecrets('API_KEY=xyz GITHUB_TOKEN=t npx cms update')).toBe(
      'API_KEY=*** GITHUB_TOKEN=*** npx cms update',
    )
    expect(withoutSecrets('npx cms migrate --no-backup')).toBe('npx cms migrate --no-backup')
  })

  it('is so in the report, and an environment file of another name is not read', async () => {
    await write('docker-compose.yml', 'DATABASE_URL: postgres://cms:s3cr3t@db:5432/cms\n')
    await write('prod.env', 'DATABASE_URL=postgres://cms:pw-second@db/cms\n')
    await write('deploy/staging.env.local', 'DATABASE_URL=postgres://cms:pw-third@db/cms\n')
    const found = await findMentions(root)
    expect(found.found.map(({ where }) => where)).toEqual(['docker-compose.yml:1'])
    const report = mentionsReport(found).join('\n')
    expect(report).toContain('postgres://cms:***@db:5432/cms')
    expect(report).not.toMatch(/s3cr3t|pw-second|pw-third/)
  })
})

describe('a launcher saved with a byte-order mark', () => {
  it('is still the launcher, and the path it names is read', async () => {
    await write('cms.mjs', `\uFEFF${[MARKER, ...launcherLines(ABOVE), ''].join('\n')}`)
    expect(await launcherState(root)).toBe('ours')
    expect(await launcherNames(root)).toBe(ABOVE)
  })
})

describe('the command the new version’s generate is started by', () => {
  it('is the site’s own install whenever it is there, whatever the launcher names', async () => {
    // After an update the new version's generate must run: a launcher still naming a folder
    // above would start that folder's, older, command (round six's k4, finding 8).
    await write('cms.mjs', [MARKER, ...launcherLines(ABOVE), ''].join('\n'))
    expect(await commandFile(root)).toBe(join(root, ...ABOVE.split('/')))
    await write(`${COMMAND_PATH}`, '')
    expect(await commandFile(root)).toBe(join(root, ...COMMAND_PATH.split('/')))
  })
})
