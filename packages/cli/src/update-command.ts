import type { Brand } from '@otwdesign/core'
import { CMS_WRITTEN } from './launcher.ts'
import { findMentions, launcherState, mentionsReport, ownLauncherReport } from './site-check.ts'
import {
  repairsSaid,
  updateCommitMessage,
  type Owed,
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
  /** Notes that an install is owed for what is about to be written. */
  owe(root: string, owed: Owed): Promise<void>
  /** What an earlier run left owed, or `null`. */
  owed(root: string): Promise<Owed | null>
  /** An install finished: nothing is owed. */
  settle(root: string): Promise<void>
  packageManager(root: string): Promise<PackageManager>
  install(root: string, manager: PackageManager): Promise<void>
  /** Runs the installed command's `generate`: the new version's, after an install. */
  generateInstalled(root: string): Promise<void>
  /** Whether git has nothing uncommitted there. */
  cleanTree(root: string): Promise<boolean>
  /**
   * The update's own files that differ from the last commit, as `git add` takes them from the
   * site: package.json, the lockfile, cms.config.json and the files `cms generate` keeps,
   * those it deleted included. For the commit an owner makes by hand.
   */
  changed(root: string): Promise<string[]>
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

/**
 * Installs for what was written. The site's files are not put back if it fails or is
 * stopped: what was installed by then can't be. They stay as written, the note stays, and the
 * next run finishes the install before anything else (`finishOwedInstall()`). The note is
 * settled by the run, after its last step: never here, where a run cut after its install
 * would owe nothing of its generate, its commit and its last words (round eight's m4,
 * finding 3).
 */
async function installWritten(root: string, manager: PackageManager, io: UpdateIo): Promise<void> {
  io.log(`cms: installing with ${manager}`)
  try {
    await io.install(root, manager)
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\ncms: package.json has the change, and the install for it did not finish: what is installed does not match the site’s files yet. Put right what stopped ${manager} install, then run the same command again: it finishes the install first.`,
      { cause: error },
    )
  }
}

/**
 * Finishes what an earlier run started and did not finish (its install failed, or it was
 * stopped: Ctrl-C, a time limit, a closed terminal): the install, the new install's
 * `generate`, and the plugin listed. It says what that run was, and its last words. Then the
 * command typed now stops, whatever it was, and asks for itself again: what it asks is never
 * guessed from what the earlier run did (round eight's m4, findings 1 and 4). Before anything
 * is planned, because a plan is made from what is installed. With `check`, which changes
 * nothing, it only says so. Returns what it finished, or `null`.
 */
export async function finishOwedInstall(
  root: string,
  io: UpdateIo,
  { check = false, typed = 'update' }: { check?: boolean; typed?: string } = {},
): Promise<Owed | null> {
  const owed = await io.owed(root)
  if (!owed) return null
  const manager = await io.packageManager(root)
  if (check) {
    io.log(
      `cms: an earlier ${describeOwed(owed)} wrote package.json and its install did not finish. \`${CMS_WRITTEN} update\` finishes it first, with ${manager} install; until then, what is installed does not match the site’s files.`,
    )
    return null
  }
  io.log(
    `cms: an earlier ${describeOwed(owed)} wrote package.json and its install did not finish. Finishing it first.`,
  )
  await installWritten(root, manager, io)
  if (owed.kind === 'add' && owed.plugin) {
    await io.writeConfig(root, [{ name: owed.plugin.name, from: '', to: owed.plugin.to }])
  }
  await io.generateInstalled(root)
  // Never committed here: the tree may hold what the owner changed since the first run (a
  // registry token in .npmrc, work in progress), and this run never asked it to be clean.
  // The files to commit are named by path, those deleted included; none where the earlier
  // run's commit was made before it was cut.
  const paths = owed.commit ? await io.changed(root) : []
  await io.settle(root)
  if (paths.length > 0) {
    io.log(
      `cms: the earlier run had --commit, and this one commits nothing: the tree may hold your own changes since. Commit the update yourself: git add -A -- ${paths.map(shellWord).join(' ')}, then git commit. Don’t stash them: those files hold the update.`,
    )
  }
  io.log(finishedWords(owed, manager, io.migratesAtDeploy(root)))
  io.log(
    `cms: that finished the earlier run, and nothing else was done: run \`${CMS_WRITTEN} ${typed}\` again for what it asks.`,
  )
  return owed
}

