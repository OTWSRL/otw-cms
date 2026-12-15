import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { CMS_WRITTEN } from './launcher.ts'

/*
 * What a site made before 1.26.0 still has that starts its `cms` command by a name, and what
 * this program can put right of it.
 *
 * The package named `cms` on npm is someone else's. Whatever looks the command up by that name
 * finds that package where the site's own isn't: `npx cms` and `bunx cms` download it or run
 * it from their cache, and a script that says `cms …` runs whichever package last put that name
 * into `node_modules/.bin`. So:
 * - a file that runs by itself (a script, a Dockerfile, a workflow, a unit file) starts the
 *   site's launcher, `node cms.mjs …` (`launcher.ts` says why);
 * - a person types `npx otw-cms …`, a name whose npm package is the project's, so a folder
 *   without the site's install ends at a package that only says so.
 *
 * A note in a changelog doesn't reach a site that updates. This does: `cms generate`, which
 * every update, `dev` and `build` runs, says what it finds, and `cms update` puts right what
 * it safely can. It reads the files and knows the spellings listed here, not every one a site
 * could have, and says so.
 */

/** The package the command comes in. */
export const COMMAND_PACKAGE = '@otwdesign/cli'
/** How a person types the command: by the name whose package on npm is the project's. */
export const CMS_TYPED = 'npx otw-cms'
/** The command's file inside an install, by its path from the folder that holds `node_modules`. */
const COMMAND_FILE = join('node_modules', '@otwdesign', 'cli', 'bin', 'cms.js')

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
// Reading a command line. One pass over its characters: nothing here can take longer than
// the line is long.

interface Word {
  text: string
  /** It began with a quote: a string handed to a command, not a bare word. */
  quoted: boolean
}

/** A shell line as its simple commands, each as its words with the quotes taken off. */
function commandsOf(text: string): Word[][] {
  const commands: Word[][] = []
  let words: Word[] = []
  let word = ''
  let open = false
  let quoted = false
  let quote: '"' | "'" | null = null
  const endWord = () => {
    if (open) words.push({ text: word, quoted })
    word = ''
    open = false
    quoted = false
  }
  const endCommand = () => {
    endWord()
    if (words.length > 0) commands.push(words)
    words = []
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    const substitution = c === '`' || (c === '$' && text[i + 1] === '(')
    if (quote) {
      if (c === quote) quote = null
      // What a double-quoted string runs inside itself is a command like any other.
      else if (quote === '"' && substitution) {
        endCommand()
        quote = null
        if (c === '$') i++
      } else if (c === '\\' && quote === '"' && i + 1 < text.length) word += text[++i]
      else word += c
      continue
    }
    if (c === '"' || c === "'") {
      if (!open) quoted = true
      open = true
      quote = c
    } else if (c === '\\' && i + 1 < text.length) {
      // A line carried on to the next is one line.
      if (text[i + 1] === '\n') i++
      else {
        word += text[++i]
        open = true
      }
    } else if (c === '#' && !open) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++
    } else if (c === ' ' || c === '\t' || c === '\r') endWord()
    else if (substitution) {
      endCommand()
      if (c === '$') i++
    } else if (c === '\n' || c === ';' || c === '|' || c === '&' || c === '(' || c === ')') {
      endCommand()
    } else {
      word += c
      open = true
    }
  }
  endCommand()
  return commands
}

