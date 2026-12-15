import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import semver from 'semver'
import { MARKER } from './generate.ts'
import { CMS_WRITTEN, LAUNCHER_FILE } from './launcher.ts'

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
  'xargs',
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
 * Whether a word is a path to the command that only a name stands behind:
 * `node_modules/.bin/cms` is whoever wrote it last, `/usr/local/bin/cms` the machine's. A
 * folder that merely ends in the name (`/srv/cms`) and a file of the site's own (`./cms`)
 * are neither.
 */
function throughBin(text: string): boolean {
  return (
    /(^|[\\/])\.bin[\\/]cms(\.cmd|\.exe|\.ps1)?$/i.test(text) ||
    /^(\/|~|\$)[^\s]*\/s?bin\/cms$/.test(text)
  )
}

/** Whether a word is the command by its bare name, or by such a path. */
function byName(text: string): boolean {
  return text === 'cms' || throughBin(text)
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

/**
 * Whether one simple command starts `cms` by a name. A string that is itself a command is
 * read the same way: each is shorter than the one it stood in.
 */
function startsByName(words: readonly Word[], reading: Reading): boolean {
  // A whole command kept as one string, as a YAML value has it: `command: "npx cms serve"`.
  if (words.length === 1 && words[0]!.quoted && /\s/.test(words[0]!.text)) {
    return textStartsByName(words[0]!.text, reading)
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
      return line !== undefined && textStartsByName(line.text, reading)
    }
    const says = RUNNERS.get(name)
    if (!says) return false
    i++
    // `exec`, `dlx` and `x` always go by the name; `run`, and nothing at all, run a script
    // of that name where the site has one. npm alone looks nothing up: it needs the word.
    let always = name === 'npx' || name === 'pnpx' || name === 'bunx'
    let said = name !== 'npm'
    for (; i < words.length; i++) {
      const { text } = words[i]!
      if (text === '-c' || text === '--call') {
        const line = words[i + 1]
        return line !== undefined && textStartsByName(line.text, reading)
      }
      if (WITH_VALUE.has(text)) i++
      else if (text === '--' || isFlag(text)) continue
      else if (says.has(text)) {
        said = true
        always ||= text !== 'run'
      } else break
    }
    const target = words[i]
    if (!said || !target || baseName(target.text) !== 'cms') return false
    return always || !reading.ownScript
  }
}

function textStartsByName(text: string, reading: Reading): boolean {
  return commandsOf(text).some((words) => startsByName(words, reading))
}

// ---------------------------------------------------------------------------------------
// Reading a file: by its words, wherever in a line they stand. A command is started from
// inside an `if`, a string handed to ssh, a list in YAML, a heredoc in a Dockerfile, a table
// in a README. Asking where a command begins meant knowing every shell's grammar and every
// file's; asking whether the words are there doesn't.

interface Token {
  text: string
  /** The first word of the line, or after a mark that ends a command (`;`, `|`, `&`, a bracket). */
  first: boolean
  /** A mark or the line's end comes after it, before any other word. */
  closed: boolean
}

const codes = (marks: string) => new Set([...marks].map((mark) => mark.charCodeAt(0)))
const SPACES = codes(' \t\r')
/** Marks that end a command and begin the next. */
const ENDS = codes(';|&(){}`\n')
/** Marks that end a word and no more: quotes, a list's commas and brackets, `>`, `=`. */
const WRAPS = codes('"\',[]<>=')

/** A line as its words. One pass. */
function wordsOf(line: string): Token[] {
  const words: Token[] = []
  let from = -1
  let first = true
  for (let i = 0; i <= line.length; i++) {
    const c = i < line.length ? line.charCodeAt(i) : 10
    const space = SPACES.has(c)
    const end = ENDS.has(c)
    if (!space && !end && !WRAPS.has(c)) {
      if (from === -1) from = i
      continue
    }
    if (from !== -1) {
      words.push({ text: line.slice(from, i), first, closed: false })
      first = false
      from = -1
    }
    if (!space && words.length > 0) words[words.length - 1]!.closed = true
    if (end) first = true
  }
  return words
}

/** The command's own name as a word: `cms`, or `cms@9`, which is the registry's package. */
const isCms = (word: string) => word === 'cms' || (word.startsWith('cms@') && word.length > 4)

