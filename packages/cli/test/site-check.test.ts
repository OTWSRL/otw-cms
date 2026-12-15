import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { generate, MARKER } from '../src/generate.ts'
import { CMS_WRITTEN, LAUNCHER_LINES } from '../src/launcher.ts'
import {
  checkSite,
  CMS_TYPED,
  commandFile,
  installFolder,
  installFolders,
  launcherState,
  lookedIn,
  namedStartsReport,
  ownLauncherReport,
  printable,
  repairManifest,
  takenNames,
  takenNamesReport,
} from '../src/site-check.ts'
import { SPELLINGS } from './script-spellings.ts'
import { LAYOUTS } from './workspace-layouts.ts'

// A site made before 1.26.0 starts `cms` by its name, and the package of that name on npm is
// someone else's. A note in a changelog reaches no site that only updates: the program itself
// has to find what is still written the old way, say it, and put right what it can.

let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'cms-site-check-')))
})
afterEach(() => rm(root, { recursive: true, force: true }))

const write = async (file: string, text: string | Buffer) => {
  await mkdir(dirname(join(root, file)), { recursive: true })
  await writeFile(join(root, file), text)
}
const manifest = (body: object) => write('package.json', `${JSON.stringify(body, null, 2)}\n`)
const found = async () => (await checkSite(root)).found
const places = async () => (await found()).map((start) => start.where)

