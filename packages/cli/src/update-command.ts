import { isPackageName, type Brand } from '@otwdesign/core'
import semver from 'semver'
import { CMS_WRITTEN } from './launcher.ts'
import { findMentions, launcherState, mentionsReport, ownLauncherReport } from './site-check.ts'
import {
  repairsSaid,
  updateCommitMessage,
  type PackageManager,
  type UpdatePlan,
  type Written,
} from './update.ts'

/*
 * What `cms update` and `cms plugin add` do once they know what changes: the part that
 * writes, installs and says what it did. Apart from `main.ts`, with everything it touches
 * handed in, so that each line an owner is told and each step that keeps a site whole has a
 * test.
 */

export interface UpdateFlags {
  /** `--check`: say what would change, and change nothing. */
  check: boolean
  /** `--force`: update even where a plugin would be switched off. */
  force: boolean
  /** `--commit`: put the update on a branch of its own. */
  commit: boolean
}

/** What the commands touch outside themselves. */
export interface UpdateIo {
  log(line: string): void
  /** Writes package.json, and says what it put right beside. */
  writeManifest(root: string, changes: UpdatePlan['changes']): Promise<Written>
  /** Lists a plugin that was added in cms.config.json, and takes off one that was removed. */
  writeConfig(root: string, changes: UpdatePlan['changes']): Promise<void>
  /**
   * The run that is changing the site's files now, or `null` once it is done: what a signal
   * that stops it has it say (`sayStopped()`).
   */
  running(progress: RunProgress | null): void
  /** What package.json asks for that isn't installed: an install that didn't finish. */
  behind(root: string): Promise<InstallBehind[]>
  packageManager(root: string): Promise<PackageManager>
  install(root: string, manager: PackageManager): Promise<void>
  /** Runs the installed command's `generate`: the new version's, after an install. */
  generateInstalled(root: string): Promise<void>
  /** Whether git has nothing uncommitted there. */
  cleanTree(root: string): Promise<boolean>
  commit(root: string, branch: string, message: string): Promise<void>
  /** Whether migrations run at deploy (`CMS_MIGRATIONS=deploy`) and not when the site starts. */
  migratesAtDeploy(root: string): boolean
  now(): number
}

/**
 * The lines of the site's files that hold the command's name, for the owner to judge, and
 * whether the site's `cms.mjs` is not the launcher. In full where the owner asked (`--check`)
 * or this run rewrote the site's scripts, which is when the other files want reading; on
 * any other update one line says how many there are and how to see them, and a site with
 * none is told nothing. Nothing is decided by what it finds.
 */
export async function sayMentions(
  root: string,
  log: (line: string) => void,
  full: boolean,
): Promise<void> {
  const launcher = await launcherState(root)
  const found = await findMentions(root)
  if (full) {
    for (const line of mentionsReport(found, launcher !== 'theirs')) log(line)
  } else if (found.found.length > 0) {
    const count = found.found.length
    log(
      `cms: ${count} ${count === 1 ? 'line' : 'lines'} of this site’s files ${count === 1 ? 'holds' : 'hold'} the word cms by itself, and may start the command by its name. \`${CMS_WRITTEN} update --check\` shows ${count === 1 ? 'it' : 'them'}.`,
    )
  }
  for (const line of ownLauncherReport(launcher)) log(line)
}

/** A package of package.json's that the version installed doesn't satisfy, or none is. */
export interface InstallBehind {
  name: string
  spec: string
  installed: string | null
}

/** A step of a run that changes the site's files, in the order a run does them. */
type Step = 'unlist' | 'manifest' | 'install' | 'list' | 'generate' | 'commit'

/** Each manager's command that takes a package off package.json and installs. */
const REMOVE: Record<PackageManager, string> = {
  npm: 'npm uninstall',
  pnpm: 'pnpm remove',
  yarn: 'yarn remove',
  bun: 'bun remove',
}

/** The file each step writes, where it writes one, for a write that may have been cut. */
const WRITES: Partial<Record<Step, string>> = {
  unlist: 'cms.config.json',
  manifest: 'package.json',
  list: 'cms.config.json',
}

/** What a run that changes the site's files is, for what it says where it stops. */
interface RunShape {
  kind: 'update' | 'add' | 'remove'
  manager: PackageManager
  /** The plugin added or removed; `null` where its name isn't one npm takes (it isn't said). */
  plugin: string | null
  /** The branch `--commit` puts the run on, or `null` without it. */
  branch: string | null
  /** An update that installs a newer version: its last words are the migrate step's. */
  newer: boolean
  atDeploy: boolean
}

