import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { check, entriesOf, problems } from '../../../scripts/check-command-name.mjs'

// The release is held until `otw-cms` on npm is the project's own. Every message of the CMS
// tells people to type that name, and outside an installed site npx answers it from the
// registry: with the package here, or with whatever anybody else published first.

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const manifest = JSON.parse(await readFile(here('../package.json'), 'utf8'))
const guard = await readFile(here('../bin/otw-cms.js'))
const OURS = [{ name: 'otw-owner' }]
const URL_OF_FILE = 'https://registry.example/otw-cms.tgz'

const scratch = await mkdtemp(join(tmpdir(), 'otw-cms-gate-'))
afterAll(() => rm(scratch, { recursive: true, force: true }))

let archives = 0
/** A package's archive, made by `tar` itself from files, and from links where a value is one. */
async function packed(files: Record<string, string | Buffer | { link: string }>): Promise<Buffer> {
  const folder = join(scratch, `archive-${++archives}`)
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true })
    if (typeof content === 'object' && 'link' in content) {
      await symlink(content.link, join(folder, name))
    } else await writeFile(join(folder, name), content)
  }
  execFileSync('tar', ['-czf', `${folder}.tgz`, '-C', folder, 'package'])
  return readFile(`${folder}.tgz`)
}
/** The package as this repository packs it. */
const ownFiles = (more: Record<string, string | Buffer | { link: string }> = {}) => ({
  'package/package.json': JSON.stringify(manifest),
  'package/bin/otw-cms.js': guard,
  ...more,
})
const own = await packed(ownFiles())

interface Registry {
  maintainers?: unknown
  cliMaintainers?: unknown
  version?: string
  /** What the registry says of the version, beside where its file is. */
  record?: Record<string, unknown>
  files?: Record<string, string | Buffer | { link: string }>
  published?: boolean
}
function registry({
  maintainers = OURS,
  cliMaintainers = OURS,
  version = manifest.version as string,
  record = { bin: manifest.bin },
  files = ownFiles(),
  published = true,
}: Registry = {}) {
  return {
    packument: async (name: string) => {
      if (name === '@otwdesign/cli') return { maintainers: cliMaintainers }
      if (!published) return null
      return {
        maintainers,
        'dist-tags': { latest: version },
        versions: { [version]: { ...record, dist: { tarball: URL_OF_FILE } } },
      }
    },
    tarball: async () => packed(files),
    own,
  }
}
const held = async (given: Registry) => (await problems(registry(given))).join('\n')