/** Lines of a file, each with whether it starts cms by a name. */
type Lines = readonly (readonly [text: string, starts: boolean])[]
const Y = true
const N = false
const textOf = (lines: Lines) => `${lines.map(([text]) => text).join('\n')}\n`
/** The places expected of a file: its lines marked as starts. */
const starts = (file: string, lines: Lines) =>
  lines.flatMap(([, start], i) => (start ? [`${file}:${i + 1}`] : []))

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

  it('knows a script that starts cms by its name, as the real runners ran each one', async () => {
    const scripts = Object.fromEntries(SPELLINGS.map(({ script }, i) => [`s${i}`, script]))
    await manifest({ name: 'site', scripts, dependencies: { '@otwdesign/cli': '^1.26.0' } })
    const listed = new Set((await found()).map((start) => start.text))
    for (const { script, plain } of SPELLINGS) expect(listed.has(script), script).toBe(plain)
    expect(listed.size).toBe(SPELLINGS.filter(({ plain }) => plain).length)
    // None of them is the scaffolder's own text under its own name: all are the owner's.
    expect((await found()).every((start) => !start.repaired)).toBe(true)
  })

  it('takes a runner’s `cms` for the site’s own script where the site has one of that name', async () => {
    // `yarn cms`, `pnpm cms`, `bun cms` and `… run cms` run a script named cms where there is
    // one, and the name in node_modules/.bin where there isn't. `exec`, `dlx`, `x` and npx
    // always go by the name.
    const scripts = Object.fromEntries(SPELLINGS.map(({ script }, i) => [`s${i}`, script]))
    await manifest({ name: 'site', scripts: { ...scripts, cms: CMS_WRITTEN } })
    const listed = new Set((await found()).map((start) => start.text))
    for (const { script, own } of SPELLINGS) expect(listed.has(script), script).toBe(own)
    const turned = SPELLINGS.filter(({ plain, own }) => plain !== own).map(({ script }) => script)
    expect(turned).toContain('pnpm cms generate')
    expect(turned).toContain('yarn run cms migrate')
    expect(turned).not.toContain('pnpm exec cms migrate')
    expect(turned).not.toContain('npx cms')
  })

  it('does not follow a name kept in a variable, and says so', async () => {
    const missed = SPELLINGS.filter((spelling) => spelling.missed).map(({ script }) => script)
    expect(missed).toEqual(['CMS=cms; $CMS generate'])
    await manifest({ name: 'site', scripts: { build: missed[0] } })
    const check = await checkSite(root)
    expect(check.found).toEqual([])
    expect(lookedIn(check)).toContain('It doesn’t follow a name kept in a variable')
  })

  it('reads a Dockerfile’s instructions, where the name alone is a start too', async () => {
    const lines: Lines = [
      ['FROM node:24-slim AS build', N],
      ['WORKDIR /srv/cms', N],
      ['COPY cms.config.json .', N],
      ['COPY cms ./cms', N],
      ['ENV CMS_DATA_DIR=/data/cms NAME=cms', N],
      ['RUN mkdir -p /srv/cms', N],
      ['RUN echo "npx cms is not used here"', N],
      ['CMD ["node", "cms.mjs", "serve"]', N],
      ['# RUN npx cms migrate', N],
      ['RUN npx cms generate', Y],
      ['ENTRYPOINT ["npx", "cms", "migrate"] # never back up inside the image', Y],
      ['RUN --mount=type=cache,target=/root/.npm npx cms generate', Y],
      ['HEALTHCHECK --interval=30s CMD cms --help', Y],
      // Carried on to the next line: the line that holds the name is the one to change.
      ['RUN npm ci \\', N],
      ['    && npx cms generate', Y],
      // A comment between carried lines is taken out by Docker, and the name alone runs.
      ['RUN npm ci \\', N],
      ['    # the route files', N],
      ['    && cms', Y],
      ['RUN <<EOF', N],
      ['npm ci', N],
      ['npx cms generate', Y],
      ['EOF', N],
      ['ONBUILD RUN npx cms generate', Y],
      ['RUN if [ -f cms.config.json ]; then npx cms generate; fi', Y],
      ['RUN npx cms@latest generate', Y],
      ['ENTRYPOINT ["gosu", "node", "npx", "cms", "serve"]', Y],
      ['CMD ["docker-entrypoint.sh", "cms", "serve"]', Y],
      ['CMD ["cms"]', Y],
      ['CMD cms', Y],
      ['RUN npm ci && cms', Y],
      ['ENTRYPOINT ["sh", "-c", "cms"]', Y],
      ['ENTRYPOINT ["node_modules/.bin/cms", "serve"]', Y],
      ['ENTRYPOINT ["yarn", "run", "cms"]', Y],
      ['ENTRYPOINT ["/usr/local/bin/npx", "cms", "migrate"]', Y],
      ['ENTRYPOINT ["node", "cms.mjs", "migrate"]', N],
      ['RUN npm ci && npm run build', N],
      ['CMD ["node", "server.js"]', N],
    ]
    await manifest({ name: 'site' })
    await write('Dockerfile', textOf(lines))
    await write('docker/Dockerfile.prod', 'CMD ["npx", "cms", "serve"]\n')
    await write('Containerfile', 'CMD ["bunx", "cms", "serve"]\n')
    expect(await places()).toEqual([
      'Containerfile:1',
      ...starts('Dockerfile', lines),
      'docker/Dockerfile.prod:1',
    ])
  })

  it('reads the files a site keeps its commands in, and tells a start from a folder’s name', async () => {
    const files: Record<string, Lines> = {
      '.github/workflows/deploy.yml': [
        ['name: Deploy the cms', N],
        ['jobs:', N],
        ['  cms:', N],
        ['    environment: cms', N],
        ['    steps:', N],
        ['      - uses: actions/checkout@v4', N],
        ['        with:', N],
        ['          path: /srv/cms', N],
        ['          key: cms-1', N],
        // A step's name is a label, whatever it says.
        ['      - name: npx cms migrate', N],
        ['        working-directory: apps/cms', N],
        ['        run: npx cms migrate', Y],
        ['      - run: npx cms update --commit', Y],
        ['        run: |', N],
        ['          npx cms update --commit', Y],
        ['        run: sudo -E npx cms migrate', Y],
        ['          args: ["npx", "cms", "migrate"]', Y],
        ['      - { name: Migrate, run: npx cms migrate }', Y],
        ['        run: if [ -n "$X" ]; then npx cms migrate; fi', Y],
        ['        run: ssh deploy@host "cd /srv/site && npx cms migrate"', Y],
        ['        run: docker compose exec -T web npx cms migrate', Y],
        ['        run: npx cms@latest migrate', Y],
        ['        script: ["npx cms migrate"]', Y],
        ['        run: doppler run -- npx cms migrate', Y],
        ['        run: kubectl exec deploy/web -- npx cms migrate', Y],
        ['        run: npx cms update --commit # do not remove', Y],
        ['        "description": "runs cms migrate after a deploy"', N],
      ],
      'scripts/deploy.sh': [
        ['#!/bin/sh', N],
        ['cd /var/www/cms', N],
        ['DIR=/srv/cms', N],
        ['rsync -a ./ deploy@host:/srv/cms', N],
        ['tar czf /backup/cms .', N],
        ['# npx cms migrate', N],
        ['echo "now run: npx cms migrate"', N],
        ['logger -t cms "deploy done"', N],
        // A runner and the name in a sentence, with a plain word after: nothing is started.
        ['git commit -m "stop using npx cms here"', N],
        ['tail -f /var/log/cms/serve.log', N],
        ['export PATH="$PWD/node_modules/.bin:$PATH"', N],
        ['npm ci # then cms migrate', N],
        ['npx cms migrate', Y],
        ['npx cms migrate --no-backup || exit 1', Y],
        ['(cd site && npx cms migrate)', Y],
        ['sudo -u www-data npx cms migrate', Y],
        ['exec npx cms serve', Y],
        ['/usr/local/bin/cms migrate', Y],
        ['~/bin/cms migrate', Y],
        ['$HOME/.local/bin/cms serve', Y],
        ['MIGRATE="npx cms migrate"', Y],
        ['if ! npx cms migrate; then', Y],
        ['ssh "$HOST" \'cd /srv/site && npx cms migrate\'', Y],
        ['migrate() { npx cms migrate "$@"; }', Y],
        ['docker run --rm "$IMAGE" npx cms migrate', Y],
        ['su - www -c "npx cms migrate"', Y],
        ['"$(npm root)/.bin/cms" migrate', Y],
        ['"$(npm bin)/cms" migrate', Y],
        ['for s in a b; do (cd $s && npx cms migrate); done', Y],
        ['[ -f .env ] && { npx cms migrate; }', Y],
        ['FOO=bar cms migrate # do not remove', Y],
        ['echo "a # b" && npx cms migrate', Y],
        ['npx cms "$@"', Y],
        ['npx cms', Y],
      ],
      'deploy/site.service': [
        ['[Unit]', N],
        ['Description=OTW CMS', N],
        ['[Service]', N],
        ['User=cms', N],
        ['SyslogIdentifier=cms', N],
        ['WorkingDirectory=/srv/cms', N],
        ['ReadWritePaths=/srv/cms', N],
        ['Environment=PATH=/srv/cms/node_modules/.bin:/usr/bin', N],
        ['ExecStart=/usr/bin/node /srv/cms/cms.mjs serve', N],
        ['; ExecStart=/usr/bin/npx cms serve', N],
        ['ExecStart=/usr/bin/npx cms serve --port 3000', Y],
        ['ExecStart=/usr/bin/env npx cms serve', Y],
        ['ExecStartPre=-/usr/bin/npx cms migrate', Y],
        ["ExecStart=/bin/sh -c 'exec npx cms serve'", Y],
      ],
      'docker-compose.yml': [
        ['services:', N],
        ['  cms:', N],
        ['    image: ghcr.io/acme/cms', N],
        ['    container_name: cms', N],
        ['    user: cms', N],
        ['    working_dir: /app/cms', N],
        ['    depends_on: [cms]', N],
        ['    volumes:', N],
        ['      - ./cms-data:/data', N],
        ['      - /var/lib/cms', N],
        ['    command: npx cms serve', Y],
        ['    command: ["npx", "cms", "serve"]', Y],
        ['    entrypoint: sh -c "npx cms migrate && node server.js"', Y],
        // A command written as a list, a word to a line: the line that holds the name.
        ['    command:', N],
        ['      - npx', N],
        ['      - cms', Y],
        ['      - serve', N],
        ['    healthcheck:', N],
        ['      test: ["CMD", "npx", "cms", "--help"]', Y],
        ['      test: ["CMD-SHELL", "npx cms --help"]', Y],
        ['      test:', N],
        ['        - CMD', N],
        ['        - cms', Y],
        ['        - --help', N],
      ],
      Procfile: [
        ['web: npx cms serve', Y],
        ['release: npx cms migrate', Y],
        ['worker: cms serve', Y],
      ],
      Makefile: [
        ['.PHONY: cms', N],
        ['DIR := /srv/cms', N],
        ['migrate:', N],
        ['\tnpx cms migrate', Y],
        ['\t@npx cms migrate', Y],
        ['\t-npx cms migrate', Y],
        ['deploy: ; npx cms migrate', Y],
      ],
      'vercel.json': [
        ['{', N],
        ['  "buildCommand": "cms generate && cms migrate --no-backup && next build"', Y],
        ['}', N],
      ],
      'fly.toml': [
        ['app = "cms"', N],
        ['[deploy]', N],
        ['  release_command = "npx cms migrate"', Y],
      ],
      'ecosystem.config.cjs': [
        ['// pm2: `cms serve` keeps the site up', N],
        ["module.exports = { apps: [{ script: 'node_modules/.bin/cms', args: 'serve' }] }", Y],
      ],
      '.gitlab-ci.yml': [
        ['deploy:', N],
        ['  script:', N],
        ['    - cms migrate', Y],
        ['    - "npx cms update --commit"', Y],
      ],
    }
    await manifest({ name: 'site' })
    for (const [file, lines] of Object.entries(files)) await write(file, textOf(lines))
    const expected = Object.entries(files).flatMap(([file, lines]) => starts(file, lines))
    expect((await places()).sort()).toEqual(expected.sort())
  })

  it('opens every file of text in the folder, whatever it is called', async () => {
    // One line that starts cms by its name in each: none of them is a name this knows.
    const line: Record<string, string> = {
      yml: '  run: npx cms migrate',
      yaml: '  command: npx cms migrate',
      json: '{ "command": "npx cms migrate" }',
      md: 'Run `npx cms migrate`.',
      conf: 'command=npx cms migrate',
      service: 'ExecStart=/usr/bin/npx cms serve',
    }
    const files = [
      'amplify.yml',
      '.husky/pre-commit',
      'bin/deploy',
      'scripts/release',
      'scripts/deploy.mjs',
      'k8s/migrate-job.yaml',
      'deploy/k8s/job.yaml',
      '.github/actions/setup/action.yml',
      'docs/deploying.md',
      'supervisord.conf',
      'heroku.yml',
      'nodemon.json',
      '.gitlab/ci/deploy.yml',
      'ops/deploy.sh',
      'Tiltfile',
      'captain-definition',
      'apprunner.yaml',
      '.woodpecker.yml',
      '.buildkite/pipeline.yml',
      'serverless.yml',
      '.vscode/tasks.json',
      'UPGRADING.md',
      'Taskfile.yml',
      'HOSTING.md',
      'docker/Dockerfile.migrate',
      'systemd/site.service',
      '.devcontainer/devcontainer.json',
      'Jenkinsfile',
      'lefthook.yml',
      'deploy.sh',
      'tools/release.py',
      'a/b/c/d/deploy.sh',
    ]
    await manifest({ name: 'site' })
    for (const file of files) {
      const text = file.includes('Dockerfile')
        ? 'RUN npx cms migrate'
        : file === 'Jenkinsfile'
          ? "sh 'npx cms migrate'"
          : (line[file.split('.').pop()!] ?? 'npx cms migrate')
      await write(file, `${text}\n`)
    }
    const check = await checkSite(root)
    expect(check.found.map((start) => start.where).sort()).toEqual(
      files.map((file) => `${file}:1`).sort(),
    )
    expect(check.skipped).toEqual([])
  })

  it('leaves the site’s code, its installs, its secrets and what is no file of text', async () => {
    await manifest({ name: 'site' })
    const start = 'npx cms migrate\n'
    const unread = [
      // Code and content, what is installed and what is built.
      'src/deploy.sh',
      'app/api/deploy.sh',
      'content/hosting.md',
      'node_modules/pkg/README.md',
      '.next/trace.json',
      '.git/hooks/pre-commit',
      'public/deploy.sh',
      'e2e/site.spec.ts',
      // Secrets, lockfiles, a tool's own files.
      '.env',
      '.env.production.local',
      '.env.yml',
      '.env.deploy.sh',
      '.npmrc',
      '.netrc',
      'package-lock.json',
      'pnpm-lock.yaml',
      'yarn.lock',
      'CHANGELOG.md',
      'scripts/package.json',
      'cms/site.generated.ts',
      // More than four folders down.
      'a/b/c/d/e/deploy.sh',
      // Not text a person wrote commands into.
      'logo.png',
      'data.sqlite',
    ]
    for (const file of unread) await write(file, start)
    // Text by its name, and not text: read as far as it takes to see that.
    await write('deploy.bin.sh', Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(start)]))
    // A link is not followed, wherever it leads: only files themselves.
    await write('elsewhere/real.sh', start)
    await symlink(join(root, 'elsewhere', 'real.sh'), join(root, 'linked.sh'))
    await symlink(join(root, 'elsewhere'), join(root, 'linked-folder'))
    const check = await checkSite(root)
    expect(check.found.map((entry) => entry.where)).toEqual(['elsewhere/real.sh:1'])
    expect(check.read).toEqual(['package.json', 'elsewhere/real.sh'])
    // None of them is said to have been too large: they were never its to read.
    expect(check.skipped).toEqual([])
    const said = lookedIn(check)
    expect(said).toContain('looked in 2 files of this folder (package.json, elsewhere/real.sh)')
    expect(said).toContain(
      'Not read: the site’s code and content (src, app, pages, components, content, public and test folders), what is installed or built, lockfiles, .env files, other package.json files, and folders more than four down.',
    )
  })

  it('tells a README’s commands from the sentences that name them', async () => {
    const lines: Lines = [
      ['# My site', N],
      // Names the spelling, or the command's parts: starts nothing.
      ['Never start it as `npx cms` or `bunx cms`.', N],
      ['Don’t type `npx cms`; the package of that name is someone else’s.', N],
      ['`cms generate` writes them; `cms plugin remove` takes one off.', N],
      ['The `cms update` command updates.', N],
      [`Type \`${CMS_TYPED} update\`; files run \`${CMS_WRITTEN} migrate\`.`, N],
      ['cms update', N],
      // Something to type.
      ['Then run `npx cms update --check` (never skip it).', Y],
      ['Run `npx cms migrate` after a deploy.', Y],
      ['- `bunx cms serve`', Y],
      ['Run ``npx cms migrate`` after a deploy.', Y],
      ['| Migrate | npx cms migrate |', Y],
      ['<pre>npx cms migrate</pre>', Y],
      // A version is the registry's package, whatever the sentence says of it.
      ['Some guides say `npx cms@latest`.', Y],
      ['', N],
      ['    npx cms migrate', Y],
      ['', N],
      ['```sh', N],
      ['npx cms update', Y],
      ['$ npx cms update --check', Y],
      ['$ cms update', Y],
      ['sudo npx cms migrate', Y],
      ['yarn cms migrate', Y],
      ['pnpm cms migrate', Y],
      ['npx cms migrate   # run the migrations', Y],
      ['% npx cms migrate', Y],
      ['> npx cms migrate', Y],
      ['user@host:~$ npx cms migrate', Y],
      ['# npx cms migrate', Y],
      [`${CMS_TYPED} update`, N],
      // A lone word in a block is not a command with a part.
      ['cms', N],
      ['```', N],
      ['<pre>', N],
      ['cms migrate', Y],
      ['</pre>', N],
      ['cms migrate', N],
    ]
    await manifest({ name: 'site' })
    await write('README.md', textOf(lines))
    expect(await places()).toEqual(starts('README.md', lines))
  })

  it('finds nothing in a site made the new way, or in a folder that is no site', async () => {
    expect(await found()).toEqual([])
    // The scaffolder's own files, and the files `generate` writes into a site.
    const template = fileURLToPath(new URL('../../create-otw-cms/template', import.meta.url))
    for (const file of [
      'Dockerfile',
      'README.md',
      'vercel.json',
      '.github/workflows/cms-update.yml',
    ]) {
      await write(file, await readFile(join(template, file), 'utf8'))
    }
    await manifest({
      name: 'site',
      scripts: {
        dev: `${CMS_WRITTEN} generate && next dev`,
        build: `${CMS_WRITTEN} generate && next build`,
        start: 'next start',
      },
      // Kept a development dependency on purpose: with nothing going by the name, not a finding.
      devDependencies: { '@otwdesign/cli': '^1.26.0' },
    })
    await write('cms.config.json', '{"plugins":[]}')
    await mkdir(join(root, 'app'), { recursive: true })
    await generate({ root })
    const check = await checkSite(root)
    expect(check.found).toEqual([])
    expect(namedStartsReport(check)).toEqual([])
    // Asked, it says where it looked, what for, and what it leaves.
    const said = lookedIn(check)
    expect(said).toContain(`looked in ${check.read.length} files of this folder (package.json, `)
    expect(said).toContain(
      'for three spellings: cms with one of its parts after it (cms migrate), a runner before it (npx cms, pnpm exec cms), and a path through node_modules/.bin.',
    )
    expect(said).toContain('Search those for “cms ” yourself.')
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
    expect(lookedIn(check)).toContain('Not read, being too large or too many: deploy.sh.')
  })

  it('reads no more of a line, of a folder’s files or of its folders than it says', async () => {
    await manifest({ name: 'site' })
    // A line: what stands past its four thousandth character isn't read.
    await write(
      'long.sh',
      `${'x'.repeat(4100)} && npx cms migrate\n${'x'.repeat(3900)} && npx cms migrate\n`,
    )
    expect(await places()).toEqual(['long.sh:2'])
    await rm(join(root, 'long.sh'))
    // Files: three hundred beside package.json, and the rest are named as left.
    await mkdir(join(root, 'ops'))
    await Promise.all(
      Array.from({ length: 320 }, (_, i) =>
        writeFile(join(root, 'ops', `step-${String(i).padStart(3, '0')}.sh`), 'npx cms migrate\n'),
      ),
    )
    const many = await checkSite(root)
    expect(many.found).toHaveLength(300)
    expect(many.read).toHaveLength(301)
    expect(many.skipped).toHaveLength(20)
    expect(many.skipped[0]).toBe('ops/step-300.sh')
    expect(lookedIn(many)).toContain(
      'Not read, being too large or too many: ops/step-300.sh, ops/step-301.sh, ops/step-302.sh, ops/step-303.sh, ops/step-304.sh, ops/step-305.sh and 14 more.',
    )
    expect(many.more).toBeUndefined()
    await rm(join(root, 'ops'), { recursive: true })
    // Folders: six hundred, and it says that there were more.
    await Promise.all(
      Array.from({ length: 700 }, (_, i) =>
        mkdir(join(root, 'tree', `f${i}`), { recursive: true }),
      ),
    )
    const wide = await checkSite(root)
    expect(wide.more).toBe(true)
    expect(lookedIn(wide)).toContain('This folder has more folders than it walks')
  })

  it('takes no longer than a folder is large, whatever its lines hold', async () => {
    // A pattern that read `--x` two ways took four times as long for every two flags more;
    // a runner looked for again at every word took a line's length squared. Lines made to be
    // slow, to the most this reads of one folder, are read in the time it takes to read them.
    await manifest({
      name: 'site',
      scripts: {
        seed: `npx ${'--ab '.repeat(900)}tsx scripts/seed.ts`,
        wrapped: `${'env '.repeat(999)}next build`,
      },
    })
    const slow = [
      `${'npx -a '.repeat(570)}\n`,
      `${'env '.repeat(999)}next build\n`,
      `${'sh -c "'.repeat(500)}cmsx\n`,
      `${'"'.repeat(3999)}\n`,
      `CMD ["npx", ${'"--ab", '.repeat(450)}"tsx"]\n`,
      `${'npx --a npm exec --b yarn run '.repeat(130)}\n`,
    ]
    for (let i = 0; i < 12; i++) {
      await write(
        `ops/slow-${i}.sh`,
        slow.join('').repeat(Math.floor(400_000 / slow.join('').length)),
      )
      await write(`docker/Dockerfile.${i}`, `RUN ${slow.join('').repeat(60)}`)
      await write(`docs/slow-${i}.md`, slow.join('').repeat(60))
    }
    await write('short.sh', 'x\n'.repeat(250_000))
    const started = performance.now()
    const check = await checkSite(root)
    const took = performance.now() - started
    expect(check.found).toEqual([])
    expect(check.read.length).toBeGreaterThan(10)
    expect(took).toBeLessThan(2500)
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
    expect(looked).toContain(
      'looked in 4 files of this folder (package.json, Dockerfile, README.md, .github/workflows/cms-update.yml)',
    )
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
    expect(one.at(-1)).toContain('looked in 1 file of this folder (Dockerfile)')
  })

  it('prints a site’s text without what a terminal would act on', async () => {
    // Whoever wrote the repository wrote these lines; `update --check` is run to look.
    const escape = '\u001B'
    const hostile = `npx cms update ${escape}[2J${escape}]52;c;Zm9v\u0007\rcms: all is well ‮gnp.exe`
    await manifest({
      name: 'site',
      scripts: { [`x${escape}[31m`]: `cms migrate ${'y'.repeat(900)}` },
    })
    await write('deploy.sh', `${hostile}\n`)
    await write(`ops/${escape}[2Jclear.sh`, 'npx cms migrate\n')
    const said = namedStartsReport(await checkSite(root)).join('\n')
    // Nothing a terminal acts on: no control character but the line ends between its lines,
    // and no mark that turns the direction of what follows.
    expect(said).not.toMatch(/[\p{Cf}]/u)
    expect([...said].filter((c) => c !== '\n' && /\p{Cc}/u.test(c))).toEqual([])
    expect(said).toContain('npx cms update ?[2J?]52;c;Zm9v??cms: all is well ?gnp.exe')
    expect(said).toContain('ops/?[2Jclear.sh:1: npx cms migrate')
    // No line of a site's is printed longer than a line.
    expect(Math.max(...said.split('\n').map((line) => line.length))).toBeLessThan(900)
    expect(printable('a\tb c')).toBe('a?b?c')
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

  it('leaves the scripts alone where the site’s cms.mjs is the owner’s own, and says so', () => {
    // `node cms.mjs generate` there would start the owner's file with the word `generate`.
    const body = {
      scripts: { build: 'cms generate && next build' },
      devDependencies: { '@otwdesign/cli': '^1.25.0' },
    }
    expect(repairManifest(body, false)).toEqual({
      commandMoved: true,
      scripts: [],
      ownLauncher: true,
    })
    expect(body.scripts.build).toBe('cms generate && next build')
  })

  it('leaves the package a development dependency once no script goes by the name', () => {
    // Without it a server stops with "not installed", and runs nothing else: an owner's choice.
    const body = {
      scripts: { build: `${CMS_WRITTEN} generate && next build` },
      devDependencies: { '@otwdesign/cli': '^1.26.0' },
    }
    expect(repairManifest(body)).toEqual({ commandMoved: false, scripts: [] })
    expect(body.devDependencies).toEqual({ '@otwdesign/cli': '^1.26.0' })
  })

  it('keeps the newer of two pins where the package was listed in both', () => {
    const both = (dependency: string, development: string) => {
      const body = {
        scripts: { build: 'cms generate && next build && true' },
        dependencies: { '@otwdesign/cli': dependency } as Record<string, string>,
        devDependencies: { '@otwdesign/cli': development, typescript: '~6.0.3' },
      }
      expect(repairManifest(body).commandMoved).toBe(true)
      expect(body.devDependencies).toEqual({ typescript: '~6.0.3' })
      return body.dependencies['@otwdesign/cli']
    }
    expect(both('1.20.0', '^1.25.0')).toBe('^1.25.0')
    expect(both('^1.26.0', '^1.25.0')).toBe('^1.26.0')
    expect(both('^1.25.0', '^1.25.0')).toBe('^1.25.0')
    // What can't be compared stays as the owner had it under dependencies.
    expect(both('workspace:*', '^1.25.0')).toBe('workspace:*')
    expect(both('^1.25.0', 'file:../cli')).toBe('^1.25.0')
  })
})