/** A word's last path part, without a Windows shim's ending: `/usr/bin/npx` is `npx`. */
const baseName = (text: string) =>
  text
    .slice(Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\')) + 1)
    .replace(/\.(cmd|exe|ps1)$/i, '')

const isAssignment = (text: string) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(text)
const isFlag = (text: string) => text.startsWith('-') && text !== '--'

/** Commands that run the command after them. */
const WRAPPERS = new Set([
  'env',
  'exec',
  'time',
  'nohup',
  'command',
  'sudo',
  'doas',
  'nice',
  'ionice',
  'timeout',
  'stdbuf',
  'cross-env',
  'cross-env-shell',
  'dotenv',
  'dotenvx',
  'env-cmd',
  'tini',
  'dumb-init',
])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ash', 'ksh'])
/** Runners that look a command up by its name, with the words that only say how. */
const RUNNERS = new Map<string, ReadonlySet<string>>([
  ['npx', new Set()],
  ['pnpx', new Set()],
  ['bunx', new Set()],
  ['npm', new Set(['exec', 'x'])],
  ['pnpm', new Set(['exec', 'dlx'])],
  ['yarn', new Set(['exec', 'dlx', 'run'])],
  ['bun', new Set(['x', 'run'])],
])
/** A runner's options that take the next word as their value. */
const WITH_VALUE = new Set([
  '-p',
  '--package',
  '-w',
  '--workspace',
  '--prefix',
  '--filter',
  '-F',
  '-C',
  '--dir',
  '--cwd',
  '--node-options',
])
/** What follows the command's name where a line really starts it. */
const PARTS = new Set([
  'generate',
  'migrate',
  'update',
  'serve',
  'plugin',
  '--help',
  '-h',
  '--root',
])

/**
 * Whether a word is the command by its bare name, or by a path that only a name stands
 * behind: `node_modules/.bin/cms` is whoever wrote it last, `/usr/local/bin/cms` the
 * machine's. A file of the site's own (`./cms`, `scripts/cms`) is a file.
 */
function byName(text: string): boolean {
  if (text === 'cms') return true
  if (!/[\\/]cms(\.cmd|\.exe|\.ps1)?$/i.test(text)) return false
  return /[\\/]\.bin[\\/]cms/i.test(text) || /^(\/|~|[A-Za-z]:[\\/])/.test(text)
}

/** A word that starts something: the name itself, or what goes on to run another command. */
const startsSomething = (text: string) =>
  byName(text) ||
  WRAPPERS.has(baseName(text)) ||
  SHELLS.has(baseName(text)) ||
  RUNNERS.has(baseName(text)) ||
  baseName(text) === 'node'

interface Reading {
  /** A script named `cms` in the site's package.json is the site's own to run. */
  ownScript: boolean
  /**
   * Whether a bare `cms` counts with nothing after it. In a script or a Dockerfile's
   * instruction it does; in other text a lone word is more often a label than a command.
   */
  alone: boolean
}

/** Whether one simple command starts `cms` by a name. `depth` bounds strings within strings. */
function startsByName(words: readonly Word[], reading: Reading, depth = 0): boolean {
  // A whole command kept as one string, as a YAML value has it: `command: "npx cms serve"`.
  if (words.length === 1 && words[0]!.quoted && /\s/.test(words[0]!.text)) {
    return depth < 3 && textStartsByName(words[0]!.text, reading, depth + 1)
  }
  let i = 0
  // `RUN --mount=… cms generate`: an instruction's own options come before the command.
  while (i < words.length && isFlag(words[i]!.text)) i++
  for (;;) {
    while (i < words.length && isAssignment(words[i]!.text)) i++
    const head = words[i]
    if (!head) return false
    const name = baseName(head.text)
    if (byName(head.text)) {
      const next = words[i + 1]?.text
      return head.text !== 'cms' || reading.alone || (next !== undefined && PARTS.has(next))
    }
    if (WRAPPERS.has(name)) {
      i++
      // Past its own settings, options and their values; where it marks their end, past that.
      const end = words.findIndex((word, at) => at >= i && word.text === '--')
      if (end !== -1) {
        i = end + 1
        continue
      }
      let afterFlag = false
      for (; i < words.length; i++) {
        const { text } = words[i]!
        if (isAssignment(text) || /^\d+[smhd]?$/.test(text)) afterFlag = false
        else if (isFlag(text)) afterFlag = true
        // The word after an option is its value, unless it plainly starts something.
        else if (afterFlag && !startsSomething(text)) afterFlag = false
        else break
      }
      continue
    }
    if (name === 'node') {
      // `node node_modules/.bin/cms`: the same name, started another way.
      const file = words.slice(i + 1).find((word) => !isFlag(word.text))
      return file !== undefined && file.text !== 'cms' && byName(file.text)
    }
    if (SHELLS.has(name)) {
      const rest = words.slice(i + 1)
      const said = rest.findIndex((word) => /^-[a-z]*c$/.test(word.text))
      const line = said === -1 ? undefined : rest[said + 1]
      return line !== undefined && depth < 3 && textStartsByName(line.text, reading, depth + 1)
    }
    const says = RUNNERS.get(name)
    if (!says) return false
    i++
    // `exec`, `dlx` and `x` always go by the name; `run`, and nothing at all, run a script
    // of that name where the site has one.
    let always = name === 'npx' || name === 'pnpx' || name === 'bunx' || name === 'npm'
    for (; i < words.length; i++) {
      const { text } = words[i]!
      if (text === '-c' || text === '--call') {
        const line = words[i + 1]
        return line !== undefined && depth < 3 && textStartsByName(line.text, reading, depth + 1)
      }
      if (WITH_VALUE.has(text)) i++
      else if (text === '--' || isFlag(text)) continue
      else if (says.has(text)) always ||= text !== 'run'
      else break
    }
    const target = words[i]
    if (!target || baseName(target.text) !== 'cms') return false
    return always || !reading.ownScript
  }
}

function textStartsByName(text: string, reading: Reading, depth = 0): boolean {
  return commandsOf(text).some((words) => startsByName(words, reading, depth))
}

/** A line's `["a", "b"]`, as a Dockerfile's exec form and a compose file's command have it. */
function execWords(text: string): Word[] | null {
  const from = text.indexOf('[')
  const to = text.lastIndexOf(']')
  if (from === -1 || to <= from) return null
  try {
    const list: unknown = JSON.parse(text.slice(from, to + 1))
    if (!Array.isArray(list) || !list.every((item) => typeof item === 'string')) return null
    return (list as string[]).map((item) => ({ text: item, quoted: false }))
  } catch {
    return null
  }
}

/** The strings a line holds between quotes, for files that keep commands as values. */
function quotedStrings(line: string): string[] {
  const found: string[] = []
  let quote: string | null = null
  let text = ''
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (quote === null) {
      if (c === '"' || c === "'") {
        quote = c
        text = ''
      }
    } else if (c === '\\' && i + 1 < line.length) text += line[++i]
    else if (c === quote) {
      found.push(text)
      quote = null
    } else text += c
  }
  return found
}

