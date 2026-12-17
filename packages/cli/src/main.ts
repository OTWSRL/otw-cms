import { execFile, spawn } from 'node:child_process'
import { join, relative, resolve } from 'node:path'
import { lstat } from 'node:fs/promises'
import { readBounded, SITE_FILE_MAX } from './read-bounded.ts'
import { parseArgs, promisify } from 'node:util'
import type { Brand } from '@otwdesign/core'
import { displayPath, generate, readConfig } from './generate.ts'
import { CMS_WRITTEN, LAUNCHER_FILE } from './launcher.ts'
import { commandFile, ownLauncherReport, scriptsReport } from './site-check.ts'
import type { RunProgress, UpdateIo } from './update-command.ts'
import type { UpdatePlan } from './update.ts'

// What `generate` needs is all that loads with the program: every `dev` and `build` runs it.
// The other commands load what they need when they run, the CMS's own packages among it.

const USAGE = `Usage: node cms.mjs <command> [options]   (in the site's folder)

Don't start it as "npx cms" or "bunx cms": the package of that name on npm is someone else's,
and they run that one wherever this site's own isn't installed.

Commands:
  generate   Write the site module and the CMS's route files from cms.config.json
  migrate    Back up the database, then run pending migrations
               --dry-run     list them and change nothing
               --no-backup   when your host takes backups (most managed Postgres does)
  serve      Run the site from built releases, with updates from the admin (instead of next start)
               --port <n>       public port (default: PORT, or 3000)
               --hostname <h>   address to listen on (default: 0.0.0.0)
               --no-backup      with Postgres, when your host takes backups
  update [packages...]
             Update core and plugins to the newest compatible versions; name plugins (or
             "core") to update only those
               --check          report what would change, and change nothing
               --plugins-only   leave core where it is
               --major          allow a new major version of core
               --force          update even if a plugin would be switched off
               --commit         put the update on a new git branch, for hosts that build from git
  plugin add <package>
             Add a plugin from npm, in its newest version that works with the site's CMS: to
             package.json and cms.config.json. It starts inactive
  plugin remove <package>
             Take a plugin's package off the site. Delete its data in the admin first
               --commit         put the change on a new git branch, for hosts that build from git

Options:
  --root <dir>   The site's directory (default: the current directory)`

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    root: { type: 'string', default: '.' },
    help: { type: 'boolean', short: 'h' },
    'dry-run': { type: 'boolean', default: false },
    'no-backup': { type: 'boolean', default: false },
    check: { type: 'boolean', default: false },
    major: { type: 'boolean', default: false },
    'plugins-only': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    commit: { type: 'boolean', default: false },
    port: { type: 'string' },
    hostname: { type: 'string', default: '0.0.0.0' },
  },
})

const run = promisify(execFile)

async function runGenerate(root: string): Promise<void> {
  const { files } = await generate({ root })
  for (const { path, status } of files) {
    if (status === 'written') console.log(`cms: wrote ${displayPath(root, path)}`)
    if (status === 'removed') console.log(`cms: removed ${displayPath(root, path)}`)
    if (status === 'kept' && path === LAUNCHER_FILE) {
      for (const line of ownLauncherReport('theirs')) console.warn(line)
    } else if (status === 'kept') {
      // generate reads no file over a megabyte (as large as no file of its own is), so of
      // such a one it can't say what its first line holds (round ten's o4, finding 7).
      const large = await lstat(join(root, path)).then(
        (entry) => entry.size > SITE_FILE_MAX,
        () => false,
      )
      console.warn(
        large
          ? `cms: kept ${displayPath(root, path)}: it is over a megabyte, more than any file generate writes, so it is taken for yours and not read. Compare it with a new site from create-otw-cms after updating.`
          : `cms: kept ${displayPath(root, path)}: it has no "@generated" line, so it is yours. Compare it with a new site from create-otw-cms after updating.`,
      )
    } else if (status === 'outside') {
      console.warn(
        `cms: left ${displayPath(root, path)} alone: its folder leads outside the site (a link), and generate writes and removes nothing there. Make it a folder of the site's for generate to write the file.`,
      )
    } else if (status === 'not-a-file') {
      console.warn(
        `cms: left ${displayPath(root, path)} alone: it is a link, a folder or something else than a file, and generate writes through none of them (a link could lead outside the site). Delete it for generate to write the file, or put a file of your own there.`,
      )
    }
  }
  if (files.every(({ status }) => status === 'unchanged' || status === 'own')) {
    console.log('cms: up to date')
  }
  // Here, in `generate`, because every update, `dev` and `build` runs it: it is the first
  // moment the fixed program runs in a site made before it, and a note in a changelog reaches
  // nobody who only updated. One file, read by the letter: nothing else is looked at here.
  const manifest = await readBounded(join(root, 'package.json')).catch(() => '')
  const ours = !files.some(({ path, status }) => path === LAUNCHER_FILE && status === 'kept')
  for (const line of scriptsReport(manifest, ours)) console.log(line)
}