/** A word as a POSIX shell takes it whole: quoted where it holds anything but the plainest. */
export function shellWord(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`
}

/** What an earlier run was, in words. */
function describeOwed(owed: Owed): string {
  if (owed.kind === 'update') return owed.core ? `update to ${owed.core}` : 'update'
  return `plugin ${owed.kind === 'add' ? 'add' : 'remove'}${owed.plugin ? ` of ${owed.plugin.name}` : ''}`
}

/** The last words of the run that was cut short: what is left to do now that it is done. */
function finishedWords(owed: Owed, manager: PackageManager, atDeploy: boolean): string {
  if (owed.kind === 'add') {
    return `cms: added ${owed.plugin?.name ?? 'the plugin'}. Run \`${manager} run build\` and restart, then activate it on the Plugins screen.`
  }
  if (owed.kind === 'remove') {
    return `cms: removed ${owed.plugin?.name ?? 'the plugin'}. Run \`${manager} run build\` and restart.`
  }
  return updatedWords(manager, atDeploy)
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

  // Owed before the first byte is written: a run that is killed between the two is finished
  // by the next.
  await io.owe(root, {
    kind: 'update',
    ...(plan.core ? { core: plan.core.to } : {}),
    commit: flags.commit,
  })
  const repairs = await io.writeManifest(root, plan.changes)
  for (const line of repairsSaid(repairs)) io.log(`cms: ${line}`)
  const repaired = repairs.commandMoved || repairs.scripts.length > 0
  if (!newer && !repaired) {
    await io.settle(root)
    io.log('cms: nothing to update')
    await sayMentions(root, io.log, false)
    return
  }
  const manager = await io.packageManager(root)
  // A package that moved is in the lockfile as a development dependency until an install.
  if (newer || repairs.commandMoved) await installWritten(root, manager, io)
  if (newer) await io.generateInstalled(root)

  const target = plan.core?.to
  const branch = flags.commit
    ? `cms-update-${target ?? (newer ? 'plugins' : 'command')}-${io.now().toString(36)}`
    : null
  if (branch) {
    await io.commit(
      root,
      branch,
      newer
        ? updateCommitMessage(brand, target)
        : 'Start the cms command through the site’s own file',
    )
  }
  // The run's last step is done: only its words are left.
  await io.settle(root)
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
  io.log(updatedWords(manager, io.migratesAtDeploy(root)))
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

  await io.owe(root, {
    kind: action,
    plugin: { name: change.name, to: change.to },
    commit: flags.commit,
  })
  if (action === 'remove') await io.writeConfig(root, plan.changes)
  for (const line of repairsSaid(await io.writeManifest(root, plan.changes))) io.log(`cms: ${line}`)
  const manager = await io.packageManager(root)
  await installWritten(root, manager, io)
  if (action === 'add') await io.writeConfig(root, plan.changes)
  await io.generateInstalled(root)

  if (flags.commit) {
    const slug = change.name.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    const branch = `cms-plugin-${action}-${slug}-${io.now().toString(36)}`
    await io.commit(
      root,
      branch,
      action === 'add' ? `Add ${change.name} ${change.to}` : `Remove ${change.name}`,
    )
    await io.settle(root)
    io.log(`cms: committed on ${branch}. Push it and open a pull request; your host builds it.`)
    return
  }
  await io.settle(root)
  io.log(
    action === 'add'
      ? `cms: added ${change.name} ${change.to}. Run \`${manager} run build\` and restart, then activate it on the Plugins screen.`
      : `cms: removed ${change.name}. Run \`${manager} run build\` and restart.`,
  )
}
