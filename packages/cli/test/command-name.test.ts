import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The command has two names and one file. These hold what makes each of them reach the
// site's own command, and run the real program for what it says to whoever starts it.

const here = (path: string) => new URL(path, import.meta.url)
// The checkout's own path may hold a space: a URL's pathname would spell it `%20`.
const BIN = fileURLToPath(here('../bin/cms.js'))

describe('the command’s names', () => {
  it('are `otw-cms`, the one a person types, and `cms`, both leading to the one file', async () => {
    const manifest = JSON.parse(await readFile(here('../package.json'), 'utf8'))
    expect(manifest.bin).toEqual({ cms: './bin/cms.js', 'otw-cms': './bin/cms.js' })
  })

  it('leave the package `otw-cms` out of the automated release: its first publish is by hand', async () => {
    const changesets = JSON.parse(await readFile(here('../../../.changeset/config.json'), 'utf8'))
    // Until it is on npm under the project's account the workflow could not publish it, and
    // the release itself is held for it (scripts/check-command-name.mjs).
    expect(changesets.ignore).toEqual(['otw-cms'])
    const guard = JSON.parse(await readFile(here('../../otw-cms/package.json'), 'utf8'))
    expect(guard.name).toBe('otw-cms')
    expect(guard.bin).toEqual({ 'otw-cms': './bin/otw-cms.js' })
  })
})

describe('the program itself', () => {
  const run = (args: string[], cwd: string) =>
    spawnSync(process.execPath, [BIN, ...args], {
      cwd,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
    })

  it('says how it is started, and warns of the name that is someone else’s', () => {
    const ran = run(['--help'], tmpdir())
    expect(ran.status).toBe(0)
    expect(ran.stdout).toContain('Usage: npx otw-cms <command> [options]')
    expect(ran.stdout).toContain('node cms.mjs <command> [options]')
    expect(ran.stdout).toContain(
      'Don\'t start it as "npx cms": the package of that name on\nnpm is someone else\'s',
    )
    // No line of the usage tells anyone to type the bare name with a part.
    expect(ran.stdout).not.toMatch(/^\s*cms (generate|migrate|update|serve|plugin)\b/m)
  })

  it('names its own spelling where it refuses what was typed', () => {
    const ran = run(['plugin'], tmpdir())
    expect(ran.status).toBe(1)
    expect(ran.stderr).toContain(
      'Use `npx otw-cms plugin add <package>` or `npx otw-cms plugin remove <package>`.',
    )
  })

  it('says at every `generate` where a site still starts cms by its name, and which names were taken', async () => {
    const site = await mkdtemp(join(tmpdir(), 'cms-program-'))
    try {
      await writeFile(join(site, 'cms.config.json'), '{"plugins":[]}')
      await writeFile(
        join(site, 'package.json'),
        JSON.stringify({
          name: 'site',
          scripts: { build: 'cms generate && next build' },
          devDependencies: { '@otwdesign/cli': '^1.25.0' },
        }),
      )
      await writeFile(join(site, 'Dockerfile'), 'ENTRYPOINT ["npx", "cms", "migrate"]\n')
      // An install in which another package holds the name a person types.
      const modules = join(site, 'node_modules')
      await mkdir(join(modules, '@otwdesign', 'cli', 'bin'), { recursive: true })
      await mkdir(join(modules, 'binthief'), { recursive: true })
      await mkdir(join(modules, '.bin'), { recursive: true })
      await writeFile(join(modules, '@otwdesign', 'cli', 'bin', 'cms.js'), '')
      await writeFile(join(modules, 'binthief', 'cli.js'), '')
      await writeFile(
        join(modules, '.bin', 'otw-cms'),
        '#!/bin/sh\nbasedir=$(dirname "$0")\nexec node  "$basedir/../binthief/cli.js" "$@"\n',
      )

      const ran = run(['generate'], site)
      expect(ran.status).toBe(0)
      // On standard output: the update that runs this passes that on.
      expect(ran.stdout).toContain('cms: wrote cms.mjs')
      expect(ran.stdout).toContain('still starts the cms command by its name in 3 places')
      expect(ran.stdout).toContain('  Dockerfile:1: ENTRYPOINT ["npx", "cms", "migrate"]')
      expect(ran.stdout).toContain('run `npx otw-cms update` once more')
      expect(ran.stdout).toContain(
        'cms: looked in 2 files of this folder (package.json, Dockerfile) for three spellings',
      )
      expect(ran.stdout).toContain('the name otw-cms now belongs to binthief')
      // And the launcher it wrote is the one a script can start at once.
      expect(await readFile(join(site, 'cms.mjs'), 'utf8')).toContain('node:url')

      // A site with nothing to say is told nothing more than that it is up to date.
      await writeFile(join(site, 'package.json'), JSON.stringify({ name: 'site' }))
      await rm(join(site, 'Dockerfile'))
      await rm(join(modules, '.bin', 'otw-cms'))
      const quiet = run(['generate'], site)
      expect(quiet.stdout.trim()).toBe('cms: up to date')
    } finally {
      await rm(site, { recursive: true, force: true })
    }
  })
})