// ---------------------------------------------------------------------------------------
// Which lines of which files.

/** No line a person wrote a command on is longer; what is past this isn't read. */
const MAX_LINE = 4000
/** No file a person wrote commands into is longer; a longer one is not read. */
const MAX_BYTES = 512 * 1024
/** No site keeps more of them; past this the rest are named as not read. */
const MAX_FILES = 80

/** `values`: a file that keeps commands as quoted values (JSON, TOML, a config in JavaScript). */
type Kind = 'docker' | 'markdown' | 'lines' | 'values'

/** Files a site keeps commands in, by their name in lower case. */
function kindOf(name: string): Kind | null {
  if (/^(.+\.)?(dockerfile|containerfile)(\..+)?$/.test(name)) return 'docker'
  if (
    /^(readme|contributing|deploy(ing|ment)?|install|hosting)(\..+)?\.(md|mdx|markdown|txt)$/.test(
      name,
    )
  )
    return 'markdown'
  if (/^(readme|contributing)$/.test(name)) return 'markdown'
  if (
    /^(vercel|railway|app|now|ecosystem)\.json$/.test(name) ||
    /^(fly|netlify|railway|nixpacks)\.toml$/.test(name) ||
    /^ecosystem\.config\.(js|cjs|mjs|json)$/.test(name) ||
    name === 'jenkinsfile'
  )
    return 'values'
  if (
    /^(procfile(\..+)?|makefile|gnumakefile|justfile)$/.test(name) ||
    /^(docker-)?compose(\..+)?\.ya?ml$/.test(name) ||
    /^(render|app|taskfile|appspec|buildspec|cloudbuild|ecosystem|nixpacks)\.ya?ml$/.test(name) ||
    /^\.(gitlab-ci|travis|drone)\.ya?ml$/.test(name) ||
    /^(bitbucket|azure)-pipelines\.ya?ml$/.test(name) ||
    /\.(service|sh|bash|zsh)$/.test(name)
  )
    return 'lines'
  return null
}

