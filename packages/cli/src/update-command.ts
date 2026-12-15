import type { Brand } from '@otwdesign/core'
import { CMS_WRITTEN } from './launcher.ts'
import {
  checkSite,
  CMS_TYPED,
  lookedIn,
  namedStartsReport,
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
 * What `cms update` does once it knows what is newer: the part that writes, installs and says
 * what it did. Apart from `main.ts`, with everything it touches handed in, so that each line
 * an owner is told and each step that keeps a site whole has a test.
 */

export interface UpdateFlags {
  /** `--check`: say what would change, and change nothing. */
  check: boolean
  /** `--force`: update even where a plugin would be switched off. */
  force: boolean
  /** `--commit`: put the update on a branch of its own. */
  commit: boolean
}

/** What the command touches outside itself. */
export interface UpdateIo {
  log(line: string): void
  /** Writes package.json (and cms.config.json), and says what it put right beside. */
  writeChanges(root: string, changes: UpdatePlan['changes']): Promise<Written>
  /** What those files hold now, as a way to put them back. */
  remember(root: string): Promise<() => Promise<void>>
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
 * Says where the site still starts `cms` by a name, and which names in its
 * `node_modules/.bin` another package holds. With `always`, also when it found nothing, with
 * where it looked: an owner who asked is told what "nothing" covers.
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
  if (newer || repairs.commandMoved) {
    io.log(`cms: installing with ${manager}`)
    try {
      await io.install(root, manager)
    } catch (error) {
      // Left as written, the files would say the update was made: the next run would find
      // nothing to do, and a server would refuse a lockfile that no longer matches them.
      await putBack()
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\ncms: the install failed, so package.json was put back as it was. Run the same command again once ${manager} install works.`,
        { cause: error },
      )
    }
  }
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
