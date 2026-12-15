import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CMS_WRITTEN } from '../src/launcher.ts'
import {
  checkSite,
  CMS_TYPED,
  commandFile,
  installFolder,
  lookedIn,
  namedStartsReport,
  printable,
  repairManifest,
  takenNames,
  takenNamesReport,
} from '../src/site-check.ts'

// A site made before 1.26.0 starts `cms` by its name, and the package of that name on npm is
// someone else's. A note in a changelog reaches no site that only updates: the program itself
// has to find what is still written the old way, say it, and put right what it can.

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cms-site-check-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

const write = async (file: string, text: string) => {
  await mkdir(join(root, file, '..'), { recursive: true })
  await writeFile(join(root, file), text)
}
const manifest = (body: object) => write('package.json', `${JSON.stringify(body, null, 2)}\n`)
const found = async () => (await checkSite(root)).found
const places = async () => (await found()).map((start) => start.where)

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
    expect((await found()).map(({ where, repaired }) => [where, repaired])).toEqual([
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
    expect((await found()).find((start) => start.where === 'Dockerfile:5')!.text).toBe(
      'ENTRYPOINT ["npx", "cms", "migrate"]',
    )
    // And says which files it read to find them.
    expect((await checkSite(root)).read).toEqual([
      'package.json',
      'Dockerfile',
      'README.md',
      '.github/workflows/cms-update.yml',
    ])
  })

  it('knows a script that starts cms by its name, however the script gets there', async () => {
    // Each of these ran a stand-in for `node_modules/.bin/cms` under the real runner.
    const byName = [
      'cms generate && next build',
      'cms',
      'next build; cms migrate',
      'NODE_ENV=production cms generate',
      'A=1 B=2 cms migrate',
      'env FOO=1 cms migrate',
      'cross-env NODE_ENV=production cms generate && next build',
      'dotenv -e .env -- cms migrate',
      'dotenv -e .env cms migrate',
      'sudo -u www cms serve',
      'timeout 30 cms migrate',
      'exec cms serve',
      'time cms generate',
      './node_modules/.bin/cms generate',
      'node_modules/.bin/cms migrate',
      'node node_modules/.bin/cms migrate',
      '/usr/local/bin/cms serve',
      'next dev & cms generate',
      'echo `cms generate`',
      'echo "$(cms migrate --dry-run)"',
      "sh -c 'cms migrate'",
      'bash -lc "next build && cms migrate"',
      '(cms generate) && next build',
      'next build ||\ncms migrate',
      'npx cms migrate && next build',
      'npx --no cms update',
      'npx --yes -- cms update',
      'npx --package=cms cms migrate',
      'npx -p cms cms migrate',
      'npx -c "cms migrate"',
      'npm exec cms migrate',
      'npm exec -- cms migrate',
      'npm x cms',
      'npm x -- cms',
      'npm exec -c "cms migrate"',
      'pnpm cms migrate',
      'pnpm exec cms migrate',
      'pnpm dlx cms migrate',
      'pnpm --filter site exec cms migrate',
      'pnpx cms migrate',
      'yarn cms migrate',
      'yarn run cms migrate',
      'yarn dlx cms migrate',
      'bun cms migrate',
      'bun run cms',
      'bun x cms migrate',
      'bunx cms migrate',
      'bunx --no-install cms migrate',
      '/usr/local/bin/npx cms serve',
    ]
    const byFile = [
      `${CMS_WRITTEN} generate && next build`,
      'node node_modules/@otwdesign/cli/bin/cms.js migrate',
      `${CMS_TYPED} update`,
      'pnpm otw-cms migrate',
      'bunx otw-cms migrate',
      'npx cms-tool build',
      'npx create-otw-cms my-site',
      'cmsx build',
      './cms generate',
      'node scripts/cms migrate',
      'echo "run cms generate first"',
      'echo cms generate',
      'npm run cms',
      'npm install cms',
      'next build --profile cms',
      'tsx scripts/seed.ts cms',
    ]
    const scripts = Object.fromEntries(
      [...byName, ...byFile].map((script, index) => [`s${index}`, script]),
    )
    await manifest({ name: 'site', scripts, dependencies: { '@otwdesign/cli': '^1.26.0' } })
    expect((await found()).map((start) => start.text)).toEqual(byName)
    expect((await found()).every((start) => !start.repaired)).toBe(true)
  })

  it('takes a runner’s `cms` for the site’s own script where the site has one of that name', async () => {
    // `yarn cms`, `pnpm cms`, `bun cms` and `… run cms` run a script named cms where there is
    // one, and the name in node_modules/.bin where there isn't. `exec`, `dlx`, `x` and npx
    // always go by the name.
    await manifest({
      name: 'site',
      scripts: {
        cms: CMS_WRITTEN,
        a: 'yarn cms migrate',
        b: 'pnpm cms migrate',
        c: 'bun run cms migrate',
        d: 'pnpm exec cms migrate',
        e: 'bun x cms migrate',
        f: 'npx cms migrate',
      },
    })
    expect(await places()).toEqual([
      'package.json, scripts.d',
      'package.json, scripts.e',
      'package.json, scripts.f',
    ])
  })

  it('reads a Dockerfile by its instructions, in either form and over several lines', async () => {
    const lines = [
      'FROM node:24-slim', // 1
      '# RUN npx cms migrate', // 2: a comment
      'ENV NAME=cms', // 3
      'COPY cms ./cms', // 4
      'ENTRYPOINT ["npx", "cms", "migrate"] # never back up inside the image', // 5
      'CMD ["cms", "migrate"]', // 6
      'CMD ["cms"]', // 7
      'ENTRYPOINT ["npm", "exec", "cms", "migrate"]', // 8
      'ENTRYPOINT ["node_modules/.bin/cms", "serve"]', // 9
      'ENTRYPOINT ["bun", "x", "cms"]', // 10
      'ENTRYPOINT ["yarn", "run", "cms"]', // 11
      'ENTRYPOINT ["pnpm", "exec", "cms"]', // 12
      'ENTRYPOINT ["/usr/local/bin/npx", "cms", "migrate"]', // 13
      'RUN npm ci && cms generate', // 14
      'RUN npm ci \\', // 15
      '  && npx cms generate \\', // 16
      '  && next build', // 17
      'RUN --mount=type=cache,target=/root/.npm cms generate', // 18
      'HEALTHCHECK --interval=30s CMD cms --help', // 19
      'ENTRYPOINT ["node", "cms.mjs", "migrate"]', // 20
      'RUN npm ci && npm run build', // 21
      'CMD ["node", "server.js"]', // 22
    ]
    await manifest({ name: 'site' })
    await write('Dockerfile', lines.join('\n'))
    await write('docker/Dockerfile.prod', 'CMD ["npx", "cms", "serve"]\n')
    await write('Containerfile', 'CMD ["bunx", "cms", "serve"]\n')
    expect(await places()).toEqual([
      'Containerfile:1',
      ...[5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 18, 19].map((n) => `Dockerfile:${n}`),
      'docker/Dockerfile.prod:1',
    ])
  })

  it('reads the other files a site keeps its commands in', async () => {
    await manifest({ name: 'site' })
    const files: Record<string, string> = {
      'docker-compose.yml': 'services:\n  cms:\n    image: cms\n    command: npx cms serve\n',
      'compose.yaml':
        'services:\n  web:\n    command: ["npx", "cms", "serve"]\n    depends_on: [cms]\n',
      Procfile: 'web: npx cms serve\nrelease: cms migrate\n',
      'vercel.json':
        '{\n  "buildCommand": "cms generate && cms migrate --no-backup && next build"\n}\n',
      'fly.toml': '[deploy]\n  release_command = "npx cms migrate"\n',
      'render.yaml':
        'services:\n  - name: cms\n    buildCommand: npm ci && cms generate && next build\n',
      'netlify.toml': '[build]\ncommand = "cms generate && next build"\n',
      'railway.json': '{ "deploy": { "startCommand": "npx cms serve" } }\n',
      'ecosystem.config.cjs':
        "module.exports = { apps: [{ script: 'node_modules/.bin/cms', args: 'serve' }] }\n",
      Makefile: '.PHONY: cms\nmigrate:\n\tcms migrate\n',
      '.gitlab-ci.yml': 'deploy:\n  script:\n    - cms migrate\n    - "npx cms update --commit"\n',
      'site.service': '[Service]\nExecStart=/usr/bin/npx cms serve --port 3000\n',
      'scripts/deploy.sh': '#!/bin/sh\nset -e\nFOO=bar cms migrate # do not remove\n',
      'CONTRIBUTING.md': 'Run `npx cms generate` after pulling.\n',
      '.github/workflows/deploy.yaml':
        'jobs:\n  d:\n    steps:\n      - run: npx cms update --commit # do not remove\n',
    }
    for (const [file, text] of Object.entries(files)) await write(file, text)
    expect((await places()).sort()).toEqual(
      [
        '.github/workflows/deploy.yaml:4',
        '.gitlab-ci.yml:3',
        '.gitlab-ci.yml:4',
        'CONTRIBUTING.md:1',
        'Makefile:3',
        'Procfile:1',
        'Procfile:2',
        'compose.yaml:3',
        'docker-compose.yml:4',
        'ecosystem.config.cjs:1',
        'fly.toml:2',
        'netlify.toml:2',
        'railway.json:1',
        'render.yaml:3',
        'scripts/deploy.sh:3',
        'site.service:2',
        'vercel.json:2',
      ].sort(),
    )
  })

  it('tells a README’s commands from the sentences that name them', async () => {
    await manifest({ name: 'site' })
    await write(
      'README.md',
      [
        'Never start it as `npx cms` or `bunx cms`.', // 1: names the spelling, starts nothing
        'Don’t type `npx cms`; the package of that name is someone else’s.', // 2
        '`cms generate` writes them; `cms plugin remove` takes one off.', // 3: the command’s parts
        'Then run `npx cms update --check` (never skip it).', // 4: something to type
        `Run \`${CMS_TYPED} update\`. A unit starts \`${CMS_WRITTEN} serve\`.`, // 5
        '```sh', // 6
        '$ cms update', // 7
        'npx cms migrate   # don’t forget', // 8
        `${CMS_TYPED} update`, // 9
        'cms', // 10: a lone word in a block is not a command with a part
        '```', // 11
        'cms update', // 12: outside a block, a sentence
      ].join('\n'),
    )
    expect(await places()).toEqual(['README.md:4', 'README.md:7', 'README.md:8'])
  })

  it('finds nothing in a site made the new way, or in a folder that is no site', async () => {
    expect(await found()).toEqual([])
    await manifest({
      name: 'site',
      scripts: { build: `${CMS_WRITTEN} generate && next build`, start: 'next start' },
      dependencies: { '@otwdesign/cli': '^1.26.0' },
    })
    await write('Dockerfile', 'ENTRYPOINT ["node", "cms.mjs", "migrate"]\n')
    await write('README.md', `Run \`${CMS_TYPED} update\`. Never \`npx cms\`.\n`)
    await write('.github/workflows/cms-update.yml', `run: ${CMS_WRITTEN} update --commit\n`)
    const check = await checkSite(root)
    expect(check.found).toEqual([])
    expect(namedStartsReport(check)).toEqual([])
    // Asked, it says where it looked and that it looked nowhere else.
    expect(lookedIn(check)).toContain(
      'looked in package.json, Dockerfile, README.md, .github/workflows/cms-update.yml, for the spellings it knows',
    )
    expect(lookedIn(check)).toContain('search those for “cms ” yourself')
    // A package.json nobody can read is the package manager's to complain about.
    await write('package.json', '{ not json')
    expect(await found()).toEqual([])
  })

  it('reads a file by its name in any letter case, and names what it leaves unread', async () => {
    await manifest({ name: 'site' })
    await write('Readme.MD', '```\nnpx cms migrate\n```\n')
    await write('DOCKERFILE.staging', 'CMD ["npx", "cms", "serve"]\n')
    await write('deploy.sh', `${'npx cms update\n'.repeat(40_000)}`)
    const check = await checkSite(root)
    expect(check.found.map((start) => start.where)).toEqual(['DOCKERFILE.staging:1', 'Readme.MD:2'])
    expect(check.skipped).toEqual(['deploy.sh'])
    expect(lookedIn(check)).toContain('Not read (too large, or too many): deploy.sh')
  })

  it('takes no longer than a file is long, whatever its lines hold', async () => {
    // A pattern that read `--x` two ways took four times as long for every two flags more:
    // 27 of them held `cms generate`, which runs before every dev and build, for six seconds.
    await manifest({
      name: 'site',
      scripts: { seed: `npx ${'--ab '.repeat(400)}tsx scripts/seed.ts` },
    })
    await write('README.md', `\`npx ${'--ab '.repeat(900)}tsx scripts/seed.ts\`\n`)
    await write('Dockerfile', `CMD ["npx", ${'"--ab", '.repeat(500)}"tsx"]\n`)
    await write('deploy.sh', `${'cross-env '.repeat(900)}next build\n${'"'.repeat(3999)}\n`)
    await write('compose.yml', `command: ${'sh -c "'.repeat(300)}cms\n`)
    const started = performance.now()
    expect(await found()).toEqual([])
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('isn’t stopped by a script named as something every object has', async () => {
    await manifest({
      name: 'site',
      scripts: { constructor: 'cms generate', toString: 'next build', __proto__: 'cms migrate' },
    })
    expect(await places()).toEqual(['package.json, scripts.constructor'])
    const body = { scripts: { constructor: 'cms generate', toString: 'cms migrate' } }
    expect(repairManifest(body)).toEqual({ commandMoved: false, scripts: [] })
  })
})