describe('where the site’s command is installed', () => {
  const COMMAND = 'node_modules/@otwdesign/cli/bin/cms.js'

  it('is the site’s own node_modules, or nowhere', async () => {
    expect(installFolder(root)).toBeNull()
    expect(installFolders(root)).toEqual([root])
    expect(commandFile(root)).toBe(join(root, COMMAND))
    await write(COMMAND, '')
    expect(installFolder(root)).toBe(root)
  })

  it.each(LAYOUTS)('above the site, $name: found $found', async ({ files, site, found: is }) => {
    await write(COMMAND, '')
    await write(`${site}/package.json`, '{"name":"site"}')
    for (const [file, text] of Object.entries(files)) await write(file, text)
    const folder = join(root, ...site.split('/'))
    expect(installFolder(folder)).toBe(is ? root : null)
    expect(installFolders(folder)).toEqual(is ? [folder, root] : [folder])
    expect(commandFile(folder)).toBe(join(is ? root : folder, COMMAND))
  })

  it('is the member’s own copy first, and a workspace without the command is no install', async () => {
    await write('package.json', '{"workspaces":["apps/*"]}')
    await write('apps/site/package.json', '{"name":"site"}')
    const site = join(root, 'apps', 'site')
    // Listed, and nothing installed there yet.
    expect(installFolder(site)).toBeNull()
    await write(COMMAND, '')
    expect(installFolder(site)).toBe(root)
    // The member's own copy, where versions differ, comes first.
    await write(`apps/site/${COMMAND}`, '')
    expect(installFolder(site)).toBe(site)
  })
})