async function runMigrate(root: string): Promise<void> {
  const [{ consoleLogger }, { migrate }, { loadEnv, loadSite }] = await Promise.all([
    import('@otwdesign/core'),
    import('./migrate.ts'),
    import('./site.ts'),
  ])
  const env = loadEnv(root)
  const site = await loadSite(root)
  const result = await migrate({
    root,
    env,
    site,
    logger: { ...consoleLogger, info: () => {} },
    dryRun: values['dry-run'],
    backup: !values['no-backup'],
  })
  if ('pending' in result) {
    console.log(
      result.pending.length === 0
        ? 'cms: no pending migrations'
        : `cms: pending migrations:\n${result.pending.map((key) => `  ${key}`).join('\n')}`,
    )
    return
  }
  if (result.backup) {
    console.log(
      `cms: backed up the database to ${displayPath(root, relative(root, result.backup))}`,
    )
  }
  console.log(
    result.applied.length === 0
      ? 'cms: the database is up to date'
      : `cms: applied ${result.applied.length} migration(s):\n${result.applied.map((key) => `  ${key}`).join('\n')}`,
  )
}

const COMPATIBILITY: Record<UpdatePlan['plugins'][number]['compatible'], string> = {
  yes: 'works with this core',
  unknown: 'compatibility unknown: it does not say which core it supports',
  no: 'does not support this core',
}

function report(plan: UpdatePlan, brand: Brand): void {
  console.log(
    plan.core
      ? `${brand.name} ${plan.core.from} → ${plan.core.to}`
      : `${brand.name} stays where it is`,
  )
  if (plan.plugins.length > 0) {
    console.log('Plugins:')
    for (const plugin of plan.plugins) {
      const versions = plugin.to ? `${plugin.from} → ${plugin.to}` : plugin.from
      console.log(`  ${plugin.name} ${versions}: ${COMPATIBILITY[plugin.compatible]}`)
      if (plugin.note) console.log(`    ${plugin.latest} is out, but ${plugin.note}`)
    }
  }
  if (plan.linked.length > 0) {
    console.log(`Linked, so updated with your workspace instead: ${plan.linked.join(', ')}`)
  }
  for (const warning of plan.warnings) console.warn(`cms: ${warning}`)
  for (const blocker of plan.blockers) console.warn(`cms: ${blocker}`)
}

/**
 * Runs the newly installed CLI, so its route files and migrations are the new version's.
 * What it says goes straight to the terminal: nothing is collected that could be too much.
 */
async function runInstalledCli(root: string, args: string[]): Promise<void> {
  const command = await commandFile(root)
  await new Promise<void>((done, failed) => {
    spawn(process.execPath, [command, ...args, '--root', root], { cwd: root, stdio: 'inherit' })
      .on('error', failed)
      .on('close', (code, signal) =>
        code === 0
          ? done()
          : failed(new Error(`cms ${args.join(' ')} ended with ${signal ?? `exit code ${code}`}`)),
      )
  })
}

async function cleanTree(root: string): Promise<boolean> {
  const { stdout } = await run('git', ['status', '--porcelain'], { cwd: root })
  return stdout.trim() === ''
}