/** A runner's name from a word: `/usr/local/bin/npx`, a Makefile's `@npx` and `-npx`. */
const runnerOf = (word: string) => baseName(word.replace(/^[@+-]+/, ''))

/** Commands that print their words and start none of them. */
const PRINTS = new Set(['echo', 'printf'])

interface Runner {
  says: ReadonlySet<string>
  /** It goes by the name whatever scripts the site has: `npx`, `pnpm exec`, `bun x`. */
  always: boolean
  /** It was told to run something: `npm` alone runs nothing by a name, `npm exec` does. */
  said: boolean
  afterFlag: boolean
}

/**
 * Whether a line's words start `cms` by a name, by one of three spellings:
 * - the name with one of the command's parts after it: `cms migrate`;
 * - a runner that looks names up, then the name: `npx cms`, `pnpm --filter site exec cms`;
 * - a path only a name stands behind: `node_modules/.bin/cms`.
 * In a sentence (`prose`) the first is how the command's parts are named, and a runner counts
 * only with a part after the name: `npx cms serve` is something to type, "never `npx cms`"
 * isn't. One pass: a runner's words are followed as they come, never looked for again.
 */
function wordsByName(words: readonly Token[], ownScript: boolean, prose: boolean): boolean {
  let runner: Runner | null = null
  let printing = false
  for (let i = 0; i < words.length; i++) {
    const { text, first, closed } = words[i]!
    if (first) {
      printing = false
      runner = null
    }
    if (printing) continue
    if (!prose && PRINTS.has(text)) {
      printing = true
      continue
    }
    // `"$(npm bin)/cms"` and its like: the name, in whichever folder a runner says.
    if (throughBin(text) || (text === '/cms' && words[i - 1]?.text === 'bin')) return true
    if (isCms(text)) {
      const next = words[i + 1]
      const follows = next !== undefined && !next.first
      const part = follows && PARTS.has(next.text)
      // `cms@9` is the registry's package, whatever the site has installed.
      const version = text !== 'cms'
      // A runner that runs scripts first, in a site with a script named cms, runs that one.
      const ownScriptRuns = ownScript && !version && runner !== null && !runner.always
      // `npm run cms` and `docker run cms` name a script and an image.
      if (!prose && part && words[i - 1]?.text !== 'run' && !ownScriptRuns) return true
      if (runner?.said && !ownScriptRuns) {
        // In a file that is run, the name ends the command or has its arguments after it; a
        // plain word after it is a sentence.
        const typed = closed || (follows && /^[-$%]/.test(next.text))
        if (version || part || (!prose && typed)) return true
      }
      runner = null
      continue
    }
    const name = runnerOf(text)
    const says = RUNNERS.get(name)
    if (says) {
      const always = name === 'npx' || name === 'pnpx' || name === 'bunx'
      runner = { says, always, said: name !== 'npm', afterFlag: false }
    } else if (!runner) continue
    else if (text === '--') runner.afterFlag = false
    else if (text.startsWith('-')) runner.afterFlag = true
    else if (runner.says.has(text)) {
      // `exec`, `dlx` and `x` always go by the name; `run` runs a script where there is one.
      runner.said = true
      runner.always ||= text !== 'run'
      runner.afterFlag = false
    }
    // The word after an option is its value (`--cache dir`, `--loglevel error`).
    else if (runner.afterFlag) runner.afterFlag = false
    else runner = null
  }
  return false
}

/** A line without the comment at its end: from a `#` after a space, outside quotes. */
function uncommented(line: string): string {
  let quote = 0
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i)
    if (quote) {
      if (c === quote) quote = 0
      else if (c === 92 && quote === 34) i++
    } else if (c === 34 || c === 39) quote = c
    else if (c === 35 && (i === 0 || SPACES.has(line.charCodeAt(i - 1)))) return line.slice(0, i)
  }
  return line
}

// ---------------------------------------------------------------------------------------
// Which lines of which files.

/** No line a person wrote a command on is longer; what is past this isn't read. */
const MAX_LINE = 4000
/** No file a person wrote commands into is longer; a longer one is not read. */
const MAX_BYTES = 512 * 1024
/** What it reads of one site at most, so that it takes no time anyone would notice. */
const MAX_FILES = 300
const MAX_TOTAL = 4 * 1024 * 1024
const MAX_FOLDERS = 600
/** How many folders down from the site's own it looks. */
const MAX_DEPTH = 4

