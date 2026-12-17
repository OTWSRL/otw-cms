import { constants } from 'node:fs'
import { open } from 'node:fs/promises'

/** The most a site's own JSON file may hold: far past any real one. */
export const SITE_FILE_MAX = 1024 * 1024

// Not every system has them (Windows has neither): there the open is a plain one.
const NONBLOCK = constants.O_NONBLOCK ?? 0
const NOFOLLOW = constants.O_NOFOLLOW ?? 0

/**
 * Reads a file of the site's as text, only where it is a regular file of at most `max` bytes.
 * A repository's writer chooses what the site's files are, and a link to a device, a pipe or a
 * file without end is refused, never read: a package.json linked to /dev/zero filled the
 * machine's memory (round eight's m4, finding 2). Opened without waiting, so a pipe can't
 * hold the command, and judged through its own handle, so what is read is what was judged.
 * With `follow: false`, a link is refused too. A file that isn't there fails with ENOENT, as
 * a plain read does.
 */
export async function readBounded(
  path: string,
  max = SITE_FILE_MAX,
  { follow = true }: { follow?: boolean } = {},
): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | NONBLOCK | (follow ? 0 : NOFOLLOW)).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ELOOP') throw new Error(`${path} is a link, and is not read.`)
      throw error
    },
  )
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) {
      throw new Error(`${path} is not a file (a device, a pipe or a folder), and is not read.`)
    }
    const tooMuch = (size: number) =>
      new Error(`${path} holds ${size} bytes, more than the ${max} read here, and is not read.`)
    if (stats.size > max) throw tooMuch(stats.size)
    // One byte past its size tells a file that grew while it was read: refused, never cut.
    const buffer = Buffer.alloc(stats.size + 1)
    let total = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total)
      if (bytesRead === 0) break
      total += bytesRead
      if (total === buffer.length)
        throw new Error(`${path} changed while it was read, and is not read.`)
    }
    return buffer.subarray(0, total).toString('utf8')
  } finally {
    await handle.close()
  }
}