/** What the update and plugin commands touch: the real files, package manager and git. */
async function updateIo(): Promise<UpdateIo & { current(): RunProgress | null }> {
  const [update, { migrationModeFromEnv }, { loadEnv }] = await Promise.all([
    import('./update.ts'),
    import('@otwdesign/next/server'),
    import('./site.ts'),
  ])
  let running: RunProgress | null = null
  return {
    log: (line) => console.log(line),
    writeManifest: update.writeManifest,
    writeConfig: update.writeConfig,
    running: (progress) => {
      running = progress
    },
    current: () => running,
    behind: update.installBehind,
    packageManager: update.detectPackageManager,
    install: update.install,
    generateInstalled: (site) => runInstalledCli(site, ['generate']),
    cleanTree,
    commit: update.commitUpdate,
    migratesAtDeploy: (site) => migrationModeFromEnv(loadEnv(site)) === 'deploy',
    now: Date.now,
  }
}

/**
 * Has a signal that stops a run (Ctrl-C, a time limit, a closed terminal) say what is left of
 * the run first, where one is changing the site's files, and end with the shell's code for it.
 */
async function sayWhereStopped(io: { current(): RunProgress | null }): Promise<void> {
  const { sayStopped, STOP_CODES } = await import('./update-command.ts')
  for (const signal of Object.keys(STOP_CODES) as (keyof typeof STOP_CODES)[]) {
    process.once(signal, () => {
      process.exit(sayStopped(io.current(), signal, (line) => process.stderr.write(`${line}\n`)))
    })
  }
}

async function runUpdate(root: string, names: readonly string[]): Promise<void> {
  const [io, { applyUpdate }, { planSite }, { DEFAULT_BRAND }] = await Promise.all([
    updateIo(),
    import('./update-command.ts'),
    import('./update.ts'),
    import('@otwdesign/core'),
  ])
  await sayWhereStopped(io)
  const brand = (await readConfig(join(root, 'cms.config.json'))).brand ?? DEFAULT_BRAND
  const plan = await planSite(root, {
    major: values.major,
    pluginsOnly: values['plugins-only'],
    packages: names,
  })
  report(plan, brand)
  const flags = { check: values.check, force: values.force, commit: values.commit }
  await applyUpdate(root, plan, brand, flags, io)
}

/** `cms plugin add` and `cms plugin remove`: the site's files, the install, the route files. */
async function runPlugin(root: string, action: string | undefined, name: string | undefined) {
  if ((action !== 'add' && action !== 'remove') || !name) {
    throw new Error(
      `Use \`${CMS_WRITTEN} plugin add <package>\` or \`${CMS_WRITTEN} plugin remove <package>\`.`,
    )
  }
  const [io, { applyPlugin }, { planInstall, planRemove }] = await Promise.all([
    updateIo(),
    import('./update-command.ts'),
    import('./update.ts'),
  ])
  await sayWhereStopped(io)
  const plan = action === 'add' ? await planInstall(root, name) : await planRemove(root, name)
  await applyPlugin(root, action, plan, { commit: values.commit }, io)
}

async function main(): Promise<void> {
  const [command] = positionals
  if (values.help || !command) {
    console.log(USAGE)
    return
  }
  const root = resolve(values.root)
  // Relative paths in the environment (CMS_DATA_DIR) mean the site's directory, as under Next.js.
  process.chdir(root)
  if (command === 'generate') return runGenerate(root)
  if (command === 'migrate') return runMigrate(root)
  if (command === 'update') return runUpdate(root, positionals.slice(1))
  if (command === 'plugin') return runPlugin(root, positionals[1], positionals[2])
  if (command === 'serve') {
    const port = Number(values.port ?? process.env.PORT ?? 3000)
    if (!Number.isInteger(port) || port < 0 || port > 65535)
      throw new Error('--port must be a port number')
    const { serve } = await import('./serve/index.ts')
    return serve({
      root,
      port,
      hostname: values.hostname,
      backup: !values['no-backup'],
      // For tests; twelve hours otherwise, as WordPress checks twice a day.
      checkEveryMs: Number(process.env.CMS_UPDATE_CHECK_EVERY_MS) || undefined,
    })
  }
  throw new Error(`Unknown command "${command}"\n\n${USAGE}`)
}

main().catch((error: unknown) => {
  console.error(`cms: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
