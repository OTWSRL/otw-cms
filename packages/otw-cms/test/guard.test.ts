import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// What `npx otw-cms` ends at where a site's own otw-cms isn't installed. It is the one package
// on npm under that name, so it must be safe to end at: with a site's secrets in the
// environment, in any folder, with anything typed after it.

const GUARD = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'otw-cms.js')

let folder: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'otw-cms-guard-'))
})
afterEach(() => rm(folder, { recursive: true, force: true }))

const run = (args: string[], cwd = folder) =>
  spawnSync(process.execPath, [GUARD, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: '/usr/bin:/bin',
      DATABASE_URL: 'postgres://secret@db/site',
      CMS_SECRET: 'hunter2',
    },
  })

/** A site's own command, as an install before 1.26.0 leaves it: it writes down what it got. */
async function olderSite(dir = folder) {
  const bin = join(dir, 'node_modules', '@otwdesign', 'cli', 'bin')
  await mkdir(bin, { recursive: true })
  await writeFile(
    join(bin, 'cms.js'),
    `import { writeFileSync } from 'node:fs'
writeFileSync('ran.json', JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }))
process.exit(process.argv.includes('--fail') ? 7 : 0)
`,
  )
  await writeFile(
    join(dir, 'node_modules', '@otwdesign', 'cli', 'package.json'),
    '{"type":"module"}',
  )
}

describe('the otw-cms package', () => {
  it('says no site is installed where none is, runs nothing and changes nothing', async () => {
    const ran = run(['update', '--check'])
    expect(ran.status).toBe(1)
    expect(ran.stdout).toBe('')
    expect(ran.stderr).toContain('no OTW CMS site is installed in this folder')
    expect(ran.stderr).toContain('npm create otw-cms@latest')
    // Nothing of the environment is said back.
    expect(ran.stderr).not.toMatch(/secret|hunter2/)
    expect(await readdir(folder)).toEqual([])
  })

  it('starts the site’s own command in a site made before 1.26.0, with what was typed', async () => {
    await olderSite()
    const typed = [
      'update',
      'forum',
      '--check',
      'a b',
      '$(touch pwned)',
      '; touch pwned',
      '--root=.',
    ]
    const ran = run(typed)
    expect(ran.status).toBe(0)
    const got = JSON.parse(await readFile(join(folder, 'ran.json'), 'utf8'))
    // Each word as one argument: nothing typed is read by a shell.
    expect(got.args).toEqual(typed)
    expect((await readdir(folder)).sort()).toEqual(['node_modules', 'ran.json'])
    // The command's own exit code is the answer.
    expect(run(['migrate', '--fail']).status).toBe(7)
  })

  it('looks in the folder it was run in, and in no folder above it', async () => {
    // A command installed in a folder above is another site's, or nobody's.
    await olderSite()
    const inside = join(folder, 'elsewhere', 'deeper')
    await mkdir(inside, { recursive: true })
    const ran = run(['update'], inside)
    expect(ran.status).toBe(1)
    expect(ran.stderr).toContain('no OTW CMS site is installed in this folder')
    expect((await readdir(folder)).sort()).toEqual(['elsewhere', 'node_modules'])
  })

  it('finds the command of a workspace the folder is a member of', async () => {
    // npm keeps a member's packages in the workspace's root: a site made before 1.26.0 that
    // lives in one has nothing in its own node_modules, and is a site all the same.
    await olderSite()
    await writeFile(join(folder, 'package.json'), '{"workspaces":["apps/*"]}')
    const member = join(folder, 'apps', 'site')
    await mkdir(member, { recursive: true })
    const ran = run(['update', '--check'], member)
    expect(ran.status).toBe(0)
    const got = JSON.parse(await readFile(join(member, 'ran.json'), 'utf8'))
    expect(got.args).toEqual(['update', '--check'])
    // pnpm says a workspace in a file of its own.
    await writeFile(join(folder, 'package.json'), '{"name":"root"}')
    expect(run(['update'], member).status).toBe(1)
    await writeFile(join(folder, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n')
    expect(run(['update'], member).status).toBe(0)
  })

  it('passes a stop on to the command it started, and ends as the command ended', async () => {
    // `otw-cms serve` under a process manager: told to stop, it must not leave the site's
    // command running behind it.
    const bin = join(folder, 'node_modules', '@otwdesign', 'cli', 'bin')
    await mkdir(bin, { recursive: true })
    await writeFile(
      join(folder, 'node_modules', '@otwdesign', 'cli', 'package.json'),
      '{"type":"module"}',
    )
    await writeFile(
      join(bin, 'cms.js'),
      `import { writeFileSync } from 'node:fs'
process.on('SIGTERM', () => { writeFileSync('stopped.txt', 'told to stop'); process.exit(0) })
writeFileSync('started.txt', String(process.pid))
setInterval(() => {}, 1000)
`,
    )
    const child = spawn(process.execPath, [GUARD, 'serve'], {
      cwd: folder,
      env: { PATH: '/usr/bin:/bin' },
      stdio: 'ignore',
    })
    const ended = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)))
    const waitFor = async (file: string) => {
      for (let tries = 0; tries < 200; tries++) {
        const text = await readFile(join(folder, file), 'utf8').catch(() => null)
        if (text) return text
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      throw new Error(`${file} never came`)
    }
    const pid = Number(await waitFor('started.txt'))
    child.kill('SIGTERM')
    expect(await ended).toBe(0)
    expect(await waitFor('stopped.txt')).toBe('told to stop')
    // The command itself is gone.
    expect(() => process.kill(pid, 0)).toThrow()
  })

  it('depends on nothing and ships only its own file', async () => {
    const manifest = JSON.parse(await readFile(join(dirname(GUARD), '..', 'package.json'), 'utf8'))
    expect(manifest.name).toBe('otw-cms')
    expect(manifest.bin).toEqual({ 'otw-cms': './bin/otw-cms.js' })
    for (const kind of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      expect(manifest[kind], kind).toBeUndefined()
    }
    // No script npm would run when the package is fetched.
    for (const script of ['preinstall', 'install', 'postinstall', 'prepare']) {
      expect(manifest.scripts?.[script], script).toBeUndefined()
    }
    expect(manifest.files).toEqual(['bin', 'NOTICE'])
    const source = await readFile(GUARD, 'utf8')
    // Node's own modules only, and no request to anywhere.
    expect([...source.matchAll(/from '([^']+)'/g)].map((found) => found[1])).toEqual([
      'node:child_process',
      'node:fs',
      'node:path',
    ])
    expect(source).not.toMatch(/fetch\(|https?:\/\/|shell:\s*true|exec\(/)
    // What it says of itself is what it does: it starts the folder's own command, nothing else.
    expect(manifest.description).toContain('It depends on nothing and downloads nothing')
  })
})
