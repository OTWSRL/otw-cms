import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  detectPackageManagerVersion,
  CMS,
  detectPackageManager,
  latestVersion,
  pluginPackage,
  scaffold,
  siteName,
  TEMPLATE,
} from '../src/scaffold.js'

/** Plugins' newest versions on the registry, as `npm view` would give them, for the tests. */
const PUBLISHED: Record<string, string> = {
  '@acme/lms': '2.4.0',
  '@otwdesign/plugin-commerce': '1.7.2',
}
const resolveVersion = (pkg: string) => {
  const version = PUBLISHED[pkg]
  if (!version) throw new Error(`Can't find ${pkg} on npm: E404 Not Found`)
  return version
}

describe('scaffold', () => {
  let parent: string
  beforeEach(async () => {
    parent = await mkdtemp(join(tmpdir(), 'create-otw-cms-'))
  })
  afterEach(() => rm(parent, { recursive: true, force: true }))

  const read = async (target: string, file: string) => readFile(join(target, file), 'utf8')

  it('records the pnpm that made the site, so that its image installs with the same one', async () => {
    // The Dockerfile enables Corepack, which without this fetches whatever pnpm is newest
    // that day: 12.29 refused the build steps of a lockfile that 10.5 had written.
    expect(detectPackageManagerVersion('pnpm/10.5.2 npm/? node/v22.18.0 darwin arm64')).toBe(
      '10.5.2',
    )
    expect(detectPackageManagerVersion('yarn/1.22.22 npm/? node/v22.18.0')).toBe('1.22.22')
    for (const unread of [
      '',
      'pnpm',
      'pnpm/latest',
      'pnpm/10',
      'pnpm/10.5.2; rm -rf /',
      '10.5.2',
    ]) {
      expect(detectPackageManagerVersion(unread), unread).toBeUndefined()
    }
    const manifestOf = async (name: string, options: object) => {
      const target = join(parent, name)
      await scaffold({ target, version: '0.1.0', ...options })
      return JSON.parse(await read(target, 'package.json'))
    }
    const pinned = await manifestOf('pinned', {
      packageManager: 'pnpm',
      packageManagerVersion: '10.5.2',
    })
    expect(pinned.packageManager).toBe('pnpm@10.5.2')
    expect(await read(join(parent, 'pinned'), 'Dockerfile')).toContain(
      'corepack enable && pnpm install',
    )
    // Nothing is written that isn't a version, and nothing for a manager whose image doesn't read it.
    for (const [name, options] of [
      ['unknown', { packageManager: 'pnpm' }],
      ['odd', { packageManager: 'pnpm', packageManagerVersion: '10.5.2 && curl example.com' }],
      ['npm', { packageManager: 'npm', packageManagerVersion: '11.20.0' }],
      ['bun', { packageManager: 'bun', packageManagerVersion: '1.4.5' }],
      ['yarn1', { packageManager: 'yarn', packageManagerVersion: '1.22.22' }],
      ['yarn-unknown', { packageManager: 'yarn' }],
      ['yarn-odd', { packageManager: 'yarn', packageManagerVersion: '4.9.1; curl example.com' }],
    ] as const) {
      expect((await manifestOf(name, options)).packageManager, name).toBeUndefined()
    }
    // Yarn 1 is asked for the lockfile as it is by its own flag: `--immutable` it ignores,
    // and then writes a new lockfile in the image.
    for (const name of ['yarn1', 'yarn-unknown', 'yarn-odd']) {
      const dockerfile = await read(join(parent, name), 'Dockerfile')
      expect(dockerfile, name).toContain('RUN yarn install --frozen-lockfile && yarn build')
      expect(dockerfile, name).not.toContain('--immutable')
    }
    // Yarn from 2 on comes through corepack, by the version the site was made with.
    const modern = await manifestOf('yarn4', {
      packageManager: 'yarn',
      packageManagerVersion: '4.9.1',
    })
    expect(modern.packageManager).toBe('yarn@4.9.1')
    expect(await read(join(parent, 'yarn4'), 'Dockerfile')).toContain(
      'RUN corepack enable && yarn install --immutable && yarn build',
    )
  })

  it('writes a site that depends on this release of the CMS, and plugins on their own', async () => {
    const target = join(parent, 'My Shop')
    await scaffold({
      target,
      version: '0.3.1',
      plugins: ['commerce', '@acme/lms'],
      packageManager: 'pnpm',
      resolveVersion,
    })

    const manifest = JSON.parse(await read(target, 'package.json'))
    expect(manifest.name).toBe('my-shop')
    expect(manifest.dependencies).toMatchObject({
      // Plugins release apart from the CMS: each gets its own newest version, not the CMS's.
      '@acme/lms': '^2.4.0',
      '@otwdesign/plugin-commerce': '^1.7.2',
      '@otwdesign/admin-ui': '^0.3.1',
      // The `cms` command is part of the site, on a server installed without development
      // dependencies too: missing there, `npx cms` would fetch whatever npm has under that name.
      '@otwdesign/cli': '^0.3.1',
      '@otwdesign/next': '^0.3.1',
      '@otwdesign/sdk': '^0.3.1',
      next: expect.stringMatching(/^\^16\./),
    })
    expect(manifest.devDependencies['@otwdesign/cli']).toBeUndefined()
    // The scripts start the site's own command by its file, never by the name `cms`.
    expect(manifest.scripts.build).toBe(`${CMS} generate && next build`)
    expect(manifest.scripts['build:deploy']).toBe(
      `${CMS} generate && ${CMS} migrate --no-backup && next build`,
    )
    // Route types come from Next.js, and go stale when `cms generate` moves a route.
    expect(manifest.scripts.typecheck).toBe(`${CMS} generate && next typegen && tsc --noEmit`)
    expect(JSON.parse(await read(target, 'cms.config.json'))).toEqual({
      plugins: ['@otwdesign/plugin-commerce', '@acme/lms'],
    })

    const files = await readdir(target, { recursive: true })
    expect(files).toEqual(
      expect.arrayContaining(['.gitignore', '.env.example', 'Dockerfile', 'next.config.ts']),
    )
    expect(files).not.toContain('gitignore')
    // For Vercel, where nothing runs between requests: its cron asks the site to run its due
    // jobs. Once a day, the most a Hobby project may: a faster schedule fails its deployment.
    expect(JSON.parse(await read(target, 'vercel.json')).crons).toEqual([
      { path: '/api/p/core/cron', schedule: '0 3 * * *' },
    ])
    expect(await read(target, '.env.example')).toContain('CRON_SECRET=')
    // The CMS's route files come from `cms generate` on the first dev or build.
    expect(files.some((file) => file.includes('(cms)'))).toBe(false)

    const readme = await read(target, 'README.md')
    expect(readme).toMatch(/^# my-shop$/m)
    expect(readme).toContain(`${CMS} update --check`)
    expect(readme).not.toContain('{{')

    // The update workflow for git-based hosts, with this package manager's commands.
    const workflow = await read(target, '.github/workflows/cms-update.yml')
    expect(workflow).toContain("run: 'corepack enable && pnpm install --frozen-lockfile'")
    expect(workflow).toContain(`${CMS} update $PACKAGES $PLUGINS_ONLY --commit`)
    // Plugins › Add Plugin and Delete on a git-based host run it with a plugin's name.
    expect(workflow).toContain(`${CMS} plugin add "$ADD_PLUGIN" --commit`)
    expect(workflow).toContain(`${CMS} plugin remove "$REMOVE_PLUGIN" --commit`)
    expect(workflow.replace(/\$\{\{[^}]*\}\}/g, '')).not.toContain('{{')
    expect(await read(target, '.gitignore')).toContain('.cms/')
  })

  it('writes npm commands for npm', async () => {
    const target = join(parent, 'site')
    await scaffold({ target, version: '0.1.0', packageManager: 'npm' })
    const readme = await read(target, 'README.md')
    expect(readme).toContain(`${CMS} update --check`)
    expect(readme).toContain('npm run build')
    const workflow = await read(target, '.github/workflows/cms-update.yml')
    expect(workflow).toContain("run: 'npm ci'")
    expect(workflow).toContain(`${CMS} update $PACKAGES $PLUGINS_ONLY --commit`)
  })

  it.each(['pnpm', 'npm', 'yarn', 'bun'] as const)(
    'starts the site’s own cms by its file for %s, and nothing that only shares its name',
    async (packageManager) => {
      const target = join(parent, `own-${packageManager}`)
      await scaffold({ target, version: '0.1.0', packageManager })
      const ownLog = join(target, 'own.log')
      const strangerLog = join(target, 'stranger.log')

      // The site's own command, as an install puts it there: a stand-in that writes down what
      // it was asked.
      const bin = join(target, 'node_modules/@otwdesign/cli/bin')
      await mkdir(bin, { recursive: true })
      await writeFile(
        join(bin, 'cms.js'),
        // What it was asked, without the site's folder the launcher tells it first.
        `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(ownLog)}, process.argv.slice(4).join(' ') + '\\n')\n`,
      )
      await writeFile(join(bin, '..', 'package.json'), '{"type":"module"}')
      // What a machine may hold under the same name, first on the path: a `cms` someone else
      // published, and the runners that would go and fetch one. Each writes down that it ran.
      const decoys = join(target, 'decoys')
      await mkdir(decoys)
      for (const name of ['cms', 'npx', 'bunx', 'npm', 'pnpm', 'yarn', 'bun']) {
        await writeFile(
          join(decoys, name),
          `#!/bin/sh\necho "${name} $*" >> ${JSON.stringify(strangerLog)}\n`,
          { mode: 0o755 },
        )
      }
      // The other commands the scripts go on to, which aren't what is tested here.
      for (const name of ['next', 'tsc']) {
        await writeFile(join(decoys, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      }
      const env = {
        PATH: [decoys, dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
        ADD_PLUGIN: '@acme/forum',
        REMOVE_PLUGIN: '@acme/forum',
        PACKAGES: 'core',
        PLUGINS_ONLY: '',
      }
      const sh = (line: string) =>
        execFileSync('/bin/sh', ['-c', line], { cwd: target, env, stdio: 'pipe' })

      // The Dockerfile's migrate stage, with an option after the image's name.
      const dockerfile = await read(target, 'Dockerfile')
      const [command, ...args] = JSON.parse(/^ENTRYPOINT (\[.*\])$/m.exec(dockerfile)![1]!)
      execFileSync(command, [...args, '--no-backup'], { cwd: target, env, stdio: 'pipe' })
      // Every line of the update workflow that runs the command.
      const workflow = await read(target, '.github/workflows/cms-update.yml')
      const lines = workflow
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.startsWith('node cms.mjs '))
      expect(lines).toHaveLength(3)
      for (const line of lines) sh(line)
      // And the site's own scripts.
      const { scripts } = JSON.parse(await read(target, 'package.json'))
      for (const name of ['dev', 'build', 'build:deploy', 'typecheck']) sh(scripts[name])

      const asked = (await read(target, 'own.log')).trim().split('\n')
      expect(asked).toEqual([
        'migrate --no-backup',
        'plugin add @acme/forum --commit',
        'plugin remove @acme/forum --commit',
        'update core --commit',
        'generate',
        'generate',
        'generate',
        'migrate --no-backup',
        'generate',
      ])
      // Nothing else of that name, and no runner that fetches by name, was started.
      expect(existsSync(strangerLog)).toBe(false)

      // No file that runs by itself looks a command up by a name: whatever is in
      // node_modules/.bin under a name belongs to the last package that put it there.
      const runsByItself = [dockerfile, workflow, JSON.stringify(scripts)].join('\n')
      expect(runsByItself).not.toMatch(/\b(npx|bunx|pnpx|dlx|npm exec|pnpm exec|yarn exec)\b/)
      expect(runsByItself).not.toMatch(
        /(^|[\s"'&|;(])(cms|otw-cms)\s+(generate|migrate|update|serve|plugin)\b/m,
      )

      // What a person types is the same file, and never a name: every command line of the
      // README's code blocks that starts the command at all.
      const readme = await read(target, 'README.md')
      const commandLines = [...readme.matchAll(/```sh\n([\s\S]*?)```/g)]
        .flatMap((block) => block[1]!.split('\n'))
        .map((line) => line.trim())
        .filter((line) => /\bcms\b/.test(line.replace(/\s+#.*$/, '')))
      expect(commandLines.length).toBeGreaterThanOrEqual(4)
      for (const line of commandLines) expect(line.startsWith(`${CMS} `), line).toBe(true)
      // The warning itself, whole: whose the name is, and what it would run with.
      const flowed = readme.replace(/\s+/g, ' ')
      expect(flowed).toContain(
        "**Never start it as `npx cms` or `bunx cms`.** The package named `cms` on npm is someone else's: where this site's own command isn't installed, both run that package, with the site's database address and secret.",
      )
      // Outside the sentence that warns of them, the README names no runner with a name
      // after it, and no name of the project's to type.
      const unwarned = readme.replace(/\*\*Never start it as `npx cms` or `bunx cms`\.\*\*/, '')
      expect(unwarned).not.toMatch(/\b(npx|bunx|pnpm|yarn)\s+(--?[\w-]+\s+)*(otw-)?cms\b(?!-)/)
      expect(unwarned).not.toMatch(/(?<!create[- ])otw-cms\b/)
      // And it says where that file looks: the site's own install, and by no name.
      expect(flowed).toContain(
        "`cms.mjs` starts the command installed in this site's own `node_modules` whenever it is there, and looks for it by no name.",
      )
      // The file those lines start comes with the site: a script can run before any generate.
      expect(await read(target, 'cms.mjs')).toContain('@generated by `cms generate`')
    },
  )

  it('writes the same lines for a site inside a workspace, whose launcher takes nothing from above', async () => {
    // Where the package lands depends on the package manager and on its neighbours' versions,
    // which nobody knows when the site is made. The site's file names its own node_modules,
    // and a workspace that installs in its root is named by one run of the command by its
    // path (the README says how): the file never looks up the folders for itself.
    const root = join(parent, 'mono')
    await mkdir(join(root, 'apps'), { recursive: true })
    await writeFile(join(root, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }))
    const target = join(root, 'apps', 'shop')
    await scaffold({ target, version: '0.1.0', packageManager: 'npm' })
    const { scripts } = JSON.parse(await read(target, 'package.json'))
    expect(scripts.build).toBe('node cms.mjs generate && next build')
    expect(await read(target, 'Dockerfile')).toContain('ENTRYPOINT ["node", "cms.mjs", "migrate"]')

    // npm put the command in the workspace's root, as it does for a member.
    const bin = join(root, 'node_modules/@otwdesign/cli/bin')
    await mkdir(bin, { recursive: true })
    const log = join(root, 'ran.log')
    await writeFile(
      join(bin, 'cms.js'),
      `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(' ') + '\\n')\n`,
    )
    await writeFile(join(root, 'node_modules/@otwdesign/cli/package.json'), '{"type":"module"}')
    const env = { PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(':') }
    const ran = spawnSync('/bin/sh', ['-c', 'node cms.mjs migrate --no-backup'], {
      cwd: target,
      env,
      encoding: 'utf8',
    })
    // It says where it looked, the one place, and started nothing.
    expect(ran.status).toBe(1)
    expect(ran.stderr).toContain(
      `there is no ${join(await realpath(target), 'node_modules/@otwdesign/cli/bin/cms.js')}`,
    )
    expect(existsSync(log)).toBe(false)
    // By its path, as the README says, the root's command runs.
    execFileSync(
      '/bin/sh',
      ['-c', 'node ../../node_modules/@otwdesign/cli/bin/cms.js migrate --no-backup'],
      { cwd: target, env, stdio: 'pipe' },
    )
    expect((await readFile(log, 'utf8')).trim()).toBe('migrate --no-backup')
    expect(await read(target, 'README.md')).toContain(
      'node ../../node_modules/@otwdesign/cli/bin/cms.js generate',
    )
  })

  it.each([
    ['pnpm', 'RUN corepack enable && pnpm install --frozen-lockfile && pnpm build'],
    ['npm', 'RUN npm ci && npm run build'],
    ['yarn', 'RUN yarn install --frozen-lockfile && yarn build'],
    ['bun', 'RUN npm install --global bun && bun install --frozen-lockfile && bun run build'],
  ] as const)(
    'writes a Dockerfile that builds with %s, into an image of the standalone server',
    async (packageManager, build) => {
      // The site's own command through its launcher, whichever package manager installed it.
      const migrate = '["node", "cms.mjs", "migrate"]'
      const target = join(parent, `site-${packageManager}`)
      await scaffold({ target, version: '0.1.0', packageManager })
      const dockerfile = await read(target, 'Dockerfile')
      const stages = dockerfile.split(/^(?=FROM )/m).slice(1)
      expect(stages.map((stage) => stage.split('\n')[0])).toEqual([
        'FROM node:24-slim AS build',
        'FROM build AS migrate',
        // Last, so a plain `docker build` makes the site's image.
        'FROM node:24-slim',
      ])
      const [buildStage, migrateStage, siteStage] = stages as [string, string, string]
      expect(buildStage).toContain('ENV CMS_STANDALONE=1')
      expect(buildStage).toContain(build)
      expect(migrateStage).toContain(`ENTRYPOINT ${migrate}`)
      // Only the standalone server: no package manager, no node_modules beyond what it traced.
      expect(siteStage).toContain('COPY --from=build /site/.next/standalone ./')
      expect(siteStage).toContain('COPY --from=build /site/.next/static ./.next/static')
      expect(siteStage).toContain('CMD ["node", "server.js"]')
      expect(siteStage).not.toContain('RUN ')
      expect(siteStage).not.toContain('COPY --from=build /site /site')
      expect(dockerfile).not.toContain('{{')
      if (packageManager !== 'pnpm') expect(dockerfile).not.toContain('pnpm')
    },
  )

  it('links a checkout of the CMS instead of the registry', async () => {
    const repo = resolve(import.meta.dirname, '../../..')
    const target = join(parent, 'linked')
    await scaffold({ target, version: '0.1.0', plugins: ['mail-file'], link: repo })
    const { dependencies } = JSON.parse(await read(target, 'package.json'))
    expect(dependencies['@otwdesign/next']).toMatch(/^link:.*\/packages\/next$/)
    expect(dependencies['@otwdesign/plugin-mail-file']).toMatch(/^link:.*\/plugins\/mail-file$/)
    expect(dependencies['@otwdesign/cli']).toMatch(/^link:.*\/packages\/cli$/)
  })

  it('stops before writing anything when a plugin isn’t on npm', async () => {
    const target = join(parent, 'site')
    await expect(
      scaffold({ target, version: '0.3.1', plugins: ['@acme/missing'], resolveVersion }),
    ).rejects.toThrow("Can't find @acme/missing on npm")
    await expect(readdir(target)).rejects.toThrow('ENOENT')
  })

  it('refuses a directory with files in it, and bad plugin names', async () => {
    const full = join(parent, 'full')
    await mkdir(full)
    await writeFile(join(full, 'index.html'), '')
    await expect(scaffold({ target: full, version: '0.1.0' })).rejects.toThrow('is not empty')
    await expect(
      scaffold({ target: join(parent, 'x'), version: '0.1.0', plugins: ['Bad Name'] }),
    ).rejects.toThrow('Invalid plugin package name')
  })
})

describe('helpers', () => {
  it('names first-party plugins by their short name', () => {
    expect(pluginPackage('commerce-stripe')).toBe('@otwdesign/plugin-commerce-stripe')
    expect(pluginPackage('@acme/lms')).toBe('@acme/lms')
  })

  it('makes a package name from the directory', () => {
    expect(siteName('/sites/Ada’s Shop')).toBe('ada-s-shop')
    expect(() => siteName('/sites/---')).toThrow("Can't make a package name")
  })

  it('uses the package manager that ran it', () => {
    expect(detectPackageManager('pnpm/10.5.2 npm/? node/v26.5.0 darwin arm64')).toBe('pnpm')
    expect(detectPackageManager('yarn/4.9.0 npm/? node/v26.5.0')).toBe('yarn')
    expect(detectPackageManager('')).toBe('npm')
  })
})

/** apps/web is the CMS's own site; it must stay what a new site is, so its tests prove the template. */
describe('the template', () => {
  const web = resolve(import.meta.dirname, '../../../apps/web')
  it.each(['src/app/(site)/layout.tsx', 'src/app/globals.css', 'cms.mjs'])(
    'matches apps/web’s %s',
    async (file) => {
      expect(await readFile(join(TEMPLATE, file), 'utf8')).toBe(
        await readFile(join(web, file), 'utf8'),
      )
    },
  )

  it('matches apps/web’s next.config.ts, but for the headers apps/web sets for the browser tests', async () => {
    // apps/web hands withCms() headers of its own, written as owners write them, so that
    // e2e/frames.spec.ts can read what a built site sends for them. Everything else in the
    // file is the template's, to the letter: the import, the comment, the wrapper.
    const own = await readFile(join(web, 'next.config.ts'), 'utf8')
    const given = /^export default withCms\(\{\n[\s\S]*\n\}\)\n$/m.exec(own)
    expect(given, 'apps/web hands withCms() an object').not.toBeNull()
    expect(given![0]).toContain('async headers()')
    expect(own.replace(given![0], 'export default withCms({})\n')).toBe(
      await readFile(join(TEMPLATE, 'next.config.ts'), 'utf8'),
    )
  })

  it('has every compiler option Next.js adds on a first build, so building doesn’t rewrite it', async () => {
    const { compilerOptions } = JSON.parse(await readFile(join(TEMPLATE, 'tsconfig.json'), 'utf8'))
    // Next's suggested values (verify-typescript-setup); a missing one rewrites the whole file.
    expect(compilerOptions).toMatchObject({
      allowJs: true,
      esModuleInterop: true,
      incremental: true,
      isolatedModules: true,
      jsx: 'react-jsx',
      module: 'esnext',
      moduleResolution: 'bundler',
      noEmit: true,
      resolveJsonModule: true,
      skipLibCheck: true,
      strict: true,
    })
  })
})

describe('latestVersion', () => {
  it('reads the version npm view prints', () => {
    const calls: unknown[][] = []
    const run = (command: string, args: string[], options: { cwd: string }) => {
      calls.push([command, args, options.cwd])
      return '1.0.7\n'
    }
    expect(latestVersion('@otwdesign/plugin-performance', { cwd: '/sites', run })).toBe('1.0.7')
    expect(calls).toEqual([['npm', ['view', '@otwdesign/plugin-performance', 'version'], '/sites']])
  })

  it('says which plugin npm couldn’t find, and why', () => {
    const run = () => {
      throw Object.assign(new Error('Command failed'), {
        stderr:
          'npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/@acme%2fnope\n',
      })
    }
    expect(() => latestVersion('@acme/nope', { run })).toThrow(
      "Can't find @acme/nope on npm: npm error code E404",
    )
  })

  it('refuses output that isn’t a version', () => {
    expect(() => latestVersion('@acme/odd', { run: () => 'nope\n' })).toThrow(
      'npm view @acme/odd version printed "nope", not a version',
    )
  })
})