/** Folders of a site that hold such files, one level down; there every workflow and unit too. */
const FOLDERS = [
  '.github/workflows',
  '.circleci',
  '.devcontainer',
  'docker',
  'scripts',
  'deploy',
  'systemd',
  'bin',
]
const kindInFolder = (name: string): Kind | null =>
  kindOf(name) ??
  (/\.(ya?ml|service|sh)$/.test(name) ? 'lines' : /\.(toml|json)$/.test(name) ? 'values' : null)

/** Keys whose value is a label, never a command. */
const LABELS =
  /^\s*(-\s+)?(name|description|title|summary|label|id|image|container_name|hostname|uses|key|path|environment|runs-on)\s*:/i

/** The 1-based numbers of the lines of a file that start `cms` by a name. */
function linesByName(text: string, kind: Kind, ownScript: boolean): number[] {
  const strict: Reading = { ownScript, alone: true }
  const loose: Reading = { ownScript, alone: false }
  const found: number[] = []
  const lines = text.split(/\r?\n/)
  let fenced = false
  for (let n = 0; n < lines.length; n++) {
    let line = lines[n]!.slice(0, MAX_LINE)
    const at = n + 1
    if (kind === 'markdown') {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced
        continue
      }
      // A block of commands is there to be copied. In a sentence, `cms update` is how the
      // command's parts are named; only a runner with a part after it is something to type.
      if (fenced ? textStartsByName(line.replace(/^\s*\$\s+/, ''), loose) : spansByName(line)) {
        found.push(at)
      }
      continue
    }
    if (/^\s*(#|\/\/|;)/.test(line)) continue
    if (kind === 'docker') {
      // An instruction carried over several lines is one instruction, named by its first.
      while (/\\\s*$/.test(line) && n + 1 < lines.length && line.length < MAX_LINE) {
        line = `${line.replace(/\\\s*$/, ' ')}${lines[++n]!.slice(0, MAX_LINE)}`
      }
      const said = /^\s*(RUN|CMD|ENTRYPOINT|HEALTHCHECK\s+(?:--\S+\s+)*CMD)\s+(.*)$/is.exec(line)
      if (!said) continue
      const exec = said[2]!.trimStart().startsWith('[') ? execWords(said[2]!) : null
      if (exec ? startsByName(exec, strict) : textStartsByName(said[2]!, strict)) found.push(at)
      continue
    }
    if (LABELS.test(line)) continue
    const exec = execWords(line)
    // The line as a command (a script's, a recipe's), and as the value of whatever key it has.
    const whole = line.replace(/^\s*-\s+/, '')
    const value = whole.replace(/^\s*[\w.-]+\s*[:=]\s*/, '')
    if (
      (exec !== null && startsByName(exec, loose)) ||
      textStartsByName(whole, loose) ||
      (value !== whole && textStartsByName(value, loose)) ||
      (kind === 'values' && quotedStrings(line).some((string) => textStartsByName(string, loose)))
    ) {
      found.push(at)
    }
  }
  return found
}

/** Whether a sentence has, between backticks, a runner starting `cms` with one of its parts. */
function spansByName(line: string): boolean {
  const spans = line.split('`')
  for (let i = 1; i < spans.length; i += 2) {
    for (const words of commandsOf(spans[i]!)) {
      const runner = words.findIndex((word) => RUNNERS.has(baseName(word.text)))
      if (runner === -1) continue
      const named = words.findIndex((word, at) => at > runner && word.text === 'cms')
      const next = named === -1 ? undefined : words[named + 1]?.text
      if (
        next !== undefined &&
        PARTS.has(next) &&
        startsByName(words.slice(runner), { ownScript: false, alone: false })
      ) {
        return true
      }
    }
  }
  return false
}

// ---------------------------------------------------------------------------------------
// The site.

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
}

