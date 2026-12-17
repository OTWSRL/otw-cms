import type * as FsPromises from 'node:fs/promises'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// A link put in the note's place between the removal of what was there and the write: the
// note is made with O_EXCL, so the write fails rather than going through the link (round
// eight's m4, finding 2). The removal is the real one, then a link takes the place.
let outside = ''
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof FsPromises>()
  return {
    ...real,
    rm: async (path: string, options?: Parameters<typeof FsPromises.rm>[1]) => {
      await real.rm(path, options)
      if (String(path).endsWith('install-owed') && outside) {
        await real.symlink(join(outside, 'made-through-the-link'), path)
      }
    },
  }
})

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cms-owed-race-'))
  outside = await mkdtemp(join(tmpdir(), 'cms-owed-outside-'))
})
afterEach(async () => {
  const dirs = [root, outside]
  outside = ''
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

it('never writes the note through a link that took its place after the removal', async () => {
  const { oweInstall } = await import('../src/update.ts')
  await expect(oweInstall(root, { kind: 'update', commit: false })).rejects.toMatchObject({
    code: 'EEXIST',
  })
  expect(await readdir(outside)).toEqual([])
})