describe('the release gate on the command’s name', () => {
  it('passes when the registry holds this repository’s package, in the project’s hands', async () => {
    expect(await problems(registry())).toEqual([])
  })

  it('holds the release while the name is on npm for nobody: whoever comes first would have it', async () => {
    const found = await problems(registry({ published: false }))
    expect(found[0]).toContain('otw-cms is not on npm')
    expect(found[1]).toContain('cd packages/otw-cms && npm publish --access public')
  })

  it('holds it when someone who doesn’t hold the CMS’s packages holds the name', async () => {
    expect(await held({ maintainers: [{ name: 'somebody-else' }] })).toContain(
      'is held by somebody-else, and somebody-else does not hold @otwdesign/cli',
    )
    // One of ours and a stranger beside them is a stranger all the same.
    expect(await held({ maintainers: [...OURS, { name: 'somebody-else' }] })).toContain(
      'somebody-else does not hold',
    )
  })

  it('holds it when it can’t tell who holds either: no list, no names, two with no name each', async () => {
    // Two people without a name are not the same person.
    for (const nameless of [
      [],
      null,
      [{ email: 'a@example.com' }],
      ['otw-owner'],
      [{ name: '' }],
      [null],
      'otw-owner',
    ]) {
      expect(await held({ maintainers: nameless }), JSON.stringify(nameless)).toContain(
        "Can't tell who holds otw-cms on npm",
      )
      expect(await held({ cliMaintainers: nameless }), JSON.stringify(nameless)).toContain(
        "Can't tell who holds @otwdesign/cli on npm",
      )
    }
    expect(
      await held({ maintainers: [{ email: 'x@example.com' }], cliMaintainers: [{ email: 'y' }] }),
    ).toContain("Can't tell who holds")
  })

  it('holds it when the registry’s copy is another version', async () => {
    expect(await held({ version: '0.9.0' })).toContain(
      `otw-cms on npm is 0.9.0, and this repository has ${manifest.version}`,
    )
  })

  it('holds it when the registry’s own record of the version says more than the repository does', async () => {
    // What npm reads at an install is the registry's record, not the package.json in the file.
    const record = (more: Record<string, unknown>) =>
      held({ record: { bin: manifest.bin, ...more } })
    for (const kind of [
      'dependencies',
      'optionalDependencies',
      'peerDependencies',
      'bundleDependencies',
      'bundledDependencies',
    ]) {
      expect(await record({ [kind]: { leftpad: '1.0.0' } }), kind).toContain(`it has ${kind}`)
    }
    for (const script of [
      'preinstall',
      'install',
      'postinstall',
      'prepare',
      'prepublish',
      'preuninstall',
      'uninstall',
      'postuninstall',
    ]) {
      expect(await record({ scripts: { [script]: 'node x.js' } }), script).toContain(
        `something runs when it is installed (${script})`,
      )
    }
    expect(await record({ hasInstallScript: true })).toContain('(hasInstallScript)')
    // A binding.gyp in the file makes npm run node-gyp, and the registry marks it so.
    expect(await record({ gypfile: true })).toContain('(gypfile)')
    expect(
      await record({ bin: { 'otw-cms': './bin/otw-cms.js', cms: './bin/otw-cms.js' } }),
    ).toContain('names other commands')
    expect(await record({ bin: { 'otw-cms': './bin/other.js' } })).toContain('names other commands')
    expect(await held({ record: {} })).toContain('names other commands')
    // A test script, which nothing runs at an install, is no reason to hold.
    expect(await record({ scripts: { test: 'vitest' } })).toBe('')
  })

  it('holds it when the file npm would unpack is not what this repository packs, entry for entry', async () => {
    const differs = (files: Record<string, string | Buffer | { link: string }>) => held({ files })
    expect(
      await differs(ownFiles({ 'package/bin/otw-cms.js': 'console.log("not ours")\n' })),
    ).toContain('Entries that differ, or are in one and not the other: package/bin/otw-cms.js')
    // One file more: a binding.gyp, a second command, anything.
    expect(await differs(ownFiles({ 'package/binding.gyp': '{}' }))).toContain(
      'package/binding.gyp',
    )
    expect(await differs(ownFiles({ 'package/bin/cms.js': 'x' }))).toContain('package/bin/cms.js')
    // One file fewer.
    expect(await differs({ 'package/package.json': JSON.stringify(manifest) })).toContain(
      'package/bin/otw-cms.js',
    )
    // The same name, not a file: a link to somewhere else.
    expect(
      await differs(ownFiles({ 'package/bin/otw-cms.js': { link: '/usr/bin/env' } })),
    ).toContain('package/bin/otw-cms.js')
    // Another package.json inside: other commands, other scripts.
    expect(
      await differs(
        ownFiles({ 'package/package.json': JSON.stringify({ ...manifest, bin: { cms: './x' } }) }),
      ),
    ).toContain('package/package.json')
  })

  it('reads an archive as tar itself unpacks it: every entry, a file by its bytes', async () => {
    const entries = entriesOf(
      await packed({
        'package/a.js': 'one',
        'package/deep/b.js': 'x'.repeat(700),
        'package/link': { link: 'a.js' },
      }),
    )
    expect([...entries.keys()].sort()).toEqual([
      'package/a.js',
      'package/deep/b.js',
      'package/link',
    ])
    expect(String(entries.get('package/a.js'))).toBe('one')
    expect((entries.get('package/deep/b.js') as Buffer).length).toBe(700)
    expect(entries.get('package/link')).toBe('not a file (l)')
    // What isn't an archive is not read as an empty one.
    expect(() => entriesOf(Buffer.from('not an archive'))).toThrow()
  })
})