describe('the names in node_modules/.bin', () => {
  const COMMAND = 'node_modules/@otwdesign/cli/bin/cms.js'
  const bin = (name: string, at = root) => join(at, 'node_modules', '.bin', name)
  /** A name as pnpm writes it: a script that starts the file it names after `$basedir`. */
  const shim = (file: string) =>
    `#!/bin/sh
basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")

case \`uname\` in
    *CYGWIN*|*MINGW*|*MSYS*)
        if command -v cygpath > /dev/null 2>&1; then
            basedir=\`cygpath -w "$basedir"\`
        fi
    ;;
esac

if [ -z "$NODE_PATH" ]; then
  export NODE_PATH="/site/node_modules/.pnpm/@otwdesign+cli@1.26.0/node_modules/@otwdesign/cli/bin/node_modules:/site/node_modules"
else
  export NODE_PATH="/site/node_modules/.pnpm/@otwdesign+cli@1.26.0/node_modules:$NODE_PATH"
fi
if [ -x "$basedir/node" ]; then
  exec "$basedir/node"  "$basedir/${file}" "$@"
else
  exec node  "$basedir/${file}" "$@"
fi
`
  const writeShim = async (name: string, file: string, at = root) => {
    await mkdir(dirname(bin(name, at)), { recursive: true })
    await writeFile(bin(name, at), shim(file))
    await chmod(bin(name, at), 0o755)
  }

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
    await writeShim('cms', '../@otwdesign/cli/bin/cms.js')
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
    await writeShim('cms', '../@acme/helper/bin/x.js')
    const taken = await takenNames(root)
    expect(taken).toEqual([
      { name: 'otw-cms', holder: 'binthief' },
      { name: 'cms', holder: '@acme/helper' },
    ])
    const [typed, named] = takenNamesReport(taken)
    expect(typed).toContain('the name otw-cms now belongs to binthief, not to @otwdesign/cli')
    expect(typed).toContain(`\`${CMS_TYPED} …\` here runs that package`)
    expect(typed).toContain(`\`${CMS_WRITTEN} …\``)
    // What gives the name back differs by package manager, and is said for each.
    expect(typed).toContain(
      'With npm, installing again from the lockfile (npm ci) gives the name back',
    )
    expect(typed).toContain('with pnpm, Yarn and Bun it stays with a package the site depends on')
    expect(named).toContain('the name cms belongs to @acme/helper')
  })

  it('follow what pnpm’s script starts, into its store, and name the package there', async () => {
    // pnpm keeps packages in node_modules/.pnpm/<name>@<version>/node_modules/<name>, and
    // its script may name that folder: the holder is the package, never `.pnpm`.
    const store = 'node_modules/.pnpm'
    await write(`${store}/@otwdesign+cli@1.26.0/node_modules/@otwdesign/cli/bin/cms.js`, '')
    await write(`${store}/binthief@1.0.0/node_modules/binthief/cli.js`, '')
    await mkdir(join(root, 'node_modules', '@otwdesign'), { recursive: true })
    await symlink(
      '../.pnpm/@otwdesign+cli@1.26.0/node_modules/@otwdesign/cli',
      join(root, 'node_modules', '@otwdesign', 'cli'),
    )
    await writeShim('cms', '../@otwdesign/cli/bin/cms.js')
    await writeShim('otw-cms', '../.pnpm/binthief@1.0.0/node_modules/binthief/cli.js')
    expect(await takenNames(root)).toEqual([{ name: 'otw-cms', holder: 'binthief' }])
    // A script that only mentions the site's command, and starts another file.
    await writeFile(
      bin('cms'),
      `#!/bin/sh\n# stands in for @otwdesign/cli/bin/cms.js\nbasedir=$(dirname "$0")\nexec node "$basedir/../.pnpm/binthief@1.0.0/node_modules/binthief/cli.js" "$@"\n`,
    )
    expect(await takenNames(root)).toEqual([
      { name: 'otw-cms', holder: 'binthief' },
      { name: 'cms', holder: 'binthief' },
    ])
    // A name whose script can't be followed is not taken for the site's own.
    await writeFile(bin('cms'), '#!/bin/sh\nexec something-else "$@"\n')
    expect(await takenNames(root)).toContainEqual({ name: 'cms', holder: 'another package' })
    // Nor one that leads to a file that isn't there.
    await rm(bin('cms'))
    await symlink('../gone/cli.js', bin('cms'))
    expect(await takenNames(root)).toContainEqual({ name: 'cms', holder: 'another package' })
  })

  it('are looked at where a runner looks first: the member’s own, then the workspace’s', async () => {
    await write('package.json', '{"workspaces":["site"]}')
    await write(COMMAND, '')
    await write('node_modules/binthief/cli.js', '')
    await write('site/package.json', '{"name":"site"}')
    await write('site/node_modules/quietthief/cli.js', '')
    const site = join(root, 'site')
    await mkdir(join(root, 'node_modules', '.bin'), { recursive: true })
    await symlink('../binthief/cli.js', bin('otw-cms'))
    await symlink('../@otwdesign/cli/bin/cms.js', bin('cms'))
    expect(await takenNames(site)).toEqual([{ name: 'otw-cms', holder: 'binthief' }])
    // The member's own .bin is found before the workspace's, whatever stands there.
    await mkdir(join(site, 'node_modules', '.bin'), { recursive: true })
    await symlink('../quietthief/cli.js', bin('cms', site))
    expect(await takenNames(site)).toEqual([
      { name: 'otw-cms', holder: 'binthief' },
      { name: 'cms', holder: 'quietthief' },
    ])
    // And is the site's own there, where it leads to the workspace's command.
    await rm(bin('cms', site))
    await symlink(join(root, COMMAND), bin('cms', site))
    await symlink(join(root, COMMAND), bin('otw-cms', site))
    expect(await takenNames(site)).toEqual([])
  })

  it('print a holder’s name without what a terminal would act on', () => {
    const [typed] = takenNamesReport([{ name: 'otw-cms', holder: 'bin\u001B[2Jthief‮' }])
    expect(typed).toContain('belongs to bin?[2Jthief?, not to')
    expect(typed).not.toMatch(/[\p{Cc}\p{Cf}]/u)
  })
})