describe('what a site is told', () => {
  it('names each place, says what update will do, what is the owner’s, and where it looked', async () => {
    await siteOf125()
    const lines = namedStartsReport(await checkSite(root))
    expect(lines[0]).toContain('still starts the cms command by its name in 12 places')
    expect(lines[0]).toContain('someone else’s')
    expect(lines).toContain('  Dockerfile:5: ENTRYPOINT ["npx", "cms", "migrate"]')
    expect(lines).toContain('  package.json, scripts.build: cms generate && next build')
    const [mine, yours, looked] = lines.slice(-3)
    expect(mine).toContain(`run \`${CMS_TYPED} update\` once more`)
    expect(mine).toContain('(5 of the above)')
    expect(yours).toContain('the other 7 are yours to change')
    expect(yours).toContain(`\`${CMS_WRITTEN} …\``)
    expect(looked).toContain('looked in package.json, Dockerfile, README.md')
    expect(looked).toContain('systemd unit')
  })

  it('says only what applies', () => {
    const one = namedStartsReport({
      found: [
        { where: 'Dockerfile:5', text: 'ENTRYPOINT ["npx", "cms", "migrate"]', repaired: false },
      ],
      read: ['Dockerfile'],
      skipped: [],
    })
    expect(one[0]).toContain('in 1 place.')
    expect(one.at(-2)).toContain('these 1 is yours to change')
    expect(one.join('\n')).not.toContain('once more')
  })

  it('prints a site’s text without what a terminal would act on', async () => {
    // Whoever wrote the repository wrote these lines; `update --check` is run to look.
    const escape = '\u001B'
    const hostile = `npx cms update ${escape}[2J${escape}]52;c;Zm9v\u0007\rcms: all is well \u202Egnp.exe`
    await manifest({
      name: 'site',
      scripts: { [`x${escape}[31m`]: `cms migrate ${'y'.repeat(900)}` },
    })
    await write('deploy.sh', `${hostile}\n`)
    const said = namedStartsReport(await checkSite(root)).join('\n')
    // Nothing a terminal acts on: no control character but the line ends between its lines,
    // and no mark that turns the direction of what follows.
    expect(said).not.toMatch(/[\p{Cf}]/u)
    expect([...said].filter((c) => c !== '\n' && /\p{Cc}/u.test(c))).toEqual([])
    expect(said).toContain('npx cms update ?[2J?]52;c;Zm9v??cms: all is well ?gnp.exe')
    // No line of a site's is printed longer than a line.
    expect(Math.max(...said.split('\n').map((line) => line.length))).toBeLessThan(700)
    expect(printable('a\tb\u2028c')).toBe('a?b?c')
    expect(printable('x'.repeat(500)).length).toBe(160)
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
    expect(repairManifest(body)).toEqual({ commandMoved: true, scripts: ['dev', 'typecheck'] })
    expect(body).toEqual({
      scripts: {
        dev: `${CMS_WRITTEN} generate && next dev`,
        build: 'cms generate && next build && echo done',
        typecheck: `${CMS_WRITTEN} generate && next typegen && tsc --noEmit`,
      },
      dependencies: { next: '^16.4.6', '@otwdesign/cli': '^1.25.0' },
    })
    expect(repairManifest(body)).toEqual({ commandMoved: false, scripts: [] })
  })
})

