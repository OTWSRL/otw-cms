import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/*
 * The file a site starts its own command through: `node cms.mjs <command>`.
 *
 * Nothing may look the command up by a name: the package named `cms` on npm is someone
 * else's, a name in `node_modules/.bin` belongs to whichever package put it there last, and
 * `npx` goes up the folders above until it finds one. So a person and a script both start a
 * file of the site's, and that file names one path and looks nowhere else.
 *
 * The path is the command's place in the site's own `node_modules`. Where a workspace keeps
 * its packages in its root, it is the root's, and nobody knows that when the site is made:
 * `cms generate` writes the path of the command that is running it, so a site in such a
 * workspace runs the command by its path once and has the right line from then on. It never
 * reads a workspace's list of members and never chooses between folders: it only spells the
 * way to the program that is already running.
 *
 * Its source is `launcher/cms.mjs` in this package, a file like any other: linted, formatted
 * and run by the tests. `cms generate` keeps a copy in each site, like the route files it
 * manages.
 */

/** The launcher, in the site's root. */
export const LAUNCHER_FILE = 'cms.mjs'

/** How the command is started, from the site's folder: by a person and by a file alike. */
export const CMS_WRITTEN = `node ${LAUNCHER_FILE}`

/** The command's file in an install, from the folder that holds `node_modules`. */
export const COMMAND_PATH = 'node_modules/@otwdesign/cli/bin/cms.js'

/** The only paths a launcher names: the command's file here, or in a folder above. */
const NAMED = /^(?:\.\.\/){0,16}node_modules\/@otwdesign\/cli\/bin\/cms\.js$/
const LINE = /^const COMMAND = '([^']*)'$/

const SOURCE: readonly string[] = readFileSync(
  new URL('../launcher/cms.mjs', import.meta.url),
  'utf8',
)
  .trimEnd()
  .split('\n')

/**
 * The launcher's lines, after the marker line `cms generate` puts first, naming `command`:
 * the command's path from the site's folder, in the one form a launcher has.
 */
export function launcherLines(command: string = COMMAND_PATH): string[] {
  if (!NAMED.test(command)) throw new Error(`Not a path a launcher names: ${command}`)
  return SOURCE.map((line) => (LINE.test(line) ? `const COMMAND = '${command}'` : line))
}

/**
 * The path a launcher's lines name, or `null` where they name none in the one form a launcher
 * has. The other lines are not compared: an older version's launcher names its path the same
 * way, and the file is the site's own to run whatever it holds.
 */
export function namedBy(lines: readonly string[]): string | null {
  const named = lines.map((line) => LINE.exec(line)?.[1]).find((path) => path !== undefined)
  return named !== undefined && NAMED.test(named) ? named : null
}

/** Whether the site at `root` has the command in its own `node_modules`. */
export function hasOwnInstall(root: string): boolean {
  return existsSync(join(resolve(root), ...COMMAND_PATH.split('/')))
}

/** This program's own file, as the disk has it: links followed. */
function running(): string {
  return realpathSync(fileURLToPath(new URL('../bin/cms.js', import.meta.url)))
}

/**
 * How the site at `root` reaches the command that is running now: its path from the site's
 * folder, where that command is installed in the site's own `node_modules` or in those of a
 * folder above. `null` where it is installed in neither (a checkout, a cache, a machine-wide
 * install): then it is not the site's, and no launcher is pointed at it.
 *
 * Nothing is read and nothing is chosen: each folder's path is only compared with the
 * program that already runs.
 */
export function pathToRunning(root: string, command: string = running()): string | null {
  let folder = resolve(root)
  // As far up as a launcher's path may go, and no further.
  for (let above = ''; NAMED.test(above + COMMAND_PATH); above += '../') {
    const candidate = join(folder, ...COMMAND_PATH.split('/'))
    try {
      if (existsSync(candidate) && realpathSync(candidate) === command) return above + COMMAND_PATH
    } catch {
      // A path that can't be followed is not the one that runs.
    }
    const parent = dirname(folder)
    if (parent === folder) return null
    folder = parent
  }
  return null
}
