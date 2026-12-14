import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  checkSite,
  CMS_FILE,
  CMS_TYPED,
  cmsByFile,
  namedStartsReport,
  repairManifest,
} from '../src/site-check.ts'

// A site made before 1.26.0 starts `cms` by its name, and the package of that name on npm is
// someone else's. A note in a changelog reaches no site that only updates: the program itself
// has to find what is still written the old way, say it, and put right what it can.

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cms-site-check-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

const BY_FILE = `node ${CMS_FILE}`
const write = async (file: string, text: string) => {
  await mkdir(join(root, file, '..'), { recursive: true })
  await writeFile(join(root, file), text)
}
const manifest = (body: object) => write('package.json', `${JSON.stringify(body, null, 2)}\n`)

/** A site as `create-otw-cms` 1.25.0 made it, for npm. */
async function siteOf125() {
  await manifest({
    name: 'site',
    scripts: {
      dev: 'cms generate && next dev',
      build: 'cms generate && next build',
      'build:deploy': 'cms generate && cms migrate --no-backup && next build',
      start: 'next start',
      typecheck: 'cms generate && next typegen && tsc --noEmit',
    },
    dependencies: { '@otwdesign/next': '^1.25.0', next: '^16.4.6' },
    devDependencies: { '@otwdesign/cli': '^1.25.0', typescript: '~6.0.3' },
  })
  await write(
    'Dockerfile',
    [
      'FROM node:24-slim AS build',
      'RUN npm ci && npm run build && mkdir -p public',
      '# `cms migrate`, with the whole install the command needs.',
      'FROM build AS migrate',
      'ENTRYPOINT ["npx", "cms", "migrate"]',
      'CMD ["node", "server.js"]',
      '',
    ].join('\n'),
  )
  await write(
    '.github/workflows/cms-update.yml',
    [
      'jobs:',
      '  update:',
      '    steps:',
      '      - name: Update',
      '        run: |',
      '          if [ -n "$ADD_PLUGIN" ]; then',
      '            npx cms plugin add "$ADD_PLUGIN" --commit',
      '          elif [ -n "$REMOVE_PLUGIN" ]; then',
      '            npx cms plugin remove "$REMOVE_PLUGIN" --commit',
      '          else',
      '            npx cms update $PACKAGES $PLUGINS_ONLY --commit',
      '          fi',
      '',
    ].join('\n'),
  )
  await write(
    'README.md',
    [
      '# site',
      '- **Your own server:** `npx cms serve` (instead of `npm run build`).',
      '```sh',
      'npx cms update --check   # what is new',
      'npx cms migrate',
      '```',
      'The files whose first line says `@generated`: `cms generate` writes them.',
      '',
    ].join('\r\n'),
  )
}

describe('checkSite', () => {
  it('finds every place a site made before 1.26.0 starts cms by its name', async () => {
    await siteOf125()
    const found = await checkSite(root)
    expect(found.map(({ where, repaired }) => [where, repaired])).toEqual([
      ['package.json', true],
      ['package.json, scripts.dev', true],
      ['package.json, scripts.build', true],
      ['package.json, scripts.build:deploy', true],
      ['package.json, scripts.typecheck', true],
      ['Dockerfile:5', false],
      ['README.md:2', false],
      ['README.md:4', false],
      ['README.md:5', false],
      ['.github/workflows/cms-update.yml:7', false],
      ['.github/workflows/cms-update.yml:9', false],
      ['.github/workflows/cms-update.yml:11', false],
    ])
    expect(found.find((start) => start.where === 'Dockerfile:5')!.text).toBe(
      'ENTRYPOINT ["npx", "cms", "migrate"]',
    )
  })

  it('knows the spellings of every runner that looks a command up by name', async () => {
    await manifest({ name: 'site', dependencies: { '@otwdesign/cli': '^1.26.0' } })
    const named = [
      'npx cms update',
      'npx --no cms update',
      'npx --yes -- cms update',
      'bunx cms migrate',
      'bunx --no-install cms migrate',
      'bun x cms migrate',
      'pnpm cms migrate',
      'pnpm exec cms migrate',
      'pnpm dlx cms migrate',
      'pnpx cms migrate',
      'yarn cms migrate',
      'yarn dlx cms migrate',
      'npm exec cms migrate',
      'npm exec -- cms migrate',
      'ExecStart=/usr/bin/npx cms serve --port 3000',
      'ENTRYPOINT ["pnpm", "cms", "migrate"]',
      'ENTRYPOINT ["bunx", "--no-install", "cms", "migrate"]',
    ]
    const fine = [
      `${BY_FILE} update`,
      `ENTRYPOINT ["node", "${CMS_FILE}", "migrate"]`,
      `${CMS_TYPED} update`,
      'pnpm otw-cms migrate',
      'bunx otw-cms migrate',
      'npx cms-tool build',
      'npx create-otw-cms my-site',
      'the cms command, `cms generate`, writes them',
      'yarn add @otwdesign/cli',
      'Never run a bare `npx cms`: the package of that name is someone else’s.',
      'Don’t start it as `npx cms` or `bunx cms`.',
    ]
    await write('README.md', [...named, ...fine].join('\n'))
    const found = await checkSite(root)
    expect(found.map((start) => start.text)).toEqual(named)
    expect(found.every((start) => !start.repaired)).toBe(true)
  })

  it('lists a script an owner wrote that starts cms by name, and doesn’t call it repaired', async () => {
    await manifest({
      name: 'site',
      scripts: {
        build: `${BY_FILE} generate && next build`,
        seed: 'cms generate && tsx scripts/seed.ts',
        release: 'next build; cms migrate',
        deploy: 'npx cms migrate && next build',
        docs: 'echo "run cms generate first"',
        cmsx: 'cmsx build',
      },
      dependencies: { '@otwdesign/cli': '^1.26.0' },
    })
    expect(await checkSite(root)).toEqual([
      {
        where: 'package.json, scripts.seed',
        text: 'cms generate && tsx scripts/seed.ts',
        repaired: false,
      },
      { where: 'package.json, scripts.release', text: 'next build; cms migrate', repaired: false },
      {
        where: 'package.json, scripts.deploy',
        text: 'npx cms migrate && next build',
        repaired: false,
      },
    ])
  })

  it('finds nothing in a site made the new way, or in a folder that is no site', async () => {
    expect(await checkSite(root)).toEqual([])
    await manifest({
      name: 'site',
      scripts: { build: `${BY_FILE} generate && next build`, start: 'next start' },
      dependencies: { '@otwdesign/cli': '^1.26.0' },
    })
    await write('Dockerfile', `ENTRYPOINT ["node", "${CMS_FILE}", "migrate"]\n`)
    await write('README.md', `Run \`${CMS_TYPED} update\`. Never \`npx cms\`.\n`)
    await write('.github/workflows/cms-update.yml', `run: ${BY_FILE} update --commit\n`)
    expect(await checkSite(root)).toEqual([])
    expect(namedStartsReport([], BY_FILE)).toEqual([])
    // A package.json nobody can read is the package manager's to complain about.
    await write('package.json', '{ not json')
    expect(await checkSite(root)).toEqual([])
  })

  it('reads no file longer than a person writes', async () => {
    await manifest({ name: 'site' })
    await write('README.md', `${'npx cms update\n'.repeat(40_000)}`)
    expect(await checkSite(root)).toEqual([])
  })
})