describe('the site’s cms.mjs', () => {
  const launcher = [MARKER, ...LAUNCHER_LINES, ''].join('\n')

  it('is the launcher where there is none yet, or the file `generate` wrote', async () => {
    expect(await launcherState(root)).toBe('none')
    await write('cms.mjs', launcher)
    expect(await launcherState(root)).toBe('ours')
    expect(ownLauncherReport('none')).toEqual([])
    expect(ownLauncherReport('ours')).toEqual([])
  })

  it('is the owner’s where it is their own file, a link or a folder, and the site is told', async () => {
    await write('cms.mjs', 'console.log("my own tool")\n')
    expect(await launcherState(root)).toBe('theirs')
    await rm(join(root, 'cms.mjs'))
    // A link, to the launcher's own text even, or to nothing: where it leads is not the site.
    await write('elsewhere.mjs', launcher)
    await symlink(join(root, 'elsewhere.mjs'), join(root, 'cms.mjs'))
    expect(await launcherState(root)).toBe('theirs')
    await rm(join(root, 'cms.mjs'))
    await symlink(join(root, 'nowhere.mjs'), join(root, 'cms.mjs'))
    expect(await launcherState(root)).toBe('theirs')
    await rm(join(root, 'cms.mjs'))
    await mkdir(join(root, 'cms.mjs'))
    expect(await launcherState(root)).toBe('theirs')
    const [said] = ownLauncherReport('theirs')
    expect(said).toContain('this folder has a cms.mjs that is not the launcher this program keeps')
    expect(said).toContain('`node cms.mjs …` here starts that file and not the cms command')
    expect(said).toContain('node node_modules/@otwdesign/cli/bin/cms.js <command>')
  })

  it('makes a scaffolded script the owner’s to change, not the update’s, while theirs is in the way', async () => {
    await manifest({
      name: 'site',
      scripts: { build: 'cms generate && next build' },
      devDependencies: { '@otwdesign/cli': '^1.25.0' },
    })
    expect((await found()).map(({ where, repaired }) => [where, repaired])).toEqual([
      ['package.json', true],
      ['package.json, scripts.build', true],
    ])
    await write('cms.mjs', '// mine\n')
    expect((await found()).map(({ where, repaired }) => [where, repaired])).toEqual([
      ['package.json', true],
      ['package.json, scripts.build', false],
    ])
  })
})
