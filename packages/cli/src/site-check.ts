import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

/*
 * How a site starts its own `cms` command, and what a site made before 1.26.0 still has that
 * starts it another way.
 *
 * The package named `cms` on npm is someone else's. Whatever looks the command up by that name
 * finds that package where the site's own isn't: `npx cms` and `bunx cms` download it or run
 * it from their cache, and a script that says `cms …` runs whichever package last put that name
 * into `node_modules/.bin`. So:
 * - a written file (a script, a Dockerfile, a workflow, a unit file) starts the command's file;
 * - a person types `npx otw-cms …`, a name whose npm package is the project's own, so a folder
 *   without the site's install ends at a package that only says so.
 *
 * A note in a changelog doesn't reach a site that updates. This does: `cms generate`, which
 * every update, `dev` and `build` runs, says what is still written the old way, and
 * `cms update` puts right what it safely can.
 */

/** The package the command comes in. */
export const COMMAND_PACKAGE = '@otwdesign/cli'
/** The command's file inside that package. */
const COMMAND_FILE = 'bin/cms.js'
/** Where an install puts that file in a site that stands alone. */
export const CMS_FILE = `node_modules/${COMMAND_PACKAGE}/${COMMAND_FILE}`
/** How a person types the command: by the name whose package on npm is the project's. */
export const CMS_TYPED = 'npx otw-cms'

/**
 * How a written file in this site starts the command: `node` and the file, by its path from
 * the site's folder. That is `node_modules/…` in the site itself, or in a folder above where a
 * workspace's package manager hoisted it; where the site isn't installed yet, the first.
 *
 * Found as Node finds a package, folder by folder upwards, and written as the folder's own
 * path, never the place a link leads to: pnpm's store has the version in its path, and a
 * script that named it would stop working at the next update.
 */
export function cmsByFile(root: string): string {
  const here = `node ${CMS_FILE}`
  let folder = resolve(root)
  for (let up = ''; ; up += '../') {
    if (existsSync(join(folder, CMS_FILE))) {
      // A path with a space in it would be two words to a shell.
      return /^[\w@./-]*$/.test(up) ? `node ${up}${CMS_FILE}` : here
    }
    const above = dirname(folder)
    if (above === folder) return here
    folder = above
  }
}

/** The scripts `create-otw-cms` wrote before 1.26.0, by what follows the command each time. */
const SCAFFOLDED: Record<string, readonly string[]> = {
  dev: ['generate && next dev'],
  build: ['generate && next build'],
  'build:deploy': ['generate && ', 'migrate --no-backup && next build'],
  typecheck: ['generate && next typegen && tsc --noEmit'],
}
const scaffolded = (name: string, command: string) =>
  SCAFFOLDED[name]?.map((rest) => `${command} ${rest}`).join('')