describe('what a site is told', () => {
  it('names each place, says what update will do and what is the owner’s to change', async () => {
    await siteOf125()
    const lines = namedStartsReport(await checkSite(root), BY_FILE)
    expect(lines[0]).toContain('still starts the cms command by its name in 12 places')
    expect(lines[0]).toContain('someone else’s')
    expect(lines).toContain('  Dockerfile:5: ENTRYPOINT ["npx", "cms", "migrate"]')
    expect(lines).toContain('  package.json, scripts.build: cms generate && next build')
    const [mine, yours] = lines.slice(-2)
    expect(mine).toContain(`run \`${CMS_TYPED} update\` once more`)
    expect(mine).toContain('(5 of the above)')
    expect(yours).toContain('the other 7 are yours to change')
    expect(yours).toContain(`\`${BY_FILE} …\``)
    expect(yours).toContain('systemd unit')
  })

  it('says only what applies', () => {
    const one = namedStartsReport(
      [{ where: 'Dockerfile:5', text: 'ENTRYPOINT ["npx", "cms", "migrate"]', repaired: false }],
      BY_FILE,
    )
    expect(one[0]).toContain('in 1 place.')
    expect(one.at(-1)).toContain('these 1 is yours to change')
    expect(one.join('\n')).not.toContain('once more')
  })
})

describe('repairManifest', () => {
  it('moves the package and rewrites the scaffolder’s own scripts, and says which', () => {
    const body = {
      scripts: {
        dev: 'cms generate && next dev',
        build: 'cms generate && next build && echo done',
        typecheck: 'cms generate && next typegen && tsc --noEmit',
      },
      dependencies: { next: '^16.4.6' },
      devDependencies: { '@otwdesign/cli': '^1.25.0' },
    }
    expect(repairManifest(body, BY_FILE)).toEqual({
      commandMoved: true,
      scripts: ['dev', 'typecheck'],
    })
    expect(body).toEqual({
      scripts: {
        dev: `${BY_FILE} generate && next dev`,
        build: 'cms generate && next build && echo done',
        typecheck: `${BY_FILE} generate && next typegen && tsc --noEmit`,
      },
      dependencies: { next: '^16.4.6', '@otwdesign/cli': '^1.25.0' },
    })
    expect(repairManifest(body, BY_FILE)).toEqual({ commandMoved: false, scripts: [] })
  })
})

describe('cmsByFile', () => {
  it('is the file in the site’s own node_modules, and that path where nothing is installed yet', async () => {
    expect(cmsByFile(root)).toBe(BY_FILE)
    await write(CMS_FILE, '')
    expect(cmsByFile(root)).toBe(BY_FILE)
  })

  it('is the file where a workspace’s package manager hoisted it, by its path from the site', async () => {
    // npm puts a workspace member's packages in the folder above: the site's own folder has
    // no node_modules/@otwdesign/cli, and a script that named it there would find nothing.
    await write('node_modules/@otwdesign/cli/package.json', '{"name":"@otwdesign/cli"}')
    await write('node_modules/@otwdesign/cli/bin/cms.js', '')
    await write('site/package.json', '{"name":"site"}')
    expect(cmsByFile(join(root, 'site'))).toBe('node ../node_modules/@otwdesign/cli/bin/cms.js')
  })
})