/**
 * What a run that changes the site's files has done so far, and what is left of it as a
 * person does it in the site's folder, with the run's own last words: said where it stops, an
 * install that fails or a signal, from the run's own plan. Never from a note another run reads:
 * five rounds of one failed, finished on its word or named back as advice (round ten's o4).
 * Only what was checked goes into the words: the manager, a package name npm takes, a branch
 * made of a version or a slug. Never the commit's message, which is made of the brand.
 */
export class RunProgress {
  readonly #shape: RunShape
  #steps: Step[]
  readonly #done = new Set<Step>()
  #doing: Step | null = null

  constructor(shape: RunShape, steps: Step[]) {
    this.#shape = shape
    this.#steps = steps
  }

  /** The steps the run is to do, where they are known only once its first is done. */
  plan(steps: Step[]): void {
    this.#steps = steps
  }

  /** Does a step, noting it as started, then as done once it is. */
  async step<T>(step: Step, work: () => Promise<T>): Promise<T> {
    this.#doing = step
    const done = await work()
    this.#done.add(step)
    this.#doing = null
    return done
  }

  /**
   * What the run says where it stops: why, then what is left of it, in the site's folder.
   * `failed`: an error stopped it, which is to be put right first (an install that failed
   * fails again as it was).
   */
  left(why: string, failed = false): string {
    const say = (what: string) => `cms: ${why}. ${what}`
    if (this.#done.size === 0 && this.#doing === null) {
      return say('Nothing of the site’s files was changed: run it again.')
    }
    const steps: string[] = []
    const cut = this.#doing ? WRITES[this.#doing] : undefined
    if (cut) {
      steps.push(
        `if ${cut} isn’t whole, put it back as it was (\`git checkout -- ${cut}\`, where git keeps it)`,
      )
    }
    if (this.#done.size === 0) {
      // Its first write was cut: nothing of the run's is done, and the run is what is left.
      steps.push('run it again')
    } else {
      for (const step of this.#steps) {
        const words = this.#done.has(step) ? null : this.#byHand(step)
        if (words) steps.push(words)
      }
      const last = this.#lastWords()
      if (last) steps.push(last)
    }
    const where = failed
      ? 'Put right what stopped it; what is left of it then, in the site’s folder'
      : 'What is left of it, in the site’s folder'
    return say(
      steps.length > 0 ? `${where}: ${steps.join(', then ')}.` : 'Nothing is left of it to do.',
    )
  }

  /** A step as a person does it in the site's folder, or `null` where another step covers it. */
  #byHand(step: Step): string | null {
    const { kind, manager, plugin, branch } = this.#shape
    switch (step) {
      case 'unlist':
        return `take ${plugin ? `"${plugin}"` : 'the plugin'} off the plugins list in cms.config.json`
      case 'manifest':
        // Only a removal has a step before it: its package goes off package.json and the
        // install in one command.
        return plugin
          ? `\`${REMOVE[manager]} ${plugin}\``
          : `take the plugin’s package off with \`${REMOVE[manager]}\``
      case 'install':
        return kind === 'remove' && !this.#done.has('manifest') ? null : `\`${manager} install\``
      case 'list':
        return `add ${plugin ? `"${plugin}"` : 'the plugin'} to the plugins list in cms.config.json`
      case 'generate':
        return `\`${CMS_WRITTEN} generate\``
      case 'commit': {
        if (!branch) return null
        const files =
          kind === 'update'
            ? 'package.json and the lockfile'
            : 'package.json, the lockfile and cms.config.json'
        return `put ${files} and the files cms generate keeps on a branch of their own and commit them (\`git switch -c ${branch}\`, \`git add -A\`, \`git commit\`)`
      }
    }
  }

  /** The run's own last words, as a step: what it would have said on finishing. */
  #lastWords(): string | null {
    const { kind, manager, branch, newer, atDeploy } = this.#shape
    if (branch) {
      return kind === 'update' && newer
        ? `push the branch and open a pull request; your host builds it, and runs \`${CMS_WRITTEN} migrate\` if you deploy with CMS_MIGRATIONS=deploy`
        : 'push the branch and open a pull request'
    }
    if (kind === 'update') {
      if (!newer) return null
      return atDeploy
        ? `run \`${CMS_WRITTEN} migrate\` when you deploy, then \`${manager} run build\` and restart`
        : `stop the site, run \`${CMS_WRITTEN} migrate\` (it backs up first), then \`${manager} run build\` and start it again (without that, migrations run when the site starts, with no backup)`
    }
    return kind === 'add'
      ? `\`${manager} run build\` and restart, then activate it on the Plugins screen`
      : `\`${manager} run build\` and restart`
  }
}