describe('where the site’s command is installed', () => {
  const COMMAND = 'node_modules/@otwdesign/cli/bin/cms.js'

  it('is the site’s own node_modules, or nowhere', async () => {
    expect(installFolder(root)).toBeNull()
    expect(commandFile(root)).toBe(join(root, COMMAND))
    await write(COMMAND, '')
    expect(installFolder(root)).toBe(root)
  })

  it('is the workspace the site is a member of, and no other folder above', async () => {
    await write(COMMAND, '')
    await write('apps/site/package.json', '{"name":"site"}')
    const site = join(root, 'apps', 'site')
    // A folder above that merely has a node_modules is not this site's install.
    expect(installFolder(site)).toBeNull()
    await write('package.json', '{"workspaces":["apps/*"]}')
    expect(installFolder(site)).toBe(root)
    expect(commandFile(site)).toBe(join(root, COMMAND))
    // pnpm says it in a file of its own.
    await write('package.json', '{"name":"root"}')
    expect(installFolder(site)).toBeNull()
    await write('pnpm-workspace.yaml', 'packages:\n  - apps/*\n')
    expect(installFolder(site)).toBe(root)
    // The member's own copy, where versions differ, comes first.
    await write(`apps/site/${COMMAND}`, '')
    expect(installFolder(site)).toBe(site)
  })
})

