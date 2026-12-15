// Starts this site’s own command: `node cms.mjs <command>`. The site’s scripts, its Dockerfile
// and its update workflow start it through this file, so nothing looks the command up by a
// name: the names in node_modules/.bin belong to whichever package put them there last.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const site = dirname(fileURLToPath(import.meta.url))
const COMMAND = join('node_modules', '@otwdesign', 'cli', 'bin', 'cms.js')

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
  if (existsSync(join(site, COMMAND))) return join(site, COMMAND)
  for (let folder = dirname(site); ; folder = dirname(folder)) {
    const members = membersOf(folder)
    if (members) {
      const listed = lists(members, relative(folder, site).split(sep).join('/'))
      return listed && existsSync(join(folder, COMMAND)) ? join(folder, COMMAND) : null
    }
    if (dirname(folder) === folder) return null
  }
}

const command = installed(site)
if (!command) {
  console.error(
    `cms: this site is not installed. Run your package manager’s install in ${site} first (npm install, pnpm install, yarn install or bun install).`,
  )
  process.exit(1)
}
// The site is this file’s folder, wherever the command was started from.
if (!process.argv.slice(2).some((word) => word === '--root' || word.startsWith('--root='))) {
  process.argv.splice(2, 0, '--root', site)
}
await import(pathToFileURL(command).href)
