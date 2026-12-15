// Holds a release until the name a person types, `otw-cms`, is the project's own on npm.
//
// Every message, admin screen and handbook page of the CMS says `npx otw-cms …`. In a folder
// where a site's own command isn't installed, and in every site made before 1.26.0, npx
// answers that name from the registry: with the package `packages/otw-cms`, which only says
// that no site is installed there, or with whatever anybody else published under the name. That
// package's first publish is by hand (`npm publish --access public` in packages/otw-cms: a
// new package has no trusted publisher yet), so nothing but this check stands between a
// release and a name that isn't ours.
//
// It passes when the registry has `otw-cms`, held by nobody who doesn't also hold the CMS's own
// packages, at the version this repository has, and when what npm would install is what this
// repository packs: the registry's own record of the version (its commands, what it depends
// on, what it runs when installed) and every entry of its archive, read with the same tool
// that unpacks archives.
//
//   node scripts/check-command-name.mjs
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const NAME = 'otw-cms'
/** A package of the CMS that is on npm already: whoever holds it holds the project's packages. */
const OURS = '@otwdesign/cli'
const REGISTRY = 'https://registry.npmjs.org'
/** How long the registry is waited for: a check that never ends holds nothing. */
const PATIENCE_MS = 30_000
/** What nothing published under the name may do when it is fetched or removed. */
const LIFECYCLE = [
  'preinstall',
  'install',
  'postinstall',
  'prepare',
  'prepublish',
  'preuninstall',
  'uninstall',
  'postuninstall',
]
/** What a package brings with it, under each name npm reads. */
const BROUGHT = [
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'bundleDependencies',
  'bundledDependencies',
]

/**
 * Every entry of a package's archive, as `tar` itself names and unpacks it: a file's bytes,
 * or the kind of thing it is when it isn't a file. Read with the tool that unpacks archives,
 * and never with a reader written for this check: the two would not see the same archive.
 *
 * @param {Uint8Array} tarball
 * @returns {Map<string, Buffer | string>}
 */
