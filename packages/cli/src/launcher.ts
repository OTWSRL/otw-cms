import { readFileSync } from 'node:fs'

/*
 * The file a site starts its own command through: `node cms.mjs <command>`.
 *
 * A file that runs by itself (a script in package.json, a Dockerfile, a workflow, a unit file)
 * must not look the command up by a name: the names `cms` and `otw-cms` in `node_modules/.bin`
 * belong to whichever package put them there last, and outside an installed site a name is
 * whatever npm, a cache or the machine's path has under it. A path into `node_modules` has no
 * such trouble, and one of its own: where the package is installed depends on the package
 * manager and on whether the site is a member of a workspace, which nobody knows when the
 * line is written. So the line names a file of the site's, and that file looks: in the site's
 * own install, then in the install of a workspace that lists the site as a member, and
 * nowhere else.
 *
 * Its source is `launcher/cms.mjs` in this package, a file like any other: linted, formatted
 * and run by the tests. `cms generate` keeps a copy in each site, like the route files it
 * manages.
 */

/** The launcher, in the site's root. */
export const LAUNCHER_FILE = 'cms.mjs'

/** How a file that runs by itself starts the command, from the site's folder. */
export const CMS_WRITTEN = `node ${LAUNCHER_FILE}`

/** The launcher's lines, after the marker line `cms generate` puts first. */
export const LAUNCHER_LINES: readonly string[] = readFileSync(
  new URL('../launcher/cms.mjs', import.meta.url),
  'utf8',
)
  .trimEnd()
  .split('\n')