/** Folders that hold a site's code and content, and what is built or installed: not read. */
const NOT_READ = new Set([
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
])
/** Files that are a tool's own, or the site's secrets: not read, whatever they hold. */
const NOT_READ_FILES =
  /^(package(-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|cms\.mjs|cms\.config\.json|changelog(\..+)?|license(\..+)?|notice(\..+)?|\.env.*|.+\.generated\..+|.+\.(tsbuildinfo|map|lock|log))$/
/** Files that are text a person wrote, by their ending. */
const TEXT =
  /\.(md|mdx|markdown|txt|rst|adoc|ya?ml|json|jsonc|json5|toml|sh|bash|zsh|fish|service|timer|socket|conf|cfg|ini|properties|js|cjs|mjs|ts|cts|mts|py|rb|pl|php|ps1|bat|cmd|tf|hcl|nomad|nix|groovy|j2|tpl|tmpl|xml|plist)$/
/** A file whose name says it is a Dockerfile. */
const isDocker = (name: string) => /dockerfile|containerfile/.test(name)
/** By its ending, or by having no dot at all, as a Procfile, a Makefile and `bin/deploy` do. */
const isText = (name: string) => TEXT.test(name) || isDocker(name) || !name.includes('.')
const isMarkdown = (name: string) =>
  /\.(md|mdx|markdown|txt|rst|adoc)$/.test(name) ||
  /^(readme|contributing|upgrading|hosting|notes|todo)$/.test(name)

type Kind = 'markdown' | 'docker' | 'other'
const kindOf = (name: string): Kind =>
  isDocker(name) ? 'docker' : isMarkdown(name) ? 'markdown' : 'other'

/** Keys whose value is a sentence about a command, never one. */
const LABELS =
  /^\s*(-\s+)?["']?(name|description|title|summary|label|displayName|comment|help|message|about|notes?)["']?\s*:/i
/** A line that is only a comment. */
const COMMENT = /^\s*(#|\/\/|\/\*|\*|;)/
/** A list's item that is one word, as a command written out word by word in YAML has them. */
const ITEM = /^\s*-\s+["']?([^\s"']+)["']?\s*$/
/** A Dockerfile's instruction that runs a command, and the command. */
const INSTRUCTION = /^\s*(?:ONBUILD\s+)?(RUN|CMD|ENTRYPOINT|HEALTHCHECK)\s+(.*)$/i

const named = (words: readonly Token[]) => words.some(({ text }) => isCms(text) || throughBin(text))

/**
 * Whether a Dockerfile's instruction starts `cms` by a name, read as the command it is: there
 * the name alone, with nothing after it, is a start too (`CMD ["cms"]`, `RUN npm ci && cms`).
 */
function instructionByName(command: string, ownScript: boolean): boolean {
  const reading = { ownScript, alone: true }
  const text = command.replace(/^.*?\bCMD\s+/i, '').trim()
  if (text.startsWith('[')) {
    try {
      const words: unknown = JSON.parse(text)
      if (Array.isArray(words) && words.every((word) => typeof word === 'string')) {
        return startsByName(
          (words as string[]).map((word) => ({ text: word, quoted: false })),
          reading,
        )
      }
    } catch {
      // Not a list after all: a shell's line that begins with a bracket.
    }
  }
  return textStartsByName(text, reading)
}

/**
 * The lines of a Dockerfile whose instructions start `cms` by a name: each instruction with
 * the lines it is carried on to, without the comment lines Docker takes out of them.
 */
function instructionsByName(lines: readonly string[], ownScript: boolean): number[] {
  const found: number[] = []
  for (let n = 0; n < lines.length; n++) {
    const instruction = INSTRUCTION.exec(lines[n]!)
    if (!instruction) continue
    const start = n
    let text = instruction[1]!.toUpperCase() === 'HEALTHCHECK' ? instruction[0]! : instruction[2]!
    let carried = /\\\s*$/.test(text)
    while (carried && n + 1 < lines.length && text.length < MAX_LINE * 4) {
      const line = lines[++n]!
      if (/^\s*(#.*)?$/.test(line)) continue
      text = `${text.replace(/\\\s*$/, ' ')}${line}`
      carried = /\\\s*$/.test(line)
    }
    if (!instructionByName(text, ownScript)) continue
    // The line that holds the name, where one does: it is the line to change.
    let at = start
    for (let k = start; k <= n; k++) {
      if (named(wordsOf(lines[k]!))) {
        at = k
        break
      }
    }
    found.push(at + 1)
  }
  return found
}

/** The 1-based numbers of the lines of a file that start `cms` by a name. */
function linesByName(text: string, kind: Kind, ownScript: boolean): number[] {
  const found = new Set<number>()
  const lines = text.split(/\r?\n/).map((line) => line.slice(0, MAX_LINE))
  let fenced = false
  let pre = false
  // A command written as a list, a word to a line.
  let listed: { text: string; at: number }[] = []
  const endList = () => {
    const words = listed.map(({ text }, i) => ({ text, first: i === 0, closed: false }))
    const name = listed.find(({ text }) => isCms(text) || throughBin(text))
    if (words.length > 1 && name) {
      words[words.length - 1]!.closed = true
      if (wordsByName(words, ownScript, false)) found.add(name.at)
    }
    listed = []
  }
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]!
    const at = n + 1
    if (kind === 'markdown') {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced
      if (/<pre[\s>]/i.test(line)) pre = true
      // A block of commands is there to be copied, whatever stands before each line.
      const code = fenced || pre || /^(\t| {4})/.test(line)
      if (wordsByName(wordsOf(line), ownScript, !code)) found.add(at)
      if (/<\/pre>/i.test(line)) pre = false
      continue
    }
    // A line that is only a comment starts nothing.
    if (COMMENT.test(line)) continue
    const item = ITEM.exec(line)
    if (item) listed.push({ text: item[1]!, at })
    else endList()
    if (LABELS.test(line)) continue
    if (wordsByName(wordsOf(uncommented(line)), ownScript, false)) found.add(at)
  }
  endList()
  if (kind === 'docker') for (const at of instructionsByName(lines, ownScript)) found.add(at)
  return [...found].sort((a, b) => a - b)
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
 * Puts right, in a site's package.json, what the program can be sure of:
 * - the four scripts the scaffolder wrote, where they are still its text to the letter and
 *   `launcher` says `cms.mjs` is (or will be) the program's own file;
 * - the command's package under `dependencies`, where a script goes by the name or just did,
 *   or another file of the site does (`elsewhere`): under `devDependencies`, a server
 *   installed without those has no command of its own, and a line that says `cms …` or
 *   `npx cms …` there runs whatever else has the name.
 * Anything an owner wrote differently is theirs, and is listed by `checkSite()` instead. So is
 * keeping the package a development dependency once nothing of the site goes by the name:
 * the launcher then stops with "not installed" and runs nothing else.
 */
export function repairManifest(
  manifest: ManifestLike,
  launcher = true,
  elsewhere = false,
): Repairs {
  const repairs: Repairs = { commandMoved: false, scripts: [] }
  const scripts = Object.entries(manifest.scripts ?? {}).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  )
  const ownScript = typeof manifest.scripts?.cms === 'string'
  const byItsName = elsewhere || scripts.some(([, value]) => scriptByName(value, ownScript))
  for (const [name, value] of scripts) {
    if (value !== scaffolded(name, 'cms')) continue
    if (!launcher) {
      repairs.ownLauncher = true
      continue
    }
    manifest.scripts![name] = scaffolded(name, CMS_WRITTEN)!
    repairs.scripts.push(name)
  }
  const spec = manifest.devDependencies?.[COMMAND_PACKAGE]
  if (spec !== undefined && byItsName) {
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
  /** The folder has more folders than it walks: some were never looked into. */
  more?: true
}

/**
 * A file's text; `null` where it is too long to read, which is said, and `undefined` where
 * it isn't text or can't be read, which is no file of commands.
 */
async function textOf(file: string): Promise<string | null | undefined> {
  try {
    const { size } = await stat(file)
    if (size > MAX_BYTES) return null
    const text = await readFile(file, 'utf8')
    return text.slice(0, 1024).includes('\0') ? undefined : text
  } catch {
    return undefined
  }
}

/**
 * The files of a site that a person may have written a command into: every file of text in
 * its folder and up to four folders down, but not its code and content, what is installed or
 * built, its lockfiles or its `.env`. Only files themselves: a link is not followed, wherever
 * it leads. `more` says the folder has more folders than are walked.
 */
async function filesOf(
  root: string,
): Promise<{ files: { path: string; kind: Kind }[]; more: boolean }> {
  const files: { path: string; kind: Kind }[] = []
  let folders = ['']
  let walked = 0
  let more = false
  for (let depth = 0; depth <= MAX_DEPTH && folders.length > 0; depth++) {
    const below: string[] = []
    for (const folder of folders) {
      if (++walked > MAX_FOLDERS) {
        more = true
        break
      }
      const entries = await readdir(join(root, ...folder.split('/')), {
        withFileTypes: true,
      }).catch(() => [])
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      if (entries.length > 2000) more = true
      for (const entry of entries.slice(0, 2000)) {
        const path = folder ? `${folder}/${entry.name}` : entry.name
        // By the name in lower case: a disk may tell README.md and readme.md apart.
        const name = entry.name.toLowerCase()
        if (entry.isDirectory()) {
          if (!NOT_READ.has(name)) below.push(path)
        } else if (entry.isFile() && isText(name) && !NOT_READ_FILES.test(name)) {
          files.push({ path, kind: kindOf(name) })
        }
      }
    }
    folders = below
  }
  return { files, more }
}

/**
 * The places a site still starts `cms` by a name: where its package.json lists the package
 * while a script goes by the name, its scripts, and the lines of the files of text in its
 * folder (`filesOf()`). What a site keeps outside its folder (a unit on a server, a host's
 * dashboard) can't be seen from here, nor a name kept in a variable.
 */
export async function checkSite(root: string): Promise<SiteCheck> {
  const found: NamedStart[] = []
  const read: string[] = []
  const skipped: string[] = []
  let ownScript = false
  let development = false
  const raw = await textOf(join(root, 'package.json'))
  if (typeof raw === 'string') {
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
    development = manifest.devDependencies?.[COMMAND_PACKAGE] !== undefined
    // With a cms.mjs of the owner's own in the way, `cms update` rewrites no script.
    const launcher = (await launcherState(root)) !== 'theirs'
    const starts: NamedStart[] = []
    for (const [name, value] of Object.entries(scripts)) {
      if (typeof value !== 'string' || !scriptByName(value, ownScript)) continue
      starts.push({
        where: `package.json, scripts.${name}`,
        text: value,
        repaired: launcher && value === scaffolded(name, 'cms'),
      })
    }
    found.push(...starts)
  }
  let total = 0
  const { files, more } = await filesOf(root)
  for (const { path, kind } of files) {
    const text =
      read.length <= MAX_FILES && total < MAX_TOTAL
        ? await textOf(join(root, ...path.split('/')))
        : null
    if (text === null) {
      skipped.push(path)
      continue
    }
    // What isn't text, and a file `cms generate` wrote: nothing an owner put a command into.
    if (text === undefined || text.startsWith(MARKER)) continue
    total += text.length
    read.push(path)
    const lines = text.split(/\r?\n/)
    for (const at of linesByName(text, kind, ownScript)) {
      found.push({ where: `${path}:${at}`, text: lines[at - 1]!.trim(), repaired: false })
    }
  }
  // Where nothing goes by the name any more, a development dependency is the owner's choice:
  // a server without it stops with "not installed", and runs nothing else.
  if (development && found.length > 0) {
    found.unshift({
      where: 'package.json',
      text: `${COMMAND_PACKAGE} is under devDependencies: a server installed without those has no command of its own`,
      repaired: true,
    })
  }
  return more ? { found, read, skipped, more } : { found, read, skipped }
}

/**
 * Whether a package.json script starts `cms` by a name: by its words, or read as the command
 * line it is, where the name alone is a start too.
 */
function scriptByName(script: string, ownScript: boolean): boolean {
  const text = script.slice(0, MAX_LINE)
  return (
    text.split('\n').some((line) => wordsByName(wordsOf(uncommented(line)), ownScript, false)) ||
    textStartsByName(text, { ownScript, alone: true })
  )
}

/**
 * Whose the site's `cms.mjs` is: `'none'` where there is no such file, `'ours'` where it is a
 * file that begins with the marker line `cms generate` writes, `'theirs'` where it is the
 * owner's own file, a link, or anything else. Only the first two are the launcher: an owner's
 * file of that name, started as `node cms.mjs generate`, does whatever it does with the word.
 */
export async function launcherState(root: string): Promise<'none' | 'ours' | 'theirs'> {
  const file = join(root, LAUNCHER_FILE)
  const entry = await lstat(file).catch(() => null)
  if (!entry) return 'none'
  if (!entry.isFile()) return 'theirs'
  const text = await readFile(file, 'utf8').catch(() => '')
  return text.startsWith(MARKER) ? 'ours' : 'theirs'
}

/** What a site whose `cms.mjs` is not the launcher is told, as lines to print. */
export function ownLauncherReport(state: 'none' | 'ours' | 'theirs'): string[] {
  return state === 'theirs'
    ? [
        `cms: this folder has a ${LAUNCHER_FILE} that is not the launcher this program keeps (it is your own file, or a link), so \`${CMS_WRITTEN} …\` here starts that file and not the cms command. Rename it and run generate again, or start the command by its path in every file that runs by itself: node ${COMMAND_FILE.split(sep).join('/')} <command>.`,
      ]
    : []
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
 * Where the check looked, what for, and what it leaves: said with every list, and where an
 * owner asks (`cms update --check`), so that an empty list is never read as "none left".
 */
export function lookedIn({ read, skipped, more }: SiteCheck): string {
  const names = read.map((path) => printable(path, 60))
  const shown =
    names.length > 8
      ? `${names.slice(0, 8).join(', ')} and ${names.length - 8} more`
      : names.join(', ')
  const left =
    skipped.length > 0
      ? ` Not read, being too large or too many: ${skipped
          .slice(0, 6)
          .map((path) => printable(path, 60))
          .join(', ')}${skipped.length > 6 ? ` and ${skipped.length - 6} more` : ''}.`
      : ''
  const folders = more
    ? ' This folder has more folders than it walks: some were not looked into.'
    : ''
  return `cms: looked in ${read.length} ${read.length === 1 ? 'file' : 'files'} of this folder (${shown || 'none'}) for three spellings: cms with one of its parts after it (cms migrate), a runner before it (npx cms, pnpm exec cms), and a path through node_modules/.bin.${left}${folders} Not read: the site’s code and content (src, app, pages, components, content, public and test folders), what is installed or built, lockfiles, .env files, other package.json files, and folders more than four down. It doesn’t follow a name kept in a variable, and it can’t see what this folder doesn’t hold (a systemd unit, a deploy script on a server, a host’s build settings). Search those for “cms ” yourself.`
}

// ---------------------------------------------------------------------------------------
// The names in node_modules/.bin.

/** A pattern with its `{a,b}` written out: `{apps,sites}/*` is `apps/*` and `sites/*`. */
function written(pattern: string): string[] {
  const found = /\{([^{}]*)\}/.exec(pattern)
  if (!found) return [pattern]
  const [before, after] = [
    pattern.slice(0, found.index),
    pattern.slice(found.index + found[0].length),
  ]
  return found[1]!.split(',').flatMap((choice) => written(`${before}${choice}${after}`))
}

/**
 * The folders a workspace's root says are its members, as patterns: npm's, Yarn's and Bun's
 * list in package.json, and pnpm's in pnpm-workspace.yaml. `null` where the folder is no
 * workspace's root: it has neither.
 */
function membersOf(folder: string): string[] | null {
  let root = false
  const listed: unknown[] = []
  try {
    const { workspaces } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as {
      workspaces?: unknown
    }
    root = workspaces !== undefined
    const patterns = Array.isArray(workspaces)
      ? workspaces
      : (workspaces as { packages?: unknown } | null | undefined)?.packages
    if (Array.isArray(patterns)) listed.push(...(patterns as unknown[]))
  } catch {
    // No package.json there, or none that can be read: no list.
  }
  try {
    const lines = readFileSync(join(folder, 'pnpm-workspace.yaml'), 'utf8').split(/\r?\n/)
    root = true
    const at = lines.findIndex((line) => /^packages:/.test(line))
    const inline = at === -1 ? null : /^packages:\s*\[(.*)\]/.exec(lines[at]!)
    if (inline) listed.push(...inline[1]!.split(','))
    for (let i = at + 1; at !== -1 && !inline && i < lines.length; i++) {
      const item = /^\s+-\s*(.*)$/.exec(lines[i]!)
      if (item) listed.push(item[1]!.replace(/\s+#.*$/, ''))
      else if (/^\S/.test(lines[i]!)) break
    }
  } catch {
    // No pnpm-workspace.yaml there.
  }
  if (!root) return null
  return listed
    .filter((pattern): pattern is string => typeof pattern === 'string')
    .map((pattern) => pattern.trim().replace(/^(['"])(.*)\1$/, '$2'))
    .flatMap(written)
}

/**
 * Whether a workspace's patterns list `member` (a path from its root, with forward slashes).
 * The last pattern to match decides, so that `!apps/old` after `apps/*` takes one out.
 */
function lists(patterns: readonly string[], member: string): boolean {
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
 * The folders a site's packages are installed in: its own, and the first workspace root above
 * it, where that root lists the site as a member (there its package manager installs for it).
 * A mark alone (a `workspaces` key, a pnpm-workspace.yaml) says nothing of this site, and no
 * folder above the first root is looked in.
 */
export function installFolders(root: string): string[] {
  const site = resolve(root)
  for (let folder = dirname(site); ; folder = dirname(folder)) {
    const members = membersOf(folder)
    if (members) {
      const listed = lists(members, relative(folder, site).split(sep).join('/'))
      return listed ? [site, folder] : [site]
    }
    if (dirname(folder) === folder) return [site]
  }
}

/**
 * The folder whose `node_modules` holds the site's command, as the site's launcher finds it
 * (`launcher/cms.mjs`, which this follows to the letter): the site's own, or its workspace's.
 * `null` where the command isn't installed.
 */
export function installFolder(root: string): string | null {
  return installFolders(root).find((folder) => existsSync(join(folder, COMMAND_FILE))) ?? null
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
 * The file a `node_modules/.bin` entry starts, as the disk names it; `null` where there is no
 * entry, `''` where there is one and it can't be told where it leads. npm, Yarn and Bun
 * write a link. pnpm writes a small script that names the file after `$basedir`: what it
 * executes is followed, never guessed from words that stand anywhere in its text.
 */
async function startedBy(link: string): Promise<string | null> {
  const entry = await lstat(link).catch(() => null)
  if (!entry) return null
  if (entry.isSymbolicLink()) return (await realpath(link).catch(() => null)) ?? ''
  const text = entry.size <= 16 * 1024 ? await readFile(link, 'utf8').catch(() => '') : ''
  for (const [, path] of text.matchAll(/"\$basedir[\\/]([^"\n]{1,400})"/g)) {
    // The first of them is `node` itself, where the script brings one.
    if (/(^|[\\/])node(\.exe)?$/.test(path!)) continue
    const file = join(dirname(link), ...path!.split(/[\\/]/))
    return (await realpath(file).catch(() => null)) ?? ''
  }
  return ''
}

/**
 * The names `otw-cms` and `cms` that, typed in the site's folder, don't start the site's own
 * command: each as a runner finds it, in the site's own `node_modules/.bin` first and then in
 * the workspace's. A package manager gives a name to the package that declared it last, a
 * dependency of a dependency included, so adding a package can take the name a person types.
 * It can't be prevented from here; it can be seen, and is said at every `generate`.
 */
export async function takenNames(root: string): Promise<TakenName[]> {
  const folder = installFolder(root)
  if (!folder) return []
  const own = await realpath(join(folder, COMMAND_FILE)).catch(() => null)
  const places = [...new Set([resolve(root), folder])]
  const taken: TakenName[] = []
  for (const name of ['otw-cms', 'cms'] as const) {
    for (const place of places) {
      const started = await startedBy(join(place, 'node_modules', '.bin', name))
      if (started === null) continue
      if (started !== own) {
        taken.push({ name, holder: started === '' ? 'another package' : holderOf(started) })
      }
      break
    }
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
      ? `cms: in this site’s node_modules/.bin the name otw-cms now belongs to ${printable(holder, 80)}, not to ${COMMAND_PACKAGE}: \`${CMS_TYPED} …\` here runs that package, with the site’s database address and secret. A package manager gives a name to the package that declared it last. Start the command as \`${CMS_WRITTEN} …\`, and remove ${printable(holder, 80)} if you don’t know why it declares that name. With npm, installing again from the lockfile (npm ci) gives the name back; with pnpm, Yarn and Bun it stays with a package the site depends on for as long as that package is there.`
      : `cms: in this site’s node_modules/.bin the name cms belongs to ${printable(holder, 80)}, not to ${COMMAND_PACKAGE}: a script or a line that starts cms by its name runs that package. Start the command as \`${CMS_WRITTEN} …\`.`,
  )
}
