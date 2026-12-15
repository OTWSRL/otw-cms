import { readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { filesOf, problems } from '../../../scripts/check-command-name.mjs'

// The release is held until `otw-cms` on npm is the project's own. Every message of the CMS
// tells people to type that name, and outside an installed site npx answers it from the
// registry: with the package here, or with whatever anybody else published first.

const here = (path: string) => new URL(path, import.meta.url)
const manifest = JSON.parse(await readFile(here('../package.json'), 'utf8'))
const file = await readFile(here('../bin/otw-cms.js'))
const own = { manifest, file }

/** A tar archive of files, as npm packs them. */
function tar(files: Record<string, string | Buffer>): Buffer {
  const blocks: Buffer[] = []
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    const header = Buffer.alloc(512)
    header.write(name, 0)
    header.write(data.length.toString(8).padStart(11, '0'), 124)
    header.write('0', 156)
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)])
}
const packed = (files: Record<string, string | Buffer>) => gzipSync(tar(files))
const OURS = [{ name: 'otw-owner' }]

function registry({
  maintainers = OURS,
  version = manifest.version as string,
  files = {
    'package/package.json': JSON.stringify(manifest),
    'package/bin/otw-cms.js': file,
  } as Record<string, string | Buffer>,
  published = true,
  cliMaintainers = OURS,
} = {}) {
  return {
    packument: async (name: string) => {
      if (name === '@otwdesign/cli') return { maintainers: cliMaintainers }
      if (!published) return null
      return {
        maintainers,
        'dist-tags': { latest: version },
        versions: { [version]: { dist: { tarball: 'https://registry.example/otw-cms.tgz' } } },
      }
    },
    tarball: async () => packed(files),
    own,
  }
}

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
    expect((await problems(registry({ maintainers: [{ name: 'somebody-else' }] })))[0]).toContain(
      'is held by somebody-else, and somebody-else does not hold @otwdesign/cli',
    )
    // One of ours and a stranger beside them is a stranger all the same.
    expect(
      await problems(registry({ maintainers: [...OURS, { name: 'somebody-else' }] })),
    ).toHaveLength(1)
    // Nobody named at all, or nothing to compare with.
    expect(await problems(registry({ maintainers: [] }))).toHaveLength(1)
    expect((await problems(registry({ cliMaintainers: [] })))[0]).toContain("Can't tell who holds")
  })

  it('holds it when the registry’s copy is another version, or not this repository’s file', async () => {
    expect((await problems(registry({ version: '0.9.0' })))[0]).toContain(
      `otw-cms on npm is 0.9.0, and this repository has ${manifest.version}`,
    )
    const other = {
      'package/package.json': JSON.stringify(manifest),
      'package/bin/otw-cms.js': 'console.log("not ours")\n',
    }
    expect((await problems(registry({ files: other })))[0]).toContain(
      "doesn't hold this repository's ./bin/otw-cms.js",
    )
  })

  it('holds it when the registry’s copy brings anything with it, or runs when fetched', async () => {
    const withMore = (more: object) => ({
      'package/package.json': JSON.stringify({ ...manifest, ...more }),
      'package/bin/otw-cms.js': file,
    })
    expect(
      (await problems(registry({ files: withMore({ dependencies: { leftpad: '1.0.0' } }) })))[0],
    ).toContain('has dependencies')
    expect(
      (await problems(registry({ files: withMore({ scripts: { postinstall: 'node x.js' } }) })))[0],
    ).toContain('runs a script when it is fetched: postinstall')
    expect(
      (
        await problems(
          registry({ files: withMore({ bin: { 'otw-cms': './bin/otw-cms.js', cms: './x.js' } }) }),
        )
      )[0],
    ).toContain('declares other commands')
  })

  it('reads an archive’s files by their names, long ones too', () => {
    const files = filesOf(tar({ 'package/a.js': 'one', 'package/deep/b.js': 'x'.repeat(700) }))
    expect([...files.keys()]).toEqual(['package/a.js', 'package/deep/b.js'])
    expect(files.get('package/a.js')!.toString()).toBe('one')
    expect(files.get('package/deep/b.js')!.length).toBe(700)
  })

  it('stands in the release workflow before anything is packed', async () => {
    const workflow = await readFile(here('../../../.github/workflows/release.yml'), 'utf8')
    const check = workflow.indexOf('node scripts/check-command-name.mjs')
    const pack = workflow.indexOf('changesets/action/pack@v2')
    const publish = workflow.indexOf('changesets/action/publish@v2')
    expect(check).toBeGreaterThan(0)
    // In the job that packs, which the publish job waits for: a failure there publishes nothing.
    expect(check).toBeLessThan(pack)
    expect(pack).toBeLessThan(publish)
    expect(workflow).toMatch(/publish:\n\s+needs: pack/)
  })
})
