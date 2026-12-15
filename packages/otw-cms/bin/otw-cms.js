#!/usr/bin/env node
// What `npx otw-cms …` (or `bunx otw-cms …`) ends at in a folder whose own otw-cms isn't
// installed: this package, and nobody else's. An OTW CMS site has the command itself, as
// @otwdesign/cli in its node_modules, and a runner starts that one without ever coming here.
//
// It depends on nothing and downloads nothing. It looks for the folder's own install, and for
// the install of a workspace that lists the folder as a member, as a site's own launcher does:
// - A site made before 1.26.0 has the command under its other name only. Its file is there, so
//   this starts that file with what it was given, and the site's own command does the rest.
// - Anywhere else it says what the command is and where it runs, and stops.
// The folder decides what is started: run it in a folder you trust, as any command.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

const FILE = join('node_modules', '@otwdesign', 'cli', 'bin', 'cms.js')

/**
 * A pattern with its `{a,b}` written out: `{apps,sites}/*` is `apps/*` and `sites/*`.
 *
 * @param {string} pattern
 * @returns {string[]}
 */
function written(pattern) {
  const found = pattern.match(/\{([^{}]*)\}/)
  if (!found) return [pattern]
  const at = found.index ?? 0
  const before = pattern.slice(0, at)
  const after = pattern.slice(at + found[0].length)
  return (found[1] ?? '').split(',').flatMap((choice) => written(`${before}${choice}${after}`))
}

/**
 * The folders a workspace's root says are its members, as patterns: npm's, Yarn's and Bun's
 * list in package.json, and pnpm's in pnpm-workspace.yaml. `null` where the folder is no
 * workspace's root: it has neither.
 *
 * @param {string} folder
 * @returns {string[] | null}
 */
function membersOf(folder) {
  let root = false
  /** @type {unknown[]} */
  const listed = []
  try {
    const { workspaces } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
    root = workspaces !== undefined
    const patterns = Array.isArray(workspaces) ? workspaces : workspaces?.packages
    if (Array.isArray(patterns)) listed.push(...patterns)
  } catch {
    // No package.json there, or none that can be read: no list.
  }
  try {
    const lines = readFileSync(join(folder, 'pnpm-workspace.yaml'), 'utf8').split(/\r?\n/)
    root = true
    const at = lines.findIndex((line) => /^packages:/.test(line))
    const inline = at === -1 ? null : (lines[at] ?? '').match(/^packages:\s*\[(.*)\]/)
    if (inline) listed.push(...(inline[1] ?? '').split(','))
    for (let i = at + 1; at !== -1 && !inline && i < lines.length; i++) {
      const line = lines[i] ?? ''
      const item = line.match(/^\s+-\s*(.*)$/)
      if (item) listed.push((item[1] ?? '').replace(/\s+#.*$/, ''))
      else if (/^\S/.test(line)) break
    }
  } catch {
    // No pnpm-workspace.yaml there.
  }
  if (!root) return null
  return listed
    .filter((pattern) => typeof pattern === 'string')
    .map((pattern) =>
      String(pattern)
        .trim()
        .replace(/^(['"])(.*)\1$/, '$2'),
    )
    .flatMap(written)
}

/**
 * Whether a workspace's patterns list `member` (a path from its root, with forward slashes).
 * The last pattern to match decides, so that `!apps/old` after `apps/*` takes one out.
 *
 * @param {readonly string[]} patterns
 * @param {string} member
 */
function lists(patterns, member) {
  let listed = false
  for (const pattern of patterns) {
    const path = pattern.replace(/^!/, '').replace(/^\.\//, '').replace(/\/+$/, '')
    const parts = path
      .split('/')
      .map((part) =>
        part === '**' ? '.*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'),
      )
    if (new RegExp(`^${parts.join('/')}$`).test(member)) listed = !pattern.startsWith('!')
  }
  return listed
}

/**
 * The folder's own command, or that of the first workspace root above it, where that root
 * lists the folder as a member: there its package manager installs for it. A mark alone (a
 * `workspaces` key, a pnpm-workspace.yaml) says nothing of this folder, and no folder above
 * the first root is looked in.
 *
 * @param {string} site
 * @returns {string | null}
 */
function installed(site) {
  if (existsSync(join(site, FILE))) return join(site, FILE)
  for (let folder = dirname(site); ; folder = dirname(folder)) {
    const members = membersOf(folder)
    if (members) {
      const listed = lists(members, relative(folder, site).split(sep).join('/'))
      return listed && existsSync(join(folder, FILE)) ? join(folder, FILE) : null
    }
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
const STOPS = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])
// A stop meant for the command reaches the command: `otw-cms serve` under a process manager
// must not be left running when this is told to end.
for (const signal of STOPS) {
  process.on(signal, () => {
    child.kill(signal)
  })
}
child.on('error', (error) => {
  console.error(`otw-cms: could not start ${FILE}: ${error.message}`)
  process.exit(1)
})
child.on('exit', (code, signal) => {
  if (!signal) process.exit(code ?? 1)
  // Ended by a signal: end the same way, so whoever started this sees what happened. Without
  // the listeners above, which would take the signal and leave this to end as if all was well.
  for (const stop of STOPS) process.removeAllListeners(stop)
  process.kill(process.pid, signal)
  // Where that signal ends nothing: still not as a success.
  setTimeout(() => process.exit(1), 1000)
})