/** The exit code each signal a run says it stopped by ends it with, as a shell's would. */
export const STOP_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const

/**
 * What a run that is changing the site's files says where a signal stops it (Ctrl-C, a time
 * limit, a closed terminal), and the code it ends with. A terminal that is gone can't be
 * written to: that is no reason not to end.
 */
export function sayStopped(
  progress: RunProgress | null,
  signal: keyof typeof STOP_CODES,
  write: (line: string) => void,
): number {
  if (progress) {
    try {
      write(progress.left(`stopped by ${signal} before its last step`))
    } catch {
      // Nowhere left to say it.
    }
  }
  return STOP_CODES[signal]
}

/**
 * Does the steps that change the site's files, saying what is left of them wherever they
 * stop: an error is thrown again with the run's own remaining steps after its message.
 */
async function changing(
  progress: RunProgress,
  io: UpdateIo,
  work: () => Promise<void>,
): Promise<void> {
  io.running(progress)
  try {
    await work()
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error)
    throw new Error(`${said}\n${progress.left('this run stopped before its last step', true)}`, {
      cause: error,
    })
  } finally {
    io.running(null)
  }
}

/** The branch `--commit` puts an update on: made of a version only where it is one. */
function updateBranch(target: string | undefined, newer: boolean, now: number): string {
  const what = target && semver.valid(target) ? target : newer ? 'plugins' : 'command'
  return `cms-update-${what}-${now.toString(36)}`
}

/** What a site is told once an update is installed. */
function updatedWords(manager: PackageManager, atDeploy: boolean): string {
  return atDeploy
    ? `cms: updated. Run \`${CMS_WRITTEN} migrate\` when you deploy, then \`${manager} run build\` and restart.`
    : `cms: updated. Stop the site, run \`${CMS_WRITTEN} migrate\` (it backs up first), then \`${manager} run build\` and start it again. Without that, migrations run when the site starts, with no backup.`
}

/**
 * Applies a plan to the site at `root`. With nothing newer to install there may still be
 * something to put right: a site made before 1.26.0 starts the command by its name, and the
 * update that brought this version in was run by the version before, which knew nothing of it.
 */
export async function applyUpdate(
  root: string,
  plan: UpdatePlan,
  brand: Brand,
  flags: UpdateFlags,
  io: UpdateIo,
): Promise<void> {
  if (flags.check) {
    // What a run cut outright (a hard kill, a lost machine) leaves, read from the files
    // themselves: package.json asks for what isn't installed.
    const behind = await io.behind(root)
    if (behind.length > 0) {
      const manager = await io.packageManager(root)
      for (const { name, spec, installed } of behind) {
        io.log(
          `cms: package.json asks for ${name} ${spec}, and ${installed ?? 'nothing'} is installed: an install didn’t finish. Run \`${manager} install\` in the site’s folder.`,
        )
      }
    }
    await sayMentions(root, io.log, true)
    return
  }
  const newer = plan.changes.length > 0
  if (newer && plan.blockers.length > 0 && !flags.force) {
    throw new Error('Not updating; see above. Run with --force to update anyway.')
  }
  if (flags.commit && !(await io.cleanTree(root))) {
    throw new Error(
      'Commit or stash your changes first, so the update is a commit of its own. If package.json and the lockfile hold an update this program installed, commit them yourself: stashing them loses the update.',
    )
  }

  const manager = await io.packageManager(root)
  const atDeploy = io.migratesAtDeploy(root)
  const target = plan.core?.to
  const branch = flags.commit ? updateBranch(target, newer, io.now()) : null
  const progress = new RunProgress(
    { kind: 'update', manager, plugin: null, branch, newer, atDeploy },
    ['manifest'],
  )
  let repairs: Written = { commandMoved: false, scripts: [] }
  let changed = false
  // The files are not put back where a step fails or the run is stopped: what the package
  // manager installed by then can't be. They stay as written, and the run says what is left.
  await changing(progress, io, async () => {
    repairs = await progress.step('manifest', () => io.writeManifest(root, plan.changes))
    for (const line of repairsSaid(repairs)) io.log(`cms: ${line}`)
    changed = newer || repairs.commandMoved || repairs.scripts.length > 0
    if (!changed) return
    // A package that moved is in the lockfile as a development dependency until an install.
    const installs = newer || repairs.commandMoved
    progress.plan([
      'manifest',
      ...(installs ? (['install'] as const) : []),
      ...(newer ? (['generate'] as const) : []),
      ...(branch ? (['commit'] as const) : []),
    ])
    if (installs) {
      io.log(`cms: installing with ${manager}`)
      await progress.step('install', () => io.install(root, manager))
    }
    if (newer) await progress.step('generate', () => io.generateInstalled(root))
    if (branch) {
      const message = newer
        ? updateCommitMessage(brand, target)
        : 'Start the cms command through the site’s own file'
      await progress.step('commit', () => io.commit(root, branch, message))
    }
  })
  if (!changed) {
    io.log('cms: nothing to update')
    await sayMentions(root, io.log, false)
    return
  }
  await sayMentions(root, io.log, repairs.scripts.length > 0)
  if (branch) {
    io.log(
      newer
        ? `cms: committed on ${branch}. Push it and open a pull request; your host builds it, and runs \`${CMS_WRITTEN} migrate\` if you deploy with CMS_MIGRATIONS=deploy.`
        : `cms: committed on ${branch}. Push it and open a pull request.`,
    )
    return
  }
  if (!newer) {
    io.log('cms: nothing newer to install; package.json was put right as said above.')
    return
  }
  io.log(updatedWords(manager, atDeploy))
}

