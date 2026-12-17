import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readBounded } from '../src/read-bounded.ts'

// A repository's writer chooses what the site's files are: a link to /dev/zero read without a
// bound filled the machine's memory (round eight's m4, finding 2). Each read here is of a
// real file, a real device and a real pipe.

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cms-bounded-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('readBounded', () => {
  it('reads a regular file of at most its bound, through a link too', async () => {
    await writeFile(join(dir, 'package.json'), '{"name":"site"}\n')
    expect(await readBounded(join(dir, 'package.json'))).toBe('{"name":"site"}\n')
    await symlink(join(dir, 'package.json'), join(dir, 'linked.json'))
    expect(await readBounded(join(dir, 'linked.json'))).toBe('{"name":"site"}\n')
    await writeFile(join(dir, 'exact'), 'x'.repeat(16))
    expect(await readBounded(join(dir, 'exact'), 16)).toBe('x'.repeat(16))
  })

  it('refuses a file past its bound, a device, a pipe and a folder, and reads none of them', async () => {
    await writeFile(join(dir, 'big'), 'x'.repeat(17))
    await expect(readBounded(join(dir, 'big'), 16)).rejects.toThrow(
      'holds 17 bytes, more than the 16 read here, and is not read',
    )
    await symlink('/dev/zero', join(dir, 'zero'))
    await expect(readBounded(join(dir, 'zero'))).rejects.toThrow(
      'is not a file (a device, a pipe or a folder), and is not read',
    )
    // A pipe nobody writes to: opened without waiting for a writer.
    execFileSync('mkfifo', [join(dir, 'fifo')])
    await expect(readBounded(join(dir, 'fifo'))).rejects.toThrow('is not a file')
    await expect(readBounded(dir)).rejects.toThrow('is not a file')
  })

  it('keeps the system’s code for a file that isn’t there, and refuses a link where told to', async () => {
    await expect(readBounded(join(dir, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' })
    await writeFile(join(dir, 'note'), 'owed')
    await symlink(join(dir, 'note'), join(dir, 'linked-note'))
    await expect(readBounded(join(dir, 'linked-note'), 1024, { follow: false })).rejects.toThrow(
      'is a link, and is not read',
    )
    expect(await readBounded(join(dir, 'note'), 1024, { follow: false })).toBe('owed')
  })
})