/**
 * Puts right, in a site's package.json, what the program can be sure of:
 * - the command's package under `dependencies`: under `devDependencies`, a server installed
 *   without those (`NODE_ENV=production`, `npm ci --omit=dev`) has no command of its own;
 * - the four scripts the scaffolder wrote, where they are still its text to the letter.
 * Anything an owner wrote differently is theirs, and is listed by `checkSite()` instead.
 */
export function repairManifest(manifest: ManifestLike): Repairs {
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
    manifest.scripts![name] = scaffolded(name, CMS_WRITTEN)!
    repairs.scripts.push(name)
  }
  return repairs
}

/** One place a site still starts the command by a name. */
export interface NamedStart {
  /** The file, from the site's folder, with its line where it has lines. */
  where: string
  /** What is written there. */
  text: string
  /** Whether `cms update` puts it right by itself. */
  repaired: boolean
}

/** What `checkSite()` found, and what it looked in. */
export interface SiteCheck {
  found: NamedStart[]
  /** The files it read, from the site's folder. */
  read: string[]
  /** Files it would have read and didn't: too large, or more than it takes. */
  skipped: string[]
}

async function textOf(file: string): Promise<string | null> {
  try {
    const { size } = await stat(file)
    return size > MAX_BYTES ? null : await readFile(file, 'utf8')
  } catch {
    return null
  }
}

/** The files of one folder that may hold commands, with what kind each is. */
async function filesIn(root: string, folder: string): Promise<{ path: string; kind: Kind }[]> {
  const names = await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])
  return names
    .filter((entry) => entry.isFile())
    .map(({ name }) => ({
      path: folder ? `${folder}/${name}` : name,
      // By the name in lower case: a disk may tell README.md and readme.md apart.
      kind: folder ? kindInFolder(name.toLowerCase()) : kindOf(name.toLowerCase()),
    }))
    .filter((file): file is { path: string; kind: Kind } => file.kind !== null)
    .sort((a, b) => (a.path < b.path ? -1 : 1))
}

/**
 * The places a site still starts `cms` by a name, of the kinds it knows: where its
 * package.json lists the package, its scripts, and the lines of its Dockerfiles, compose
 * files, workflows, deploy settings, shell scripts, unit files and READMEs. What a site keeps
 * outside its folder (a unit on a server, a host's dashboard) can't be seen from here.
 */