/**
 * Adds a plugin's package to the site, or takes one off: the site's files, the install, and
 * the new install's own `generate`, which writes the plugin's route files.
 *
 * In an order that never leaves a plugin listed in cms.config.json while its package is not
 * installed, wherever an install fails or is stopped: Node looks for a listed plugin that is
 * missing in every folder above the site. Added, it is listed after the install; removed, it
 * is taken off the list before anything else.
 */
export async function applyPlugin(
  root: string,
  action: 'add' | 'remove',
  plan: UpdatePlan,
  flags: Pick<UpdateFlags, 'commit'>,
  io: UpdateIo,
): Promise<void> {
  for (const warning of plan.warnings) io.log(`cms: ${warning}`)
  if (plan.blockers.length > 0) throw new Error(plan.blockers.join(' '))
  const [change] = plan.changes
  if (!change) throw new Error(`Nothing to ${action}.`)
  if (flags.commit && !(await io.cleanTree(root))) {
    throw new Error(
      'Commit or stash your changes first, so this is a commit of its own. If package.json, the lockfile and cms.config.json hold a plugin this program added or removed, commit them yourself: stashing them loses it.',
    )
  }

  const manager = await io.packageManager(root)
  const slug = change.name.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const branch = flags.commit ? `cms-plugin-${action}-${slug}-${io.now().toString(36)}` : null
  const steps: Step[] =
    action === 'remove'
      ? ['unlist', 'manifest', 'install', 'generate']
      : ['manifest', 'install', 'list', 'generate']
  const progress = new RunProgress(
    {
      kind: action,
      manager,
      plugin: isPackageName(change.name) ? change.name : null,
      branch,
      newer: true,
      atDeploy: false,
    },
    branch ? [...steps, 'commit'] : steps,
  )
  await changing(progress, io, async () => {
    if (action === 'remove') await progress.step('unlist', () => io.writeConfig(root, plan.changes))
    const written = await progress.step('manifest', () => io.writeManifest(root, plan.changes))
    for (const line of repairsSaid(written)) io.log(`cms: ${line}`)
    io.log(`cms: installing with ${manager}`)
    await progress.step('install', () => io.install(root, manager))
    if (action === 'add') await progress.step('list', () => io.writeConfig(root, plan.changes))
    await progress.step('generate', () => io.generateInstalled(root))
    if (branch) {
      const message = action === 'add' ? `Add ${change.name} ${change.to}` : `Remove ${change.name}`
      await progress.step('commit', () => io.commit(root, branch, message))
    }
  })

  if (branch) {
    io.log(`cms: committed on ${branch}. Push it and open a pull request; your host builds it.`)
    return
  }
  io.log(
    action === 'add'
      ? `cms: added ${change.name} ${change.to}. Run \`${manager} run build\` and restart, then activate it on the Plugins screen.`
      : `cms: removed ${change.name}. Run \`${manager} run build\` and restart.`,
  )
}
