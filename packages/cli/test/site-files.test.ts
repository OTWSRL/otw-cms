import { link, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { generate } from '../src/generate.ts'
import { findMentions } from '../src/site-check.ts'
import { readSitePackages, writeConfig, writeManifest } from '../src/update.ts'

// The site's package.json and cms.config.json are a repository's, whose writer chooses what
// they are: every read of them is bounded, and no write goes through a link (round eight's
// m4, finding 2). A file past the bound stands in for one without end here: read without a
// bound, a link to /dev/zero brought the machine down.

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cms-site-files-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

/** Valid JSON, two megabytes long. */
const huge = (json: object) => `${JSON.stringify(json)}${' '.repeat(2 * 1024 * 1024)}`
const site = { name: 'site', dependencies: { '@otwdesign/next': '^1.26.0' } }

describe('the site’s own files', () => {
  it('are read up to a bound by generate, the update’s plan and the list of lines', async () => {
    await writeFile(join(root, 'package.json'), JSON.stringify(site))
    await writeFile(join(root, 'cms.config.json'), huge({ plugins: [] }))
    await expect(generate({ root })).rejects.toThrow('more than the 1048576 read here')
    await expect(readSitePackages(root)).rejects.toThrow('more than the 1048576 read here')
    await writeFile(join(root, 'cms.config.json'), '{"plugins":[]}')
    await writeFile(join(root, 'package.json'), huge(site))
    await expect(readSitePackages(root)).rejects.toThrow('more than the 1048576 read here')
    await expect(writeManifest(root, [])).rejects.toThrow('more than the 1048576 read here')
    // The list is only shown: a file past the bound is not read, and nothing else stops. Its
    // script would be found in a file within it (round nine's n4, finding 8: J7).
    const scripted = { ...site, scripts: { build: 'cms generate && next build' } }
    await writeFile(join(root, 'package.json'), JSON.stringify(scripted))
    expect((await findMentions(root)).found).toHaveLength(1)
    await writeFile(join(root, 'package.json'), huge(scripted))
    expect((await findMentions(root)).found).toEqual([])
  })

  it('are never written into where they have another name elsewhere (a hard link)', async () => {
    // O_NOFOLLOW passes a hard link: written in place, another project's package.json took
    // this site's update (round nine's n4, finding 6). Such a file is replaced, not written.
    const outside = await mkdtemp(join(tmpdir(), 'cms-outside-'))
    try {
      const theirs = JSON.stringify({
        name: 'theirs',
        dependencies: { '@otwdesign/next': '^1.26.0' },
      })
      await writeFile(join(outside, 'package.json'), theirs)
      await link(join(outside, 'package.json'), join(root, 'package.json'))
      await writeManifest(root, [{ name: '@otwdesign/next', from: '1.26.0', to: '1.26.1' }])
      expect(await readFile(join(outside, 'package.json'), 'utf8')).toBe(theirs)
      expect(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).dependencies).toEqual({
        '@otwdesign/next': '^1.26.1',
      })
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('are never written through a link, which could lead outside the site', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'cms-outside-'))
    try {
      await writeFile(join(outside, 'package.json'), JSON.stringify(site))
      await writeFile(join(outside, 'cms.config.json'), '{"plugins":[]}')
      await symlink(join(outside, 'package.json'), join(root, 'package.json'))
      await symlink(join(outside, 'cms.config.json'), join(root, 'cms.config.json'))
      await expect(
        writeManifest(root, [{ name: '@otwdesign/next', from: '1.26.0', to: '1.26.1' }]),
      ).rejects.toThrow('package.json is a link, and is not read')
      await expect(
        writeConfig(root, [{ name: '@acme/forum', from: '', to: '1.0.0' }]),
      ).rejects.toThrow('cms.config.json is a link, and is not read')
      expect(await readFile(join(outside, 'package.json'), 'utf8')).toBe(JSON.stringify(site))
      expect(await readFile(join(outside, 'cms.config.json'), 'utf8')).toBe('{"plugins":[]}')
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })
})