export function entriesOf(tarball) {
  const folder = mkdtempSync(join(tmpdir(), 'command-name-'))
  try {
    const file = join(folder, 'package.tgz')
    writeFileSync(file, tarball)
    const tar = (/** @type {string[]} */ ...args) =>
      execFileSync('tar', args, { maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
    const names = tar('-tzf', file).toString('utf8').split('\n').filter(Boolean)
    const kinds = tar('-tzvf', file).toString('utf8').split('\n').filter(Boolean)
    /** @type {Map<string, Buffer | string>} */
    const entries = new Map()
    names.forEach((name, i) => {
      const kind = kinds[i]?.[0] ?? '?'
      if (kind === 'd') return
      // An entry named twice is unpacked twice, the second over the first: said, not chosen.
      if (entries.has(name)) entries.set(name, 'named twice')
      else entries.set(name, kind === '-' ? tar('-xzOf', file, name) : `not a file (${kind})`)
    })
    return entries
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

/**
 * @typedef {{
 *   maintainers?: unknown
 *   'dist-tags'?: { latest?: string }
 *   versions?: Record<string, Record<string, any>>
 * }} Packument
 */

/**
 * The names of who holds a package, or `null` where the registry's list can't be read as names.
 *
 * @param {Packument | null} packument
 * @returns {string[] | null}
 */
function holders(packument) {
  const list = packument?.maintainers
  if (!Array.isArray(list) || list.length === 0) return null
  const names = list.map((each) => each?.name)
  return names.every((name) => typeof name === 'string' && name !== '') ? names : null
}

/**
 * Why the release can't go out, as lines to print; none when it can.
 *
 * @param {{
 *   packument: (name: string) => Promise<Packument | null>
 *   tarball: (url: string) => Promise<Uint8Array>
 *   own: Uint8Array
 * }} given `packument` answers `null` for a name the registry doesn't have; `own` is the
 *   package as this repository packs it (`npm pack` in packages/otw-cms).
 * @returns {Promise<string[]>}
 */
export async function problems({ packument, tarball, own }) {
  const published = await packument(NAME)
  if (!published) {
    return [
      `${NAME} is not on npm. Whoever publishes that name first answers every \`npx ${NAME}\` typed outside an installed site.`,
      `Publish it from the project's npm account before this release: cd packages/${NAME} && npm publish --access public`,
    ]
  }
  const found = []
  const ours = holders(await packument(OURS))
  const theirs = holders(published)
  if (!ours) found.push(`Can't tell who holds ${OURS} on npm, so can't tell whose ${NAME} is.`)
  if (!theirs) found.push(`Can't tell who holds ${NAME} on npm: the registry names nobody.`)
  const strangers = (theirs ?? []).filter((name) => !ours?.includes(name))
  if (ours && strangers.length > 0) {
    found.push(
      `${NAME} on npm is held by ${theirs?.join(', ')}, and ${strangers.join(', ')} does not hold ${OURS}: the name is not the project's.`,
    )
  }

  const mine = entriesOf(own)
  const manifest = JSON.parse(String(mine.get('package/package.json') ?? '{}'))
  const latest = published['dist-tags']?.latest
  if (latest === undefined || latest !== manifest.version) {
    found.push(
      `${NAME} on npm is ${latest ?? 'without a latest version'}, and this repository has ${manifest.version}: publish packages/${NAME} first.`,
    )
    return found
  }
  // What npm reads when it installs: the registry's own record of the version.
  const record = published.versions?.[latest] ?? {}
  if (JSON.stringify(record.bin ?? null) !== JSON.stringify(manifest.bin ?? null)) {
    found.push(`${NAME}@${latest}: the registry names other commands than this repository's does.`)
  }
  for (const kind of BROUGHT) {
    const brought = record[kind]
    if (brought && Object.keys(brought).length > 0) {
      found.push(
        `${NAME}@${latest}: the registry says it has ${kind}. It must bring nothing with it.`,
      )
    }
  }
  const runs = [
    ...LIFECYCLE.filter((script) => script in (record.scripts ?? {})),
    ...(record.hasInstallScript ? ['hasInstallScript'] : []),
    ...(record.gypfile ? ['gypfile'] : []),
  ]
  if (runs.length > 0) {
    found.push(
      `${NAME}@${latest}: the registry says something runs when it is installed (${runs.join(', ')}).`,
    )
  }
  const url = record.dist?.tarball
  if (typeof url !== 'string')
    return [...found, `${NAME}@${latest} on npm names no file to download.`]
  // And what it unpacks: every entry, as this repository packs it, and nothing else.
  const theirArchive = entriesOf(await tarball(url))
  const differing = [...new Set([...mine.keys(), ...theirArchive.keys()])].filter((name) => {
    const [a, b] = [mine.get(name), theirArchive.get(name)]
    return !(Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.equals(b))
  })
  if (differing.length > 0) {
    found.push(
      `${NAME}@${latest} on npm is not what this repository packs. Entries that differ, or are in one and not the other: ${differing.slice(0, 8).join(', ')}${differing.length > 8 ? ` and ${differing.length - 8} more` : ''}.`,
    )
  }
  return found
}

/**
 * The check as the release runs it: what it found, said, and the code to end with.
 *
 * @param {{
 *   get: (url: string) => Promise<Response | null>
 *   pack: () => Uint8Array
 *   say: (line: string) => void
 * }} io `get` answers `null` for a 404 and throws for anything else that isn't an answer.
 * @returns {Promise<number>} 0 when the release may go out, 1 when it is held.
 */
export async function check({ get, pack, say }) {
  let found
  try {
    found = await problems({
      packument: async (name) => {
        const response = await get(`${REGISTRY}/${name.replace('/', '%2f')}`)
        return response ? /** @type {Promise<Packument>} */ (response.json()) : null
      },
      tarball: async (url) => {
        const response = await get(url)
        if (!response) throw new Error(`${url} is not there`)
        return new Uint8Array(await response.arrayBuffer())
      },
      own: pack(),
    })
  } catch (error) {
    // Not knowing is not passing.
    found = [`Couldn't check: ${error instanceof Error ? error.message : String(error)}`]
  }
  if (found.length === 0) {
    say(`${NAME} on npm is what this repository packs, held by the project.`)
    return 0
  }
  say(`The release is held: the command's name is not safely ours on npm.\n`)
  for (const line of found) say(`- ${line}`)
  return 1
}

// Run as a script, not imported by its test.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = fileURLToPath(new URL(`../packages/${NAME}/`, import.meta.url))
  process.exit(
    await check({
      get: async (url) => {
        const response = await fetch(url, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(PATIENCE_MS),
        })
        if (response.status === 404) return null
        if (!response.ok) throw new Error(`${url} answered ${response.status}`)
        return response
      },
      pack: () => {
        const into = mkdtempSync(join(tmpdir(), 'command-name-pack-'))
        try {
          execFileSync('npm', ['pack', '--pack-destination', into], { cwd: folder, stdio: 'pipe' })
          const [file] = readdirSync(into).filter((name) => name.endsWith('.tgz'))
          if (!file) throw new Error(`npm pack made no archive of packages/${NAME}`)
          return readFileSync(join(into, file))
        } finally {
          rmSync(into, { recursive: true, force: true })
        }
      },
      say: (line) => console.error(line),
    }),
  )
}
