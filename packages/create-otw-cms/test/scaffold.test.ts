import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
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
    expect(manifest.scripts.build).toBe('cms generate && next build')
    expect(manifest.scripts['build:deploy']).toBe(
      'cms generate && cms migrate --no-backup && next build',
    )
    // Route types come from Next.js, and go stale when `cms generate` moves a route.
    expect(manifest.scripts.typecheck).toBe('cms generate && next typegen && tsc --noEmit')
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
    expect(readme).toContain('pnpm cms update --check')
    expect(readme).not.toContain('{{')

    // The update workflow for git-based hosts, with this package manager's commands.
    const workflow = await read(target, '.github/workflows/cms-update.yml')
    expect(workflow).toContain("run: 'corepack enable && pnpm install --frozen-lockfile'")
    expect(workflow).toContain('pnpm cms update $PACKAGES $PLUGINS_ONLY --commit')
    // Plugins › Add Plugin and Delete on a git-based host run it with a plugin's name.
    expect(workflow).toContain('pnpm cms plugin add "$ADD_PLUGIN" --commit')
    expect(workflow).toContain('pnpm cms plugin remove "$REMOVE_PLUGIN" --commit')
    expect(workflow.replace(/\$\{\{[^}]*\}\}/g, '')).not.toContain('{{')
    expect(await read(target, '.gitignore')).toContain('.cms/')
  })

  it('writes npm commands for npm', async () => {
    const target = join(parent, 'site')
    await scaffold({ target, version: '0.1.0', packageManager: 'npm' })
    const readme = await read(target, 'README.md')
    expect(readme).toContain('npx --no cms update --check')
    expect(readme).toContain('npm run build')
    const workflow = await read(target, '.github/workflows/cms-update.yml')
    expect(workflow).toContain("run: 'npm ci'")
    expect(workflow).toContain('npx --no cms update $PACKAGES $PLUGINS_ONLY --commit')
  })

  it.each(['pnpm', 'npm', 'yarn', 'bun'] as const)(
    'never has %s fetch a package named cms: the command is the site’s own or nothing',
    async (packageManager) => {
      const target = join(parent, `own-${packageManager}`)
      await scaffold({ target, version: '0.1.0', packageManager })
      const written = [
        await read(target, 'README.md'),
        await read(target, '.github/workflows/cms-update.yml'),
        await read(target, 'Dockerfile'),
      ]
        .join('\n')
        // The README's own warning names the two spellings it warns of.
        .replace('a bare `npx cms` or `bunx cms` downloads', '')
      // npx and bunx download a package they don't find in the site, and the name `cms` on npm
      // is someone else's. Each is told not to; pnpm and yarn only ever run what is installed.
      expect(written).not.toMatch(/\bnpx (?!--no )/)
      expect(written).not.toMatch(/\bbunx (?!--no-install )/)
      expect(written).not.toMatch(/"npx", (?!"--no", )/)
      expect(written).not.toMatch(/"bunx", (?!"--no-install", )/)
      expect(written).toMatch(/\b(pnpm|yarn|npx --no|bunx --no-install) cms update --check/)
    },
  )

  it.each([
    [
      'pnpm',
      'RUN corepack enable && pnpm install --frozen-lockfile && pnpm build',
      '["pnpm", "cms", "migrate"]',
    ],
    ['npm', 'RUN npm ci && npm run build', '["npx", "--no", "cms", "migrate"]'],
    [
      'yarn',
      'RUN corepack enable && yarn install --immutable && yarn build',
      '["yarn", "cms", "migrate"]',
    ],
    [
      'bun',
      'RUN npm install --global bun && bun install --frozen-lockfile && bun run build',
      '["bunx", "--no-install", "cms", "migrate"]',
    ],
  ] as const)(
    'writes a Dockerfile that builds with %s, into an image of the standalone server',
    async (packageManager, build, migrate) => {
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
  it.each(['src/app/(site)/layout.tsx', 'src/app/globals.css', 'next.config.ts'])(
    'matches apps/web’s %s',
    async (file) => {
      expect(await readFile(join(TEMPLATE, file), 'utf8')).toBe(
        await readFile(join(web, file), 'utf8'),
      )
    },
  )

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
