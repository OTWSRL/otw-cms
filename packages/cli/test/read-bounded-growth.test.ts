import type * as Fs from 'node:fs/promises'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// A file that grows once it was judged is read as it was judged, never past it: the bound is
// what was judged (round nine's RB5, round ten's o4 finding 8, RB6). The file grows the moment
// its size is read through its own handle, as a writer racing the read would make it.
let growing: string | null = null
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof Fs>()
  return {
    ...real,
    open: async (...args: Parameters<typeof Fs.open>) => {
      const handle = await real.open(...args)
      if (growing !== null && args[0] === growing) {
        const stat = handle.stat.bind(handle)
        handle.stat = (async (...options: Parameters<typeof handle.stat>) => {
          const judged = await stat(...options)
          await real.appendFile(growing!, 'x'.repeat(4096))
          return judged
        }) as typeof handle.stat
      }
      return handle
    },
  }
})

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cms-bounded-growth-'))
})
afterEach(async () => {
  growing = null
  await rm(dir, { recursive: true, force: true })
})

it('reads a file that grows after it was judged only as far as it was judged', async () => {
  const { readBounded } = await import('../src/read-bounded.ts')
  const file = join(dir, 'package.json')
  await writeFile(file, '{"name":"site"}')
  growing = file
  expect(await readBounded(file, 64)).toBe('{"name":"site"}')
})
