import { execFileSync } from 'node:child_process'
import { closeSync, constants, openSync, readSync } from 'node:fs'
import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as Bounded from '../src/read-bounded.ts'

// A link put in package.json's place between the read and the write: the write opens with
// O_NOFOLLOW and refuses it, so nothing goes through to where it leads (round nine's n4,
// finding 8, J2). The read is the real one; then the link takes the place.
let swapTo = ''
/** A pipe in its place instead: nobody reads it, so a write that waits waits for good. */
let swapPipe = false
/** With a reader holding the pipe open, so that a write to it would go through. */
let reader: number | null = null
let withReader = false
vi.mock('../src/read-bounded.ts', async (original) => {
  const real = await original<typeof Bounded>()
  return {
    ...real,
    readBounded: async (
      path: string,
      ...rest: Parameters<typeof Bounded.readBounded> extends [string, ...infer R] ? R : never
    ) => {
      const text = await real.readBounded(path, ...rest)
      if (swapTo && path.endsWith('package.json')) {
        await rm(path)
        await symlink(swapTo, path)
      }
      if (swapPipe && path.endsWith('package.json')) {
        await rm(path)
        execFileSync('mkfifo', [path])
        if (withReader) reader = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
      }
      return text
    },
  }
})

let root: string
let outside: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cms-race-'))
  outside = await mkdtemp(join(tmpdir(), 'cms-race-outside-'))
})
afterEach(async () => {
  swapTo = ''
  swapPipe = false
  withReader = false
  if (reader !== null) closeSync(reader)
  reader = null
  await rm(root, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
})

it('never writes package.json through a link put in its place after it was read', async () => {
  const { writeManifest } = await import('../src/update.ts')
  const theirs = JSON.stringify({ name: 'theirs' })
  await writeFile(join(outside, 'package.json'), theirs)
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ dependencies: { '@otwdesign/next': '^1.26.0' } }),
  )
  swapTo = join(outside, 'package.json')
  await expect(
    writeManifest(root, [{ name: '@otwdesign/next', from: '1.26.0', to: '1.26.1' }]),
  ).rejects.toThrow('package.json is a link, and is not written')
  expect(await readFile(join(outside, 'package.json'), 'utf8')).toBe(theirs)
})

it('never waits on a pipe put in package.json’s place after it was read', async () => {
  // Opened to write without O_NONBLOCK, the command waited for a reader that never came
  // (round ten's o4, finding 9). Opened as the read opens, it refuses at once.
  const { writeManifest } = await import('../src/update.ts')
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ dependencies: { '@otwdesign/next': '^1.26.0' } }),
  )
  swapPipe = true
  await expect(
    writeManifest(root, [{ name: '@otwdesign/next', from: '1.26.0', to: '1.26.1' }]),
  ).rejects.toThrow('package.json is not a file, and is not written')
  expect((await lstat(join(root, 'package.json'))).isFIFO()).toBe(true)
})

it('never writes into a pipe put in package.json’s place, though something reads it', async () => {
  // With a reader there, the open that doesn't wait succeeds: only the check that it is a file
  // keeps the write out of the pipe (round eleven's removal U4).
  const { writeManifest } = await import('../src/update.ts')
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ dependencies: { '@otwdesign/next': '^1.26.0' } }),
  )
  swapPipe = true
  withReader = true
  await expect(
    writeManifest(root, [{ name: '@otwdesign/next', from: '1.26.0', to: '1.26.1' }]),
  ).rejects.toThrow('package.json is not a file, and is not written')
  const buffer = Buffer.alloc(64)
  const got = (() => {
    try {
      return readSync(reader!, buffer)
    } catch {
      return 0
    }
  })()
  expect(got).toBe(0)
})