describe('the gate as the release runs it', () => {
  const answer = (body: unknown) => new Response(JSON.stringify(body))
  /** A registry by its addresses; `null` is its 404. */
  function io(answers: Record<string, () => Response | null | Promise<Response | null>>) {
    const said: string[] = []
    return {
      said,
      io: {
        get: async (url: string) => {
          const found = answers[url]
          if (!found) throw new Error(`${url} answered 500`)
          return found()
        },
        pack: () => own,
        say: (line: string) => void said.push(line),
      },
    }
  }
  const good = {
    'https://registry.npmjs.org/otw-cms': () =>
      answer({
        maintainers: OURS,
        'dist-tags': { latest: manifest.version },
        versions: { [manifest.version]: { bin: manifest.bin, dist: { tarball: URL_OF_FILE } } },
      }),
    'https://registry.npmjs.org/@otwdesign%2fcli': () => answer({ maintainers: OURS }),
    [URL_OF_FILE]: async () => new Response(new Uint8Array(await packed(ownFiles()))),
  }

  it('ends with 0 only when nothing holds the release, and says which it was', async () => {
    const passing = io(good)
    expect(await check(passing.io)).toBe(0)
    expect(passing.said).toEqual([
      'otw-cms on npm is what this repository packs, held by the project.',
    ])
  })

  it('ends with 1 when the name is nobody’s, and says how to make it ours', async () => {
    const nobody = io({ ...good, 'https://registry.npmjs.org/otw-cms': () => null })
    expect(await check(nobody.io)).toBe(1)
    expect(nobody.said[0]).toContain('The release is held')
    expect(nobody.said.join('\n')).toContain('npm publish --access public')
  })

  it('ends with 1 when it could not find out: not knowing is not passing', async () => {
    // Any answer that isn't the package or a plain 404: an error page, a gateway's timeout.
    const broken = Object.fromEntries(
      Object.entries(good).filter(([url]) => url !== 'https://registry.npmjs.org/otw-cms'),
    )
    const failing = io(broken)
    expect(await check(failing.io)).toBe(1)
    expect(failing.said.join('\n')).toContain(
      "Couldn't check: https://registry.npmjs.org/otw-cms answered 500",
    )
    // The version is listed and its file is not there.
    const noFile = io({ ...good, [URL_OF_FILE]: () => null })
    expect(await check(noFile.io)).toBe(1)
    expect(noFile.said.join('\n')).toContain(`Couldn't check: ${URL_OF_FILE} is not there`)
    // The repository's own package can't be packed.
    const noPack = io(good)
    noPack.io.pack = () => {
      throw new Error('npm pack made no archive')
    }
    expect(await check(noPack.io)).toBe(1)
  })

  it('is the script’s own exit code, with a registry that never answers given up on', async () => {
    // The real script, against a registry stood in by a file loaded before it: one that says
    // the name is nobody's, and one that takes the request and never answers.
    const script = here('../../../scripts/check-command-name.mjs')
    const stub = join(scratch, 'stub.mjs')
    await writeFile(
      stub,
      `const how = process.env.GATE_STUB
globalThis.fetch = (url, { signal } = {}) =>
  how === 'silent'
    ? new Promise((_, reject) => {
        // As an open connection does, it keeps the process waiting.
        const open = setInterval(() => {}, 1000)
        signal?.addEventListener('abort', () => (clearInterval(open), reject(signal.reason)))
      })
    : Promise.resolve(new Response('<html>Bad gateway</html>', { status: Number(how) }))
// A registry that never answers is waited for this long, not thirty seconds, in a test.
const timeout = AbortSignal.timeout
AbortSignal.timeout = () => timeout.call(AbortSignal, 300)
`,
    )
    const run = (how: string) =>
      spawnSync(process.execPath, ['--import', stub, script], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: scratch, GATE_STUB: how, npm_config_offline: 'true' },
        timeout: 60_000,
      })
    const nobody = run('404')
    expect(nobody.status).toBe(1)
    expect(nobody.stderr).toContain('otw-cms is not on npm')
    // An error page is no answer about the name: read as one, it would be "nobody's" or worse.
    const broken = run('502')
    expect(broken.status).toBe(1)
    expect(broken.stderr).toContain(
      "Couldn't check: https://registry.npmjs.org/otw-cms answered 502",
    )
    const silent = run('silent')
    expect(silent.status).toBe(1)
    expect(silent.stderr).toContain("Couldn't check")
  })

  it('stands before anything is packed or published, where nothing lets a failure through', async () => {
    const workflow = await readFile(here('../../../.github/workflows/release.yml'), 'utf8')
    const lines = workflow.split('\n')
    const at = lines.findIndex((line) => line.includes('node scripts/check-command-name.mjs'))
    const step = lines.slice(at, at + 3).join('\n')
    expect(lines[at]!.trim()).toBe('- run: node scripts/check-command-name.mjs')
    expect(step).toContain('timeout-minutes: 5')
    expect(workflow).not.toMatch(/check-command-name\.mjs.*(\|\||;|&)/)
    expect(workflow).not.toContain('continue-on-error')
    const check = workflow.indexOf('node scripts/check-command-name.mjs')
    const pack = workflow.indexOf('changesets/action/pack@v2')
    const publish = workflow.indexOf('changesets/action/publish@v2')
    // In the job that packs, which the publish job waits for: a failure there publishes nothing.
    expect(check).toBeLessThan(pack)
    expect(pack).toBeLessThan(publish)
    expect(workflow).toMatch(/publish:\n\s+needs: pack/)
    // A release run by hand goes through the same gate.
    const root = JSON.parse(await readFile(here('../../../package.json'), 'utf8'))
    expect(root.scripts.release).toBe('node scripts/check-command-name.mjs && changeset publish')
  })
})
