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
// packages, at the version this repository has, with the same file and the same manifest.
//
//   node scripts/check-command-name.mjs
import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'

const NAME = 'otw-cms'
/** A package of the CMS that is on npm already: whoever holds it holds the project's packages. */
const OURS = '@otwdesign/cli'
const REGISTRY = 'https://registry.npmjs.org'
/** What nothing published under the name may do when it is fetched. */
const LIFECYCLE = ['preinstall', 'install', 'postinstall', 'prepare', 'prepublish']

/**
 * The regular files of a tar archive, by name.
 *
 * @param {Uint8Array} tar
 * @returns {Map<string, Buffer>}
 */
export function filesOf(tar) {
  const bytes = Buffer.from(tar)
  /** @type {Map<string, Buffer>} */
  const files = new Map()
  const text = (/** @type {number} */ from, /** @type {number} */ length) =>
    bytes
      .subarray(from, from + length)
      .toString('utf8')
      .replace(/\0.*$/s, '')
  for (let at = 0; at + 512 <= bytes.length;) {
    const name = text(at, 100)
    if (name === '') break
    const size = Number.parseInt(text(at + 124, 12).trim() || '0', 8)
    const kind = text(at + 156, 1)
    const prefix = text(at + 345, 155)
    if (kind === '0' || kind === '') {
      files.set(prefix ? `${prefix}/${name}` : name, bytes.subarray(at + 512, at + 512 + size))
    }
    at += 512 + Math.ceil(size / 512) * 512
  }
  return files
}

/** @typedef {{ name: string }} Maintainer */
/**
 * @typedef {{
 *   maintainers?: Maintainer[]
 *   'dist-tags'?: { latest?: string }
 *   versions?: Record<string, { dist?: { tarball?: string } }>
 * }} Packument
 */

/**
 * Why the release can't go out, as lines to print; none when it can.
 *
 * @param {{
 *   packument: (name: string) => Promise<Packument | null>
 *   tarball: (url: string) => Promise<Uint8Array>
 *   own: { manifest: Record<string, any>, file: Buffer }
 * }} given `packument` answers `null` for a name the registry doesn't have; `own` is the
 *   repository's copy of the package: its package.json and the one file it ships.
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
  const ours = new Set(((await packument(OURS))?.maintainers ?? []).map(({ name }) => name))
  const theirs = (published.maintainers ?? []).map(({ name }) => name)
  const strangers = theirs.filter((name) => !ours.has(name))
  if (ours.size === 0)
    found.push(`Can't tell who holds ${OURS} on npm, so can't tell whose ${NAME} is.`)
  if (theirs.length === 0 || strangers.length > 0) {
    found.push(
      `${NAME} on npm is held by ${theirs.join(', ') || 'nobody the registry names'}, and ${strangers.join(', ') || 'that'} does not hold ${OURS}: the name is not the project's.`,
    )
  }
  const latest = published['dist-tags']?.latest
  if (latest === undefined || latest !== own.manifest.version) {
    found.push(
      `${NAME} on npm is ${latest ?? 'without a latest version'}, and this repository has ${own.manifest.version}: publish packages/${NAME} first.`,
    )
    return found
  }
  const url = published.versions?.[latest]?.dist?.tarball
  if (!url) return [...found, `${NAME}@${latest} on npm names no file to download.`]
  const files = filesOf(gunzipSync(await tarball(url)))
  const theirManifest = JSON.parse(files.get('package/package.json')?.toString('utf8') ?? '{}')
  const theirFile = files.get(`package/${String(own.manifest.bin[NAME]).replace(/^\.\//, '')}`)
  if (!theirFile || !theirFile.equals(own.file)) {
    found.push(`${NAME}@${latest} on npm doesn't hold this repository's ${own.manifest.bin[NAME]}.`)
  }
  if (JSON.stringify(theirManifest.bin) !== JSON.stringify(own.manifest.bin)) {
    found.push(`${NAME}@${latest} on npm declares other commands than this repository's does.`)
  }
  for (const kind of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    if (Object.keys(theirManifest[kind] ?? {}).length > 0) {
      found.push(`${NAME}@${latest} on npm has ${kind}: it must bring nothing with it.`)
    }
  }
  const scripts = LIFECYCLE.filter((script) => script in (theirManifest.scripts ?? {}))
  if (scripts.length > 0) {
    found.push(`${NAME}@${latest} on npm runs a script when it is fetched: ${scripts.join(', ')}.`)
  }
  return found
}

/** @param {string} url */
async function get(url) {
  const response = await fetch(url, { headers: { accept: 'application/json' } })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return response
}

// Run as a script, not imported by its test.
if (process.argv[1]?.endsWith('check-command-name.mjs')) {
  const folder = new URL(`../packages/${NAME}/`, import.meta.url)
  const manifest = JSON.parse(await readFile(new URL('package.json', folder), 'utf8'))
  const found = await problems({
    packument: async (name) => {
      const response = await get(`${REGISTRY}/${name.replace('/', '%2f')}`)
      return response ? /** @type {Promise<Packument>} */ (response.json()) : null
    },
    tarball: async (url) => {
      const response = await get(url)
      if (!response) throw new Error(`${url} is not there`)
      return new Uint8Array(await response.arrayBuffer())
    },
    own: { manifest, file: await readFile(new URL(manifest.bin[NAME], folder)) },
  })
  if (found.length > 0) {
    console.error(`The release is held: the command's name is not safely ours on npm.\n`)
    for (const line of found) console.error(`- ${line}`)
    process.exit(1)
  }
  console.log(`${NAME}@${manifest.version} on npm is this repository's, held by the project.`)
}