/** A command line that starts `cms` by its bare name: first, or after `&&`, `||`, `;` or `|`. */
const BY_NAME = /(?:^|&&|\|\||[;|(])\s*cms\s+[a-z-]/

/** A runner that looks `cms` up by name, as a line of a file a site keeps. */
const RUNNER_BY_NAME =
  /\b(?:npx|bunx|pnpm|yarn|pnpx|npm\s+exec|pnpm\s+exec|pnpm\s+dlx|yarn\s+exec|yarn\s+dlx|bun\s+x)\b(?:\s+--?[\w-]+)*(?:\s+--)?\s+cms\b(?!-)/
/** The same in a Dockerfile's exec form: `["npx", "cms", "migrate"]`. */
const RUNNER_EXEC_FORM = /"(?:npx|bunx|pnpm|yarn|pnpx)"\s*,\s*(?:"--?[\w-]+"\s*,\s*)*"cms"/

export interface ManifestLike {
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

/** What `repairManifest()` changed. */
export interface Repairs {
  /** The command's package went from `devDependencies` to `dependencies`. */
  commandMoved: boolean
  /** The scripts that were the scaffolder's own text, and now start the command's file. */
  scripts: string[]
}

/**
 * Puts right, in a site's package.json, what the program can be sure of:
 * - the command's package under `dependencies`: under `devDependencies`, a server installed
 *   without those (`NODE_ENV=production`, `npm ci --omit=dev`) has no command of its own;
 * - the four scripts the scaffolder wrote, where they are still its text to the letter.
 * Anything an owner wrote differently is theirs, and is listed by `checkSite()` instead.
 */
export function repairManifest(manifest: ManifestLike, byFile: string): Repairs {
  const repairs: Repairs = { commandMoved: false, scripts: [] }
  const spec = manifest.devDependencies?.[COMMAND_PACKAGE]
  if (spec !== undefined) {
    delete manifest.devDependencies![COMMAND_PACKAGE]
    if (Object.keys(manifest.devDependencies!).length === 0) delete manifest.devDependencies
    // Listed in both by hand: the one the site runs on stands.
    manifest.dependencies = { ...manifest.dependencies }
    manifest.dependencies[COMMAND_PACKAGE] ??= spec
    repairs.commandMoved = true
  }
  for (const [name, value] of Object.entries(manifest.scripts ?? {})) {
    if (value !== scaffolded(name, 'cms')) continue
    manifest.scripts![name] = scaffolded(name, byFile)!
    repairs.scripts.push(name)
  }
  return repairs
}

/** One place a site still starts the command by its name. */
export interface NamedStart {
  /** The file, from the site's folder, with its line where it has lines. */
  where: string
  /** What is written there. */
  text: string
  /** Whether `cms update` puts it right by itself. */
  repaired: boolean
}

/** Files a site keeps that the scaffolder wrote commands into, besides package.json. */
const WRITTEN_FILES = ['Dockerfile', 'README.md']
const WORKFLOWS = '.github/workflows'
/** No file a person wrote commands into is longer; a longer one is not read. */
const MAX_BYTES = 512 * 1024

async function textOf(file: string): Promise<string | null> {
  try {
    if ((await stat(file)).size > MAX_BYTES) return null
    return await readFile(file, 'utf8')
  } catch {
    return null
  }
}

/**
 * Every place a site still starts `cms` by its name: its package.json (where the package is
 * listed, and its scripts), and the lines of its Dockerfile, README and workflows. What a
 * site keeps outside its folder (a systemd unit, a deploy script on a server) can't be seen
 * from here: the message says so.
 */
export async function checkSite(root: string): Promise<NamedStart[]> {
  const found: NamedStart[] = []
  const raw = await textOf(join(root, 'package.json'))
  if (raw !== null) {
    let manifest: ManifestLike = {}
    try {
      manifest = JSON.parse(raw.replace(/^\uFEFF/, '')) as ManifestLike
    } catch {
      // A package.json that can't be read is the package manager's to complain about.
    }
    if (manifest.devDependencies?.[COMMAND_PACKAGE] !== undefined) {
      found.push({
        where: 'package.json',
        text: `${COMMAND_PACKAGE} is under devDependencies: a server installed without those has no cms of its own`,
        repaired: true,
      })
    }
    for (const [name, value] of Object.entries(manifest.scripts ?? {})) {
      if (typeof value !== 'string' || !(BY_NAME.test(value) || RUNNER_BY_NAME.test(value)))
        continue
      found.push({
        where: `package.json, scripts.${name}`,
        text: value,
        repaired: value === scaffolded(name, 'cms'),
      })
    }
  }
  const files = [...WRITTEN_FILES]
  try {
    for (const name of (await readdir(join(root, WORKFLOWS))).sort()) {
      if (/\.ya?ml$/.test(name)) files.push(`${WORKFLOWS}/${name}`)
    }
  } catch {
    // No workflows.
  }
  for (const file of files) {
    const text = await textOf(join(root, file))
    if (text === null) continue
    text.split(/\r?\n/).forEach((line, index) => {
      if (!RUNNER_BY_NAME.test(line) && !RUNNER_EXEC_FORM.test(line)) return
      // A sentence that warns of the spelling is not a command to change.
      if (/\b(never|don[’']t|do not)\b/i.test(line)) return
      found.push({
        where: `${file}:${index + 1}`,
        text: line.trim().slice(0, 160),
        repaired: false,
      })
    })
  }
  return found
}

/** What a site is told about `checkSite()`'s findings, as lines to print; none when clean. */
export function namedStartsReport(found: readonly NamedStart[], byFile: string): string[] {
  if (found.length === 0) return []
  const mine = found.filter((start) => start.repaired)
  const yours = found.filter((start) => !start.repaired)
  const lines = [
    `cms: this site still starts the cms command by its name in ${found.length} ${found.length === 1 ? 'place' : 'places'}. The package named cms on npm is someone else’s: where the site’s own command isn’t installed, a line that says npx cms or bunx cms runs that package, with the site’s database address and secret.`,
    ...found.map((start) => `  ${start.where}: ${start.text}`),
  ]
  if (mine.length > 0) {
    lines.push(
      `cms: run \`${CMS_TYPED} update\` once more: it moves the package and rewrites the scripts that are still the ones this site was made with (${mine.length} of the above).`,
    )
  }
  if (yours.length > 0) {
    lines.push(
      `cms: ${mine.length > 0 ? 'the other' : 'these'} ${yours.length} ${yours.length === 1 ? 'is' : 'are'} yours to change: start the command’s file there, \`${byFile} …\`. The same goes for what this folder doesn’t hold: a systemd unit’s ExecStart, a deploy script on a server.`,
    )
  }
  return lines
}