export async function checkSite(root: string): Promise<SiteCheck> {
  const found: NamedStart[] = []
  const read: string[] = []
  const skipped: string[] = []
  let ownScript = false
  const raw = await textOf(join(root, 'package.json'))
  if (raw !== null) {
    read.push('package.json')
    let manifest: ManifestLike = {}
    try {
      manifest = JSON.parse(raw.replace(/^\uFEFF/, '')) as ManifestLike
    } catch {
      // A package.json that can't be read is the package manager's to complain about.
    }
    const scripts =
      typeof manifest.scripts === 'object' && manifest.scripts !== null ? manifest.scripts : {}
    ownScript = typeof scripts.cms === 'string'
    if (manifest.devDependencies?.[COMMAND_PACKAGE] !== undefined) {
      found.push({
        where: 'package.json',
        text: `${COMMAND_PACKAGE} is under devDependencies: a server installed without those has no command of its own`,
        repaired: true,
      })
    }
    for (const [name, value] of Object.entries(scripts)) {
      if (typeof value !== 'string') continue
      if (!textStartsByName(value.slice(0, MAX_LINE), { ownScript, alone: true })) continue
      found.push({
        where: `package.json, scripts.${name}`,
        text: value,
        repaired: value === scaffolded(name, 'cms'),
      })
    }
  }
  const files = [
    ...(await filesIn(root, '')),
    ...(await Promise.all(FOLDERS.map((folder) => filesIn(root, folder)))).flat(),
  ]
  for (const [index, { path, kind }] of files.entries()) {
    const text = index < MAX_FILES ? await textOf(join(root, ...path.split('/'))) : null
    if (text === null) {
      skipped.push(path)
      continue
    }
    read.push(path)
    const lines = text.split(/\r?\n/)
    for (const at of linesByName(text, kind, ownScript)) {
      found.push({ where: `${path}:${at}`, text: lines[at - 1]!.trim(), repaired: false })
    }
  }
  return { found, read, skipped }
}

/**
 * Text from a site's files, as it may be printed: on one line, without the characters a
 * terminal acts on (escapes, bells, direction marks), and no longer than a line.
 */
export function printable(text: string, most = 160): string {
  const clean = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?')
  return clean.length > most ? `${clean.slice(0, most - 1)}…` : clean
}

/** What a site is told about `checkSite()`'s findings, as lines to print; none when clean. */
export function namedStartsReport({ found, read, skipped }: SiteCheck): string[] {
  if (found.length === 0) return []
  const mine = found.filter((start) => start.repaired)
  const yours = found.filter((start) => !start.repaired)
  const lines = [
    `cms: this site still starts the cms command by its name in ${found.length} ${found.length === 1 ? 'place' : 'places'}. The package named cms on npm is someone else’s: where the site’s own command isn’t installed, a line that says npx cms or bunx cms runs that package, with the site’s database address and secret.`,
    ...found.map((start) => `  ${printable(start.where, 120)}: ${printable(start.text)}`),
  ]
  if (mine.length > 0) {
    lines.push(
      `cms: run \`${CMS_TYPED} update\` once more: it moves the package and rewrites the scripts that are still the ones this site was made with (${mine.length} of the above).`,
    )
  }
  if (yours.length > 0) {
    lines.push(
      `cms: ${mine.length > 0 ? 'the other' : 'these'} ${yours.length} ${yours.length === 1 ? 'is' : 'are'} yours to change: start the site’s own file there, \`${CMS_WRITTEN} …\`.`,
    )
  }
  lines.push(lookedIn({ found, read, skipped }))
  return lines
}

/**
 * Where the check looked, and that it looked nowhere else: said with every list, and where
 * an owner asks (`cms update --check`), so an empty list is never read as "none left".
 */
export function lookedIn({ read, skipped }: SiteCheck): string {
  const names = read.map((path) => printable(path, 60))
  const shown =
    names.length > 12
      ? `${names.slice(0, 12).join(', ')} and ${names.length - 12} more`
      : names.join(', ')
  const left =
    skipped.length > 0
      ? ` Not read (too large, or too many): ${skipped
          .slice(0, 6)
          .map((path) => printable(path, 60))
          .join(', ')}${skipped.length > 6 ? ` and ${skipped.length - 6} more` : ''}.`
      : ''
  return `cms: looked in ${shown || 'no file'}, for the spellings it knows.${left} It can’t see what this folder doesn’t hold (a systemd unit, a deploy script on a server, a host’s build settings): search those for “cms ” yourself.`
}

// ---------------------------------------------------------------------------------------
// The names in node_modules/.bin.

/** Whether a folder installs for the folders under it: the root of a workspace. */
function isWorkspaceRoot(folder: string): boolean {
  if (existsSync(join(folder, 'pnpm-workspace.yaml'))) return true
  try {
    return (
      'workspaces' in (JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as object)
    )
  } catch {
    return false
  }
}

