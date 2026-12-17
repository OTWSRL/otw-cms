import { lstat, open, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { readBounded, SITE_FILE_MAX } from './read-bounded.ts'
import semver from 'semver'
import { isManaged } from './generate.ts'
import {
  CMS_WRITTEN,
  COMMAND_PATH,
  hasOwnInstall,
  LAUNCHER_FILE,
  namedBy,
  pathToRunning,
} from './launcher.ts'

/*
 * What a site made before 1.26.0 has that starts its `cms` command by a name, and the part
 * of it this program puts right.
 *
 * The package named `cms` on npm is someone else's. Whatever looks the command up by that
 * name finds that package where the site's own isn't: `npx cms` and `bunx cms` download it or
 * run it from their cache. So the command is started through the site's launcher,
 * `node cms.mjs …` (`launcher.ts` says why), by a person and by a file alike.
 *
 * The program changes only what it can read exactly: the scripts of package.json that are
 * still the scaffolder's own text, and the package's place there. Every other file is the
 * owner's, written in whatever a shell, a Dockerfile or a host allows, and no reader of
 * spellings gets that right: three were tried, and each listed lines that start nothing and
 * missed lines that do. So for those files it shows, when asked (`cms update`), the lines that
 * hold the word, as lines for the owner to judge, and decides nothing by them.
 */

/** The package the command comes in. */
export const COMMAND_PACKAGE = '@otwdesign/cli'

/** The scripts `create-otw-cms` wrote before 1.26.0, by what follows the command each time. */
const SCAFFOLDED = new Map<string, readonly string[]>([
  ['dev', ['generate && next dev']],
  ['build', ['generate && next build']],
  ['build:deploy', ['generate && ', 'migrate --no-backup && next build']],
  ['typecheck', ['generate && next typegen && tsc --noEmit']],
])
const scaffolded = (name: string, command: string) =>
  SCAFFOLDED.get(name)
    ?.map((rest) => `${command} ${rest}`)
    .join('')

// ---------------------------------------------------------------------------------------
// package.json: what is read exactly, and repaired.

export interface ManifestLike {
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

/** What `repairManifest()` changed. */
export interface Repairs {
  /** The command's package went from `devDependencies` to `dependencies`. */
  commandMoved: boolean
  /** The scripts that were the scaffolder's own text, and now start the site's launcher. */
  scripts: string[]
  /**
   * The site has a `cms.mjs` of its own, which isn't the launcher: its scripts were left as
   * they are, since `node cms.mjs` there would start the owner's file.
   */
  ownLauncher?: true
}

/** The newer of two version ranges, by the lowest version each takes; the first where unsure. */
function newer(first: string, second: string): string {
  try {
    const [a, b] = [semver.minVersion(first), semver.minVersion(second)]
    return a && b && semver.gt(b, a) ? second : first
  } catch {
    return first
  }
}

/**
 * The scripts of a package.json that are still the scaffolder's text from before 1.26.0, to
 * the letter: the ones that start the command by its name and that `cms update` rewrites.
 */
export function scriptsByName(manifest: ManifestLike): string[] {
  const scripts: unknown = manifest.scripts
  if (typeof scripts !== 'object' || scripts === null) return []
  return Object.entries(scripts)
    .filter(([name, value]) => value === scaffolded(name, 'cms'))
    .map(([name]) => name)
}

/**
 * Puts right, in a site's package.json, what the program can be sure of: the scripts the
 * scaffolder wrote, where they are still its text to the letter and `launcher` says `cms.mjs`
 * is (or will be) the program's own file. With them, once, the command's package goes to
 * `dependencies`: such a site was made with it under `devDependencies`, where a server
 * installed without those has no command, and a line of another file that still says
 * `npx cms …` runs someone else's package there.
 *
 * Decided by package.json alone. A script an owner wrote differently is theirs, and so is
 * keeping the package a development dependency: moved back by hand, it stays.
 */
export function repairManifest(manifest: ManifestLike, launcher = true): Repairs {
  const repairs: Repairs = { commandMoved: false, scripts: [] }
  const mine = scriptsByName(manifest)
  if (mine.length === 0) return repairs
  if (!launcher) return { ...repairs, ownLauncher: true }
  for (const name of mine) manifest.scripts![name] = scaffolded(name, CMS_WRITTEN)!
  repairs.scripts = mine
  const spec = manifest.devDependencies?.[COMMAND_PACKAGE]
  if (spec !== undefined) {
    delete manifest.devDependencies![COMMAND_PACKAGE]
    if (Object.keys(manifest.devDependencies!).length === 0) delete manifest.devDependencies
    manifest.dependencies = { ...manifest.dependencies }
    // Listed in both by hand: the newer of the two stands.
    const listed = manifest.dependencies[COMMAND_PACKAGE]
    manifest.dependencies[COMMAND_PACKAGE] = listed === undefined ? spec : newer(listed, spec)
    repairs.commandMoved = true
  }
  return repairs
}

/**
 * What a site is told at every `cms generate` while scripts of its package.json are still the
 * scaffolder's from before 1.26.0: the one thing looked for there, by the letter. `text` is
 * the file's; one that can't be read is the package manager's to complain about.
 */
export function scriptsReport(text: string, launcher = true): string[] {
  let names: string[]
  try {
    names = scriptsByName(JSON.parse(text.replace(/^\uFEFF/, '')) as ManifestLike)
  } catch {
    return []
  }
  if (names.length === 0) return []
  const scripts = `${names.length === 1 ? 'the script' : 'the scripts'} ${names.join(', ')} of package.json still ${names.length === 1 ? 'starts' : 'start'} the command by the name cms, which on npm is another package’s`
  return [
    launcher
      ? `cms: ${scripts}. Run \`${CMS_WRITTEN} update\`: it rewrites ${names.length === 1 ? 'it' : 'them'} to start this site’s own file.`
      : `cms: ${scripts}. Point ${names.length === 1 ? 'it' : 'them'} at the command yourself: node ${COMMAND_PATH} generate.`,
  ]
}

// ---------------------------------------------------------------------------------------
// The launcher, and where the site's packages are installed.

/**
 * Whose the site's `cms.mjs` is: `'none'` where there is no such file, `'ours'` where it is a
 * file that begins with the marker line `cms generate` writes, `'theirs'` where it is the
 * owner's own file, a link, a folder or anything else. Only the first two are the launcher:
 * an owner's file of that name, started as `node cms.mjs generate`, does whatever it does
 * with the word.
 */
export async function launcherState(root: string): Promise<'none' | 'ours' | 'theirs'> {
  const file = join(root, LAUNCHER_FILE)
  const entry = await lstat(file).catch(() => null)
  if (!entry) return 'none'
  if (!entry.isFile()) return 'theirs'
  const text = await readBounded(file).catch(() => '')
  return isManaged(text) ? 'ours' : 'theirs'
}

/** What a site whose `cms.mjs` is not the launcher is told, as lines to print. */
export function ownLauncherReport(state: 'none' | 'ours' | 'theirs'): string[] {
  return state === 'theirs'
    ? [
        `cms: this folder has a ${LAUNCHER_FILE} that is not the launcher this program keeps (it is your own file, a link or a folder), so \`${CMS_WRITTEN} …\` here does not start the cms command. Rename it and run generate again, or start the command by its path everywhere: node ${COMMAND_PATH} <command>.`,
      ]
    : []
}

/**
 * The command's path the site's launcher names, from the site's folder; `null` where the
 * site has no launcher that is this program's to the letter.
 */
export async function launcherNames(root: string): Promise<string | null> {
  if ((await launcherState(root)) !== 'ours') return null
  const lines = (
    await readBounded(join(root, LAUNCHER_FILE), SITE_FILE_MAX, { follow: false })
  ).split('\n')
  return namedBy(lines.slice(1, -1))
}

/** The site's command, from its folder: as its launcher names it, or as it runs now. */
async function commandPath(root: string): Promise<string> {
  // As the launcher goes: the site's own install whenever it is there, the written line else.
  if (hasOwnInstall(root)) return COMMAND_PATH
  return (await launcherNames(root)) ?? pathToRunning(root) ?? COMMAND_PATH
}

/** The site's own command file, where it is installed or would be. */
export async function commandFile(root: string): Promise<string> {
  return join(resolve(root), ...(await commandPath(root)).split('/'))
}

/**
 * The folders whose `node_modules` hold the site's packages: its own, and the one its command
 * is installed in where that is a folder above (a workspace that keeps packages in its
 * root). Which folder that is, the launcher says or the running command does: no workspace's
 * list is read, and no other folder above is looked in.
 */
export async function installFolders(root: string): Promise<string[]> {
  const site = resolve(root)
  // The site's own first: a member's own copy of a package is the one it runs. The folder
  // above holds what its workspace hoisted, the command included where the site has none.
  const named = (await launcherNames(site)) ?? pathToRunning(site) ?? COMMAND_PATH
  const above = named.slice(0, -COMMAND_PATH.length)
  return above ? [site, resolve(site, above)] : [site]
}

// ---------------------------------------------------------------------------------------
// Other files: the lines that hold the word, shown when asked.

/**
 * `cms` in lower case as a word of its own: not part of a longer name (`cms.mjs`,
 * `cms.config.json`, `cms-update`, `cms_session`, `otw-cms`, `.cms`) or of a path that goes on
 * (`cms/site`). One step either side of the word, so no line takes longer than it is long.
 */
const MENTION = /(?<![A-Za-z0-9_.@-])cms(?![A-Za-z0-9_./-])/
/**
 * The same test as a search an owner can run over everything, this program's limits aside.
 * It prints file and line only, as the list does: a line may hold a database's password, and
 * its output may end in a CI's log (round eight's m4, finding 7).
 */
export const SEARCH =
  "grep -rnE '(^|[^A-Za-z0-9_.@-])cms($|[^A-Za-z0-9_./-])' . --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=.next | cut -d: -f1,2 | uniq"

/** Whether a line holds the command's name as a word of its own. */
export const mentions = (line: string): boolean => MENTION.test(line)

/** No line a person wrote a command on is longer; what is past this isn't looked at. */
const MAX_LINE = 4000
/** A longer file is not read, and is named. */
const MAX_BYTES = 512 * 1024
/** Of one folder, in name order; what is past it is counted and the folder named. */
const MAX_IN_FOLDER = 200
const MAX_FILES = 3000
const MAX_TOTAL = 16 * 1024 * 1024
const MAX_FOLDERS = 2000
/** How many folders down from the site's own it looks. */
const MAX_DEPTH = 6
/** How many lines a report shows; the rest are counted. */
const MAX_SHOWN = 40

/** Folders that hold a site's code and content, and what is built or installed: not read. */
const NOT_READ = [
  'node_modules',
  '.git',
  '.next',
  '.data',
  '.cms',
  '.vercel',
  '.turbo',
  '.cache',
  '.yarn',
  '.pnpm-store',
  'dist',
  'build',
  'out',
  'coverage',
  'public',
  'src',
  'app',
  'pages',
  'components',
  'content',
  'test',
  'tests',
  'e2e',
  '__tests__',
  'fixtures',
]
const NOT_READ_FOLDERS = new Set(NOT_READ)
/** Files that are a tool's own, or the site's secrets: not read, whatever they hold. */
const NOT_READ_FILES =
  /^(package(-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|cms\.mjs|cms\.config\.json|\.env.*|.+\.env(\.[\w-]+)?|.+\.generated\..+|.+\.(tsbuildinfo|map|lock|log))$/

/**
 * A line of a site's file that holds the command's name: where it is, never what it says. A
 * line that holds the word often holds a database's address and password too (a database or
 * user called cms), and what is printed may end in a CI's log.
 */
export interface Mention {
  /** The file, from the site's folder, with its line where it has lines. */
  where: string
}

/** What `findMentions()` found, and what it did not read. */
export interface Mentions {
  found: Mention[]
  /** How many files it read. */
  read: number
  /** What it left unread and why, by file or folder: said with every list. */
  left: string[]
}

/**
 * A file's text. `null` where it is no text (a picture, a program), `'large'` where it is
 * longer than is read, `'unread'` where it can't be opened. Text kept as UTF-16, as Windows
 * tools write it, is read as that.
 */
async function textOf(file: string): Promise<string | null | 'large' | 'unread'> {
  let handle
  try {
    handle = await open(file, 'r')
    const { size } = await handle.stat()
    if (size > MAX_BYTES) return 'large'
    // Its start first: a picture is not read whole to learn that it is one.
    const start = Buffer.alloc(1024)
    const { bytesRead } = await handle.read(start, 0, start.length, 0)
    const wide = start[0] === 0xff && start[1] === 0xfe
    if (!wide && start.subarray(0, bytesRead).includes(0)) return null
    // The size judged above, and no more: a file that grows meanwhile is read as judged.
    const bytes = Buffer.alloc(size)
    let total = 0
    while (total < size) {
      const { bytesRead: more } = await handle.read(bytes, total, size - total, total)
      if (more === 0) break
      total += more
    }
    const read = bytes.subarray(0, total)
    return wide ? read.subarray(2).toString('utf16le') : read.toString('utf8')
  } catch {
    return 'unread'
  } finally {
    await handle?.close()
  }
}

/** The lines of `text` that hold the word, numbered from one. */
function mentionsIn(text: string, where: string): Mention[] {
  const found: Mention[] = []
  text.split(/\r?\n/).forEach((line, i) => {
    if (mentions(line.slice(0, MAX_LINE))) found.push({ where: `${where}:${i + 1}` })
  })
  return found
}

/**
 * The lines of a site's files that hold the command's name: the scripts of its package.json,
 * and every file of text in its folder and six folders down, whatever it is called. Not its
 * code and content, what is installed or built, its lockfiles or its `.env`. Only files
 * themselves: a link is not followed, wherever it leads. Of each folder the first 200 files
 * by name, so that a folder of a thousand pages doesn't keep it from the ones beside it; what
 * it leaves is named in `left`.
 *
 * Nothing is decided by this list: it is shown to an owner who asked.
 */
export async function findMentions(root: string): Promise<Mentions> {
  const found: Mention[] = []
  const left: string[] = []
  let read = 0
  let total = 0
  try {
    const manifest = JSON.parse(
      (await readBounded(join(root, 'package.json'))).replace(/^\uFEFF/, ''),
    ) as ManifestLike
    read++
    for (const [name, value] of Object.entries(manifest.scripts ?? {})) {
      if (typeof value === 'string' && mentions(value.slice(0, MAX_LINE))) {
        found.push({ where: `package.json, scripts.${name}` })
      }
    }
  } catch {
    // A package.json that can't be read is the package manager's to complain about.
  }
  let folders = ['']
  let walked = 0
  for (let depth = 0; folders.length > 0; depth++) {
    const below: string[] = []
    for (const folder of folders) {
      if (++walked > MAX_FOLDERS || read >= MAX_FILES || total >= MAX_TOTAL) {
        left.push(`${folder || '.'}/ (not looked into: this site holds more than is read at once)`)
        continue
      }
      const entries = await readdir(join(root, ...folder.split('/')), {
        withFileTypes: true,
      }).catch(() => [])
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      let files = 0
      for (const entry of entries) {
        const path = folder ? `${folder}/${entry.name}` : entry.name
        // By the name in lower case: a disk may tell README.md and readme.md apart.
        const name = entry.name.toLowerCase()
        if (entry.isDirectory()) {
          if (NOT_READ_FOLDERS.has(name)) continue
          if (depth < MAX_DEPTH) below.push(path)
          else left.push(`${path}/ (more than six folders down)`)
        } else if (entry.isSymbolicLink()) {
          left.push(`${path} (a link)`)
        } else if (entry.isFile() && !NOT_READ_FILES.test(name)) {
          if (++files > MAX_IN_FOLDER) continue
          const text = await textOf(join(root, ...path.split('/')))
          if (text === 'large') left.push(`${path} (longer than 512 kB)`)
          else if (text === 'unread') left.push(`${path} (could not be opened)`)
          // What isn't text, and a file `cms generate` wrote: nothing an owner wrote into.
          else if (text !== null && !isManaged(text)) {
            read++
            total += text.length
            found.push(...mentionsIn(text, path))
          }
        }
      }
      if (files > MAX_IN_FOLDER) {
        left.push(
          `${folder || '.'}/ (${files - MAX_IN_FOLDER} files after its first ${MAX_IN_FOLDER})`,
        )
      }
    }
    folders = below
  }
  return { found, read, left }
}

/**
 * Text from a site's files, as it may be printed: on one line, without the characters a
 * terminal acts on (escapes, bells, direction marks), and no longer than a line.
 */
export function printable(text: string, most = 160): string {
  const clean = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?')
  return clean.length > most ? `${clean.slice(0, most - 1)}…` : clean
}

/** `shown`, and how many more there are, as words. */
function some(all: readonly string[], most: number): string {
  const shown = all.slice(0, most).map((item) => printable(item, 100))
  return all.length > most ? `${shown.join(', ')} and ${all.length - most} more` : shown.join(', ')
}

/**
 * What an owner who asked is told of `findMentions()`: the lines, what they are and are not,
 * what was left unread, and a search to run over everything. A bounded number of lines,
 * however many were found.
 */
export function mentionsReport({ found, read, left }: Mentions, launcher = true): string[] {
  const lines: string[] = []
  if (found.length === 0) {
    lines.push(
      `cms: no line in the ${read} ${read === 1 ? 'file' : 'files'} read here holds the word cms by itself.`,
    )
  } else {
    lines.push(
      `cms: ${found.length} ${found.length === 1 ? 'line' : 'lines'} of this site’s files ${found.length === 1 ? 'holds' : 'hold'} the word cms by itself. They are shown by file and line, not by what they say (a line may hold a database’s password): open each and judge whether it starts the command by its name (cms migrate, npx cms …, node_modules/.bin/cms) or only talks about it. The package named cms on npm is someone else’s, and where the site’s own command isn’t installed, a line that says npx cms or bunx cms runs that package, with the site’s database address and secret.${launcher ? ` Where a line starts the command, start the site’s own file there: \`${CMS_WRITTEN} …\`.` : ` Where a line starts the command, start it by its path there: node ${COMMAND_PATH} ….`}`,
      ...found.slice(0, MAX_SHOWN).map((mention) => `  ${printable(mention.where, 120)}`),
    )
    if (found.length > MAX_SHOWN) {
      const files = new Set(found.slice(MAX_SHOWN).map(({ where }) => where.replace(/:\d+$/, '')))
      lines.push(
        `  … and ${found.length - MAX_SHOWN} more, in ${files.size} ${files.size === 1 ? 'file' : 'files'}.`,
      )
    }
  }
  lines.push(
    `cms: read: the scripts of package.json and ${Math.max(read - 1, 0)} files of text in this folder and six folders down. Not read: ${NOT_READ.join(', ')} folders, lockfiles, .env files, other package.json files, and files this program writes.${left.length > 0 ? ` Left unread here: ${some(left, 12)}.` : ''} It can’t see what this folder doesn’t hold (a systemd unit, a deploy script on a server, a host’s build settings), nor a name kept in a variable.`,
    `cms: to search everything yourself: ${SEARCH}`,
  )
  return lines
}
