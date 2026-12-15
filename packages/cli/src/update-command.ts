import type { Brand } from '@otwdesign/core'
import { CMS_WRITTEN } from './launcher.ts'
import {
  checkSite,
  CMS_TYPED,
  launcherState,
  lookedIn,
  namedStartsReport,
  ownLauncherReport,
  takenNames,
  takenNamesReport,
} from './site-check.ts'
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
  /** Writes package.json (and cms.config.json), and says what it put right beside. */
  writeChanges(root: string, changes: UpdatePlan['changes']): Promise<Written>
  /** What those files hold now, as a way to put them back, at once. */
  remember(root: string): Promise<() => void>
  packageManager(root: string): Promise<PackageManager>
  /** Installs; ended when `signal` says so. */
  install(root: string, manager: PackageManager, signal: AbortSignal): Promise<void>
  /**
   * Has `stopped` called if the command is told to end (Ctrl-C, a time limit) while it
   * installs, and ends the command after it; returns how to stop watching.
   */
  onInterrupt(stopped: () => void): () => void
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
 * Says where the site still starts `cms` by a name, which names in its `node_modules/.bin`
 * another package holds, and whether its `cms.mjs` is not the launcher. With `always`, also
 * when it found nothing, with where it looked: an owner who asked is told what "nothing" covers.
 */
export async function sayNamedStarts(
  root: string,
  log: (line: string) => void,
  always = false,
): Promise<void> {
  const check = await checkSite(root)
  for (const line of namedStartsReport(check)) log(line)
  if (always && check.found.length === 0) {
    log('cms: found no line that starts the cms command by its name.')
    log(lookedIn(check))
  }
  for (const line of takenNamesReport(await takenNames(root))) log(line)
  for (const line of ownLauncherReport(await launcherState(root))) log(line)
}

/**
 * Installs after the site's files were written, and puts them back if the install fails or
 * the command is told to end while it runs. Left as written, the files would say the change
 * was made: the next run would find nothing to do, and a server would refuse a lockfile that
 * no longer matches them.
 */
async function installOrPutBack(
  root: string,
  manager: PackageManager,
  putBack: () => void,
  io: UpdateIo,
): Promise<void> {
  io.log(`cms: installing with ${manager}`)
  const ending = new AbortController()
  const unwatch = io.onInterrupt(() => {
    // The install first, so that it writes nothing more after the files are back.
    ending.abort()
    putBack()
    io.log('cms: stopped while installing, so the site’s files were put back as they were.')
  })
  try {
    await io.install(root, manager, ending.signal)
  } catch (error) {
    putBack()
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\ncms: the install failed, so the site’s files were put back as they were. Run the same command again once ${manager} install works.`,
      { cause: error },
    )
  } finally {
    unwatch()
  }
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
    // What an update would also put right, and what it would leave to the owner.
    await sayNamedStarts(root, io.log, true)
    return
  }
  const newer = plan.changes.length > 0
  if (newer && plan.blockers.length > 0 && !flags.force) {
    throw new Error('Not updating; see above. Run with --force to update anyway.')
  }
  if (flags.commit && !(await io.cleanTree(root))) {
    throw new Error('Commit or stash your changes first, so the update is a commit of its own')
  }

  const putBack = await io.remember(root)
  const repairs = await io.writeChanges(root, plan.changes)
  for (const line of repairsSaid(repairs)) io.log(`cms: ${line}`)
  const repaired = repairs.commandMoved || repairs.scripts.length > 0
  if (!newer && !repaired) {
    io.log('cms: nothing to update')
    await sayNamedStarts(root, io.log)
    return
  }
  const manager = await io.packageManager(root)
  // A package that moved is in the lockfile as a development dependency until an install.
  if (newer || repairs.commandMoved) await installOrPutBack(root, manager, putBack, io)
  if (newer) await io.generateInstalled(root)
  else await sayNamedStarts(root, io.log)

  const target = plan.core?.to
  if (flags.commit) {
    const branch = `cms-update-${target ?? (newer ? 'plugins' : 'command')}-${io.now().toString(36)}`
    await io.commit(
      root,
      branch,
      newer
        ? updateCommitMessage(brand, target)
        : 'Start the cms command through the site’s own file',
    )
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
  io.log(
    io.migratesAtDeploy(root)
      ? `cms: updated. Run \`${CMS_TYPED} migrate\` when you deploy, then \`${manager} run build\` and restart.`
      : `cms: updated. Stop the site, run \`${CMS_TYPED} migrate\` (it backs up first), then \`${manager} run build\` and start it again. Without that, migrations run when the site starts, with no backup.`,
  )
}

/**
 * Adds a plugin's package to the site, or takes one off: the site's files, the install, and
 * the new install's own `generate`, which writes the plugin's route files and says which
 * names in `node_modules/.bin` the package just added, or one it brought with it, has taken.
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
    throw new Error('Commit or stash your changes first, so this is a commit of its own')
  }

  const putBack = await io.remember(root)
  for (const line of repairsSaid(await io.writeChanges(root, plan.changes))) io.log(`cms: ${line}`)
  const manager = await io.packageManager(root)
  await installOrPutBack(root, manager, putBack, io)
  await io.generateInstalled(root)

  if (flags.commit) {
    const slug = change.name.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    const branch = `cms-plugin-${action}-${slug}-${io.now().toString(36)}`
    await io.commit(
      root,
      branch,
      action === 'add' ? `Add ${change.name} ${change.to}` : `Remove ${change.name}`,
    )
    io.log(`cms: committed on ${branch}. Push it and open a pull request; your host builds it.`)
    return
  }
  io.log(
    action === 'add'
      ? `cms: added ${change.name} ${change.to}. Run \`${manager} run build\` and restart, then activate it on the Plugins screen.`
      : `cms: removed ${change.name}. Run \`${manager} run build\` and restart.`,
  )
}