/**
 * The folder whose `node_modules` holds the site's command, as the site's launcher finds it:
 * the site's own, or the root of a workspace the site is in. `null` where it isn't installed.
 */
export function installFolder(root: string): string | null {
  const site = resolve(root)
  if (existsSync(join(site, COMMAND_FILE))) return site
  for (let folder = dirname(site); ; folder = dirname(folder)) {
    if (isWorkspaceRoot(folder) && existsSync(join(folder, COMMAND_FILE))) return folder
    if (dirname(folder) === folder) return null
  }
}

/** The site's own command file as it is installed, or where it would be in the site itself. */
export function commandFile(root: string): string {
  return join(installFolder(root) ?? resolve(root), COMMAND_FILE)
}

/** A name in `node_modules/.bin` that another package holds. */
export interface TakenName {
  name: 'otw-cms' | 'cms'
  /** The package that holds it, or where it leads when that can't be told. */
  holder: string
}

/**
 * The names `otw-cms` and `cms` in the install's `node_modules/.bin` that don't lead to the
 * site's own command. A package manager gives a name to the package that declared it last, a
 * dependency of a dependency included, so adding a package can take the name a person types.
 * It can't be prevented from here; it can be seen, and is said at every `generate`.
 */
export async function takenNames(root: string): Promise<TakenName[]> {
  const folder = installFolder(root)
  if (!folder) return []
  const own = await realpath(join(folder, COMMAND_FILE)).catch(() => null)
  const taken: TakenName[] = []
  for (const name of ['otw-cms', 'cms'] as const) {
    const link = join(folder, 'node_modules', '.bin', name)
    const entry = await lstat(link).catch(() => null)
    if (!entry) continue
    if (entry.isSymbolicLink()) {
      const target = await realpath(link).catch(() => null)
      if (target !== null && target === own) continue
      taken.push({ name, holder: holderOf(target ?? link) })
      continue
    }
    // pnpm writes a small script in place of a link; it names the file it starts.
    const text = entry.size <= 16 * 1024 ? await readFile(link, 'utf8').catch(() => '') : ''
    if (/@otwdesign[\\/+]cli[\\/@]/.test(text) && /cms\.js/.test(text)) continue
    const leads = /\$basedir[\\/]\.\.[\\/]((?:@[\w.-]+[\\/])?[\w.-]+)[\\/]/.exec(text)
    taken.push({ name, holder: leads ? leads[1]!.replaceAll('\\', '/') : 'another package' })
  }
  return taken
}

/** The package a file under `node_modules` belongs to, or the path where that can't be told. */
function holderOf(path: string): string {
  const parts = path.split(sep)
  const at = parts.lastIndexOf('node_modules')
  if (at === -1 || at + 1 >= parts.length) return path
  const first = parts[at + 1]!
  return first.startsWith('@') && parts[at + 2] ? `${first}/${parts[at + 2]}` : first
}

/** What a site is told about `takenNames()`, as lines to print; none when the names are its own. */
export function takenNamesReport(taken: readonly TakenName[]): string[] {
  return taken.map(({ name, holder }) =>
    name === 'otw-cms'
      ? `cms: in this site’s node_modules/.bin the name otw-cms now belongs to ${printable(holder, 80)}, not to ${COMMAND_PACKAGE}: \`${CMS_TYPED} …\` here runs that package, with the site’s database address and secret. A package manager gives a name to the package that declared it last. Start the command as \`${CMS_WRITTEN} …\`, remove ${printable(holder, 80)} if you don’t know why it declares that name, and install again from the lockfile (npm ci) to give the name back.`
      : `cms: in this site’s node_modules/.bin the name cms belongs to ${printable(holder, 80)}, not to ${COMMAND_PACKAGE}: a script or a line that starts cms by its name runs that package. Start the command as \`${CMS_WRITTEN} …\`.`,
  )
}
