#!/usr/bin/env node
// What `npx otw-cms …` (or `bunx otw-cms …`) ends at in a folder whose own otw-cms isn't
// installed: this package, and nobody else's. An OTW CMS site has the command itself, as
// @otwdesign/cli in its node_modules, and a runner starts that one without ever coming here.
//
// It depends on nothing and downloads nothing. It looks for the folder's own install, and for
// the install of a workspace the folder is a member of, as a site's own launcher does:
// - A site made before 1.26.0 has the command under its other name only. Its file is there, so
//   this starts that file with what it was given, and the site's own command does the rest.
// - Anywhere else it says what the command is and where it runs, and stops.
// The folder decides what is started: run it in a folder you trust, as any command.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const FILE = join('node_modules', '@otwdesign', 'cli', 'bin', 'cms.js')

/**
 * Whether a folder installs for the folders under it: the root of a workspace.
 *
 * @param {string} folder
 */
function isWorkspaceRoot(folder) {
  if (existsSync(join(folder, 'pnpm-workspace.yaml'))) return true
  try {
    return 'workspaces' in JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
  } catch {
    return false
  }
}

/**
 * The folder's own command, or that of a workspace it is in. No other folder above.
 *
 * @param {string} site
 */
function installed(site) {
  if (existsSync(join(site, FILE))) return join(site, FILE)
  for (let folder = dirname(site); ; folder = dirname(folder)) {
    if (isWorkspaceRoot(folder) && existsSync(join(folder, FILE))) return join(folder, FILE)
    if (dirname(folder) === folder) return null
  }
}

const own = installed(process.cwd())
if (!own) {
  console.error(`otw-cms: no OTW CMS site is installed in this folder.

The otw-cms command belongs to a site: it is @otwdesign/cli, in the site's node_modules.
Run it in the site's folder, after installing the site's dependencies (npm install,
pnpm install, yarn install or bun install).

To make a new site: npm create otw-cms@latest my-site

Nothing was run and nothing was changed.`)
  process.exit(1)
}

// An array of arguments and no shell: nothing typed is read as anything but an argument.
const child = spawn(process.execPath, [own, ...process.argv.slice(2)], { stdio: 'inherit' })
// A stop meant for the command reaches the command: `otw-cms serve` under a process manager
// must not be left running when this is told to end.
for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
  process.on(signal, () => {
    child.kill(signal)
  })
}
child.on('error', (error) => {
  console.error(`otw-cms: could not start ${FILE}: ${error.message}`)
  process.exit(1)
})
child.on('exit', (code, signal) => {
  // Ended by a signal: end the same way, so whoever started this sees what happened.
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 1)
})