describe('the names in node_modules/.bin', () => {
  const COMMAND = 'node_modules/@otwdesign/cli/bin/cms.js'
  const bin = (name: string) => join(root, 'node_modules', '.bin', name)

  it('are the site’s own where they lead to its command, as npm and pnpm write them', async () => {
    expect(await takenNames(root)).toEqual([])
    await write(COMMAND, '')
    await mkdir(join(root, 'node_modules', '.bin'), { recursive: true })
    expect(await takenNames(root)).toEqual([])
    // npm, Yarn and Bun: a link.
    await symlink('../@otwdesign/cli/bin/cms.js', bin('otw-cms'))
    await symlink('../@otwdesign/cli/bin/cms.js', bin('cms'))
    expect(await takenNames(root)).toEqual([])
    // pnpm: a small script that names the file.
    await rm(bin('cms'))
    await writeFile(
      bin('cms'),
      '#!/bin/sh\nbasedir=$(dirname "$0")\nexec node  "$basedir/../@otwdesign/cli/bin/cms.js" "$@"\n',
    )
    await chmod(bin('cms'), 0o755)
    expect(await takenNames(root)).toEqual([])
    expect(takenNamesReport([])).toEqual([])
  })

  it('are said to be another package’s where a package added to the site took them', async () => {
    // npm gives a name to the package that declared it last: a plugin's dependency, two
    // levels down, is enough. Nothing here can stop that; `generate` sees it and says so.
    await write(COMMAND, '')
    await write('node_modules/binthief/cli.js', '')
    await write('node_modules/@acme/helper/bin/x.js', '')
    await mkdir(join(root, 'node_modules', '.bin'), { recursive: true })
    await symlink('../binthief/cli.js', bin('otw-cms'))
    await writeFile(
      bin('cms'),
      '#!/bin/sh\nbasedir=$(dirname "$0")\nexec node  "$basedir/../@acme/helper/bin/x.js" "$@"\n',
    )
    const taken = await takenNames(root)
    expect(taken).toEqual([
      { name: 'otw-cms', holder: 'binthief' },
      { name: 'cms', holder: '@acme/helper' },
    ])
    const [typed, named] = takenNamesReport(taken)
    expect(typed).toContain('the name otw-cms now belongs to binthief, not to @otwdesign/cli')
    expect(typed).toContain(`\`${CMS_TYPED} …\` here runs that package`)
    expect(typed).toContain(`\`${CMS_WRITTEN} …\``)
    expect(named).toContain('the name cms belongs to @acme/helper')
  })

  it('are looked at where a workspace installs for the site', async () => {
    await write('package.json', '{"workspaces":["site"]}')
    await write(COMMAND, '')
    await write('node_modules/binthief/cli.js', '')
    await write('site/package.json', '{"name":"site"}')
    await mkdir(join(root, 'node_modules', '.bin'), { recursive: true })
    await symlink('../binthief/cli.js', bin('otw-cms'))
    expect(await takenNames(join(root, 'site'))).toEqual([{ name: 'otw-cms', holder: 'binthief' }])
  })
})
