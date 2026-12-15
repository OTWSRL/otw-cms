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
 * own install, then in the install of a workspace the site is a member of, and nowhere else.
 *
 * `cms generate` keeps the file, like the route files it manages.
 */

/** The launcher, in the site's root. */
export const LAUNCHER_FILE = 'cms.mjs'

/** How a file that runs by itself starts the command, from the site's folder. */
export const CMS_WRITTEN = `node ${LAUNCHER_FILE}`

/** The launcher's lines, after the marker line `cms generate` puts first. */
export const LAUNCHER_LINES: readonly string[] = [
  '// Starts this site’s own command: `node cms.mjs <command>`. The site’s scripts, its Dockerfile',
  '// and its update workflow start it through this file, so nothing looks the command up by a',
  '// name: the names in node_modules/.bin belong to whichever package put them there last.',
  "import { existsSync, readFileSync } from 'node:fs'",
  "import { dirname, join } from 'node:path'",
  "import { fileURLToPath, pathToFileURL } from 'node:url'",
  '',
  'const site = dirname(fileURLToPath(import.meta.url))',
  "const COMMAND = join('node_modules', '@otwdesign', 'cli', 'bin', 'cms.js')",
  '',
  '/** Whether a folder installs for the folders under it: the root of a workspace. */',
  'function isWorkspaceRoot(folder) {',
  "  if (existsSync(join(folder, 'pnpm-workspace.yaml'))) return true",
  '  try {',
  "    return 'workspaces' in JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))",
  '  } catch {',
  '    return false',
  '  }',
  '}',
  '',
  '// The site’s own install, or that of a workspace the site is in. No other folder above is',
  '// looked in: what stands there is not this site’s.',
  'function installed() {',
  '  if (existsSync(join(site, COMMAND))) return join(site, COMMAND)',
  '  for (let folder = dirname(site); ; folder = dirname(folder)) {',
  '    if (isWorkspaceRoot(folder) && existsSync(join(folder, COMMAND))) return join(folder, COMMAND)',
  '    if (dirname(folder) === folder) return null',
  '  }',
  '}',
  '',
  'const command = installed()',
  'if (!command) {',
  '  console.error(',
  '    `cms: this site is not installed. Run your package manager’s install in ${site} first (npm install, pnpm install, yarn install or bun install).`,',
  '  )',
  '  process.exit(1)',
  '}',
  '// The site is this file’s folder, wherever the command was started from.',
  "if (!process.argv.slice(2).some((word) => word === '--root' || word.startsWith('--root='))) {",
  "  process.argv.splice(2, 0, '--root', site)",
  '}',
  'await import(pathToFileURL(command).href)',
]
