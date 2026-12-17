import type {
  AutoUpdateMode,
  PackageChange,
  ReleaseRecord,
  UpdateCheck,
  UpdateJob,
  UpdateOverview,
  UpdateRequest,
} from '@otwdesign/core'
import { ADDRESS_RULES_SINCE, beforeAddressRules } from '@otwdesign/core'
import semver from 'semver'
import { CORE_PACKAGES, type UpdatePlan, type UpdateScope } from '../update.ts'
import { ControlError } from './control.ts'

export interface Release extends ReleaseRecord {
  /** Where it is built, under `.cms/releases`. */
  dir: string
}

/** A release as built, before the supervisor knows whether it will go live. */
export type BuiltRelease = Omit<Release, 'status' | 'reason'>

/**
 * What a build hands back: the release, and what the build put right or left for the owner,
 * for the update's last word. The notes aren't the release's to keep.
 */
export type Built = BuiltRelease & { notes?: string[] }

const withoutNotes = ({ notes: _notes, ...release }: Built): BuiltRelease => release

/** What `cms serve` remembers between restarts, in `.cms/state.json`. */
export interface ServeState {
  current: string | null
  releases: Release[]
  autoUpdate: AutoUpdateMode
  lastCheck: UpdateCheck | null
}

/** A running release: its port behind the proxy, and how to stop it. */
export interface RunningRelease {
  port: number
  stop(): Promise<void>
}

export type Log = (line: string) => void

/** Everything with a side effect, so the steps can be tested without building real sites. */
export interface SupervisorDeps {
  /** What an update would change, judged from what a release has installed. */
  plan(release: Release, scope: UpdateScope): Promise<UpdatePlan>
  /** What adding a plugin's package to a release would change. */
  planInstall(release: Release, packageName: string): Promise<UpdatePlan>
  /** What taking a plugin's package off a release would change. */
  planRemove(release: Release, packageName: string): Promise<UpdatePlan>
  /** Copies the site into a new release, applies `changes`, installs and builds it. */
  build(id: string, changes: readonly PackageChange[], log: Log): Promise<Built>
  /** Runs the release's own `cms migrate`, so its migrations are the ones that run. */
  migrate(release: BuiltRelease, log: Log): Promise<void>
  /** Copies the embedded database aside; `null` with Postgres, where `cms migrate` dumps it. */
  backup(): Promise<string | null>
  restore(backup: string): Promise<void>
  /** Resolves once the release answers; rejects (and stops it) if it doesn't. */
  start(release: BuiltRelease, log: Log): Promise<RunningRelease>
  /**
   * Copies the update back to the site: package.json, lockfile, managed route files. Returns
   * what it left to the administrator, in words, for the job's last word.
   */
  writeBack(
    release: BuiltRelease,
    changes: readonly PackageChange[],
  ): Promise<readonly string[] | void>
  remove(release: BuiltRelease): Promise<void>
  save(state: ServeState): Promise<void>
  /** A line in `cms serve`'s own log, which outlives a job and the screen that shows it. */
  output(line: string): void
  now(): Date
}

export interface SupervisorOptions {
  /** The embedded database belongs to one process: releases can't overlap. */
  database: 'embedded' | 'postgres'
  /** Releases kept for rollback, the live one included. */
  keep?: number
  /**
   * The version of `cms serve` that is running: this program. An update builds a new release
   * and switches to it, and can't replace the program that did so; when a release's own
   * command is another version, the administrator is told what to do about it.
   */
  ownVersion?: string
}

const LOG_LINES = 200
/** Failed updates kept as records, for the Updates screen. */
const FAILED_KEPT = 5

class JobRun {
  readonly job: UpdateJob

  constructor(kind: UpdateJob['kind'], steps: readonly string[], now: Date) {
    this.job = {
      id: `${kind}-${now.getTime().toString(36)}`,
      kind,
      status: 'running',
      startedAt: now.toISOString(),
      steps: steps.map((name) => ({ name, status: 'pending' })),
      log: [],
    }
  }

  readonly log: Log = (line) => {
    this.job.log.push(...line.split('\n').filter(Boolean))
    if (this.job.log.length > LOG_LINES) this.job.log.splice(0, this.job.log.length - LOG_LINES)
  }

  async step<T>(name: string, work: () => Promise<T>): Promise<T> {
    const step = this.job.steps.find((each) => each.name === name)!
    step.status = 'running'
    this.log(`== ${name}`)
    try {
      const result = await work()
      step.status = 'done'
      return result
    } catch (error) {
      step.status = 'failed'
      this.log(error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  finish(status: 'succeeded' | 'failed', summary: string, now: Date): void {
    for (const step of this.job.steps) if (step.status === 'pending') step.status = 'skipped'
    this.job.status = status
    this.job.summary = summary
    this.job.finishedAt = now.toISOString()
  }
}

const UPDATE_STEPS = [
  'Check versions',
  'Build the new release',
  'Back up and migrate',
  'Start the new release',
  'Switch',
  'Finish',
] as const

function describeChanges(changes: readonly PackageChange[]): string {
  return changes
    .map((change) =>
      change.from === ''
        ? `${change.name} ${change.to} added`
        : change.to === ''
          ? `${change.name} removed`
          : `${change.name} ${change.from} → ${change.to}`,
    )
    .join(', ')
}

/** What a job that builds and switches to a new release says, by what it's for. */
interface Wording {
  /** The plan changes nothing. */
  unchanged: string
  refused(blockers: readonly string[]): string
  done(changes: readonly PackageChange[]): string
}

const UPDATE_WORDING: Wording = {
  unchanged: 'Already up to date.',
  refused: (blockers) => `Not updated: ${blockers.join(' ')}`,
  done: (changes) => `Updated: ${describeChanges(changes)}.`,
}

/**
 * What to tell an administrator when the release now live has a newer version of the command
 * than the `cms serve` that is running it: `cms serve` is the site's own install, which an
 * update from the admin doesn't touch, so its own part of that version (its proxy, its update
 * steps) isn't running until someone installs and starts it again.
 */
export function staleServe(
  ownVersion: string | undefined,
  versions: Readonly<Record<string, string>>,
): string | null {
  const released = versions['@otwdesign/cli']
  // Only a newer release: after a Roll back the release is the older one, and installing in
  // the site's folder would put an older cms serve back in front of it.
  if (!ownVersion || !released || !semver.valid(released) || !semver.valid(ownVersion)) return null
  if (!semver.gt(released, ownVersion)) return null
  return `cms serve itself is still version ${ownVersion}: on the server, install in the site’s folder (npm install, or your package manager’s) and start cms serve again, so that its own part of ${released} runs too.`
}

/** What an administrator and the log are told while such a release answers. */
export const OLDER_RELEASE_NOTE = `This release is from before ${ADDRESS_RULES_SINCE} and has none of its rules for visitors’ addresses. So cms serve names it only visitors that connect from the internet themselves: behind a proxy of yours every visitor is counted as one and they share each rate limit, and an API key whose list names particular addresses is refused (one whose list takes in every address, such as ::/0, opens for everyone, as it always did). Update the site again to end that.`

/**
 * Why a Roll back to a release from before 1.26.0 is refused. No way of starting it is offered:
 * started outside cms serve, a release loses what cms serve gives it (the database's folder, the
 * address it listens on, the rules for visitors' addresses), and the one printed until round ten
 * opened an empty site's set-up form to anyone (o3, finding 1). Shown as a notice, which is cut
 * at 300 characters.
 */
function olderRefused(target: Release): string {
  return `The release from ${target.createdAt.slice(0, 16).replace('T', ' ')} is from before ${ADDRESS_RULES_SINCE} and has none of its rules for visitors’ addresses. Going back across ${ADDRESS_RULES_SINCE} isn’t supported: to go that far, restore a backup of the server from before the update.`
}

/**
 * What a built release moved that its job didn't plan, said as "name from a to b": a job plans
 * from the live release and builds from the site's files, which lag it after a switch whose
 * copy-back didn't happen (round ten's o3, finding 2). A core package the live release's record
 * doesn't name is no move: records written before 1.26.0 named fewer.
 */
function unplannedMoves(
  live: Release,
  built: BuiltRelease,
  changes: UpdatePlan['changes'],
): string[] {
  const planned = new Set(changes.map((change) => change.name))
  const core: readonly string[] = CORE_PACKAGES
  const moves: string[] = []
  for (const name of new Set([...Object.keys(live.versions), ...Object.keys(built.versions)])) {
    const from = live.versions[name]
    const to = built.versions[name]
    if (planned.has(name) || from === to || (from === undefined && core.includes(name))) continue
    moves.push(`${name} from ${from ?? '(not installed)'} to ${to ?? '(removed)'}`)
  }
  return moves
}

function toCheck(plan: UpdatePlan, at: Date): UpdateCheck {
  return {
    at: at.toISOString(),
    core: plan.core,
    plugins: plan.plugins.map((plugin) => ({ ...plugin })),
    warnings: plan.warnings,
    blockers: plan.blockers,
  }
}

/**
 * Runs the site from built releases and swaps them: update, roll back, and the twice-daily check.
 * One job at a time. The live release's port is what the proxy forwards to; `null` while the
 * embedded database is between releases.
 */
export class Supervisor {
  readonly #state: ServeState
  readonly #deps: SupervisorDeps
  readonly #options: Required<Omit<SupervisorOptions, 'ownVersion'>> &
    Pick<SupervisorOptions, 'ownVersion'>
  #live: RunningRelease | null = null
  /** What the release that last went live has installed: set where `#live` is, by `#goLive()`. */
  #serving: Readonly<Record<string, string>> | null = null
  #job: JobRun | null = null
  #running: Promise<void> | null = null
  /** A release that went live and couldn't be recorded: the next job records it (`#save()`). */
  #unrecorded: string | null = null

  constructor(state: ServeState, deps: SupervisorDeps, options: SupervisorOptions) {
    this.#state = state
    this.#deps = deps
    this.#options = { keep: 3, ...options }
  }

  /** The port the proxy forwards to. */
  target(): number | null {
    return this.#live?.port ?? null
  }

  /**
   * Whether the release that answers right now is from before 1.26.0: what the proxy asks for
   * every request, since the release changes under it at an update and at a roll back.
   */
  older(): boolean {
    return this.#serving !== null && beforeAddressRules(this.#serving)
  }

  /**
   * A job's work, ended whatever it throws: the job is marked failed with the reason, and
   * the next job may start. Nobody waits on a job's promise, so a throw left to it would end
   * cms serve itself, or leave the job "running" and refuse every later one.
   */
  #settled(run: JobRun, work: Promise<void>): Promise<void> {
    return work
      .catch((error: unknown) => {
        const said = `Stopped by an error: ${message(error)}`
        run.log(`cms: ${said}`)
        this.#deps.output(`cms: ${said}`)
        if (run.job.status === 'running') run.finish('failed', said, this.#deps.now())
      })
      .finally(() => {
        this.#running = null
      })
  }

  /** The one place a release becomes the live one. */
  #goLive(running: RunningRelease, release: BuiltRelease): void {
    this.#live = running
    this.#serving = release.versions
  }

  /** Settles when the current job has finished, for tests and shutdown. */
  idle(): Promise<void> {
    return this.#running ?? Promise.resolve()
  }

  /**
   * Saves the state, and with it a switch an earlier job couldn't record: whether this save
   * recorded one, for the job to say (round nine's n3, finding 13).
   */
  async #save(): Promise<string | null> {
    await this.#deps.save(this.#state)
    const recorded = this.#unrecorded
    this.#unrecorded = null
    return recorded
  }

  /**
   * What a job that changed nothing says of a switch an earlier job couldn't record: it tries
   * to record it, and says how that went.
   */
  async #recordBehind(): Promise<string> {
    if (this.#unrecorded === null) return ''
    const id = this.#unrecorded
    return this.#save().then(
      () => this.#recordedNow(id),
      (error: unknown) =>
        ` The switch to the release ${id} still couldn’t be recorded (${message(error)}): started again now, cms serve would start the release before.`,
    )
  }

  /**
   * Said where a switch an earlier job couldn't record is recorded: the site's files still lag
   * the release it put live, and the job that said so is no longer on the screen.
   */
  #recordedNow(id: string): string {
    const dir =
      this.#state.releases.find((release) => release.id === id)?.dir ?? `.cms/releases/${id}`
    return ` The switch to the release ${id} is recorded now: copy package.json, the lockfile and the route files cms generate keeps from ${dir} into the site’s folder, or the next update stops on them.`
  }

  #current(): Release | undefined {
    return this.#state.releases.find((release) => release.id === this.#state.current)
  }

  /** Starts the live release, building the site into one first if there is none. */
  async start(log: Log): Promise<void> {
    let release: BuiltRelease | undefined = this.#current()
    if (!release) {
      log('Building the site into its first release…')
      const built = withoutNotes(await this.#deps.build(this.#releaseId(), [], log))
      this.#state.releases.push({ ...built, status: 'live' })
      this.#state.current = built.id
      await this.#save()
      release = built
    }
    this.#goLive(await this.#deps.start(release, log), release)
    // Said in cms serve's own log, at every start: the screen is the older release's own, and
    // knows nothing of it (round nine's n3: a note made to ride on it failed four rounds).
    if (this.older()) this.#deps.output(`cms: ${OLDER_RELEASE_NOTE}`)
  }

  async stop(): Promise<void> {
    await this.idle()
    await this.#live?.stop()
    this.#live = null
  }

  overview(): Extract<UpdateOverview, { channel: 'serve' }> {
    const strip = ({ dir: _dir, ...record }: Release): ReleaseRecord => record
    const current = this.#current()
    return {
      channel: 'serve',
      serveVersion: this.#options.ownVersion,
      database: this.#options.database,
      current: current ? strip(current) : null,
      releases: this.#state.releases.map(strip),
      autoUpdate: this.#state.autoUpdate,
      // Asked of the release that answers now, whatever job last ran: the note lasts exactly
      // as long as an older release is live (round seven's l3, finding 3), and rides only on
      // a check that was made (round eight's m3, finding 2).
      // An older release's own screen reads any check that names no core update as "You have
      // the latest version", a failed one too: it is shown none, and the failed check's job
      // says what happened (round ten's o3, finding 3).
      lastCheck: this.older() && this.#state.lastCheck?.error ? null : this.#state.lastCheck,
      job: this.#job?.job ?? null,
    }
  }

  #releaseId(): string {
    return this.#deps
      .now()
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\..*$/, '')
      .replace('T', '-')
  }

  #begin(kind: UpdateJob['kind'], steps: readonly string[]): JobRun {
    if (this.#job?.job.status === 'running') {
      throw new ControlError(409, 'An update is already running. Wait for it to finish.')
    }
    const run = new JobRun(kind, steps, this.#deps.now())
    this.#job = run
    return run
  }

  /** Checks now, and keeps the result for the Updates screen. */
  async check(): Promise<string> {
    const current = this.#current()
    if (!current) throw new ControlError(409, 'The site has no release yet.')
    const run = this.#begin('check', ['Check versions'])
    let plan: UpdatePlan
    try {
      plan = await run.step('Check versions', () => this.#deps.plan(current, {}))
    } catch (error) {
      const said = `Couldn't check for updates: ${message(error)}`
      this.#state.lastCheck = { ...toCheck(EMPTY_PLAN, this.#deps.now()), error: message(error) }
      // Finished before anything else can fail: a check left running refuses every later
      // update, Roll back and check until a restart (round seven's l3, finding 2).
      run.finish('failed', said, this.#deps.now())
      this.#deps.output(`cms: ${said}`)
      await this.#save().catch((saving: unknown) => {
        this.#deps.output(`cms: and its result could not be saved: ${message(saving)}`)
      })
      return said
    }
    this.#state.lastCheck = toCheck(plan, this.#deps.now())
    const count = (plan.core ? 1 : 0) + plan.plugins.filter((plugin) => plugin.to).length
    const found = count === 0 ? 'Everything is up to date.' : `${count} update(s) available.`
    // The check was made, and is shown: only keeping it past a restart failed (round eight's
    // m3, finding 2: it was said as a check that failed).
    let recorded: string | null = null
    const unsaved = await this.#save().then(
      (id) => {
        recorded = id
        return null
      },
      (error: unknown) => message(error),
    )
    const summary =
      unsaved !== null
        ? `${found} Its result couldn’t be saved (${unsaved}): started again, cms serve shows the check before.`
        : recorded !== null
          ? `${found}${this.#recordedNow(recorded)}`
          : found
    run.finish('succeeded', summary, this.#deps.now())
    if (unsaved !== null) this.#deps.output(`cms: ${summary}`)
    return summary
  }

  /** Starts an update in the background; the Updates screen follows its steps. */
  update(request: UpdateRequest & { patchOnly?: boolean }): string {
    const current = this.#current()
    if (!current) throw new ControlError(409, 'The site has no release yet.')
    const run = this.#begin('update', UPDATE_STEPS)
    const scope: UpdateScope = {
      only: request.packages?.length ? request.packages : undefined,
      pluginsOnly: request.pluginsOnly,
      patchOnly: request.patchOnly,
    }
    this.#running = this.#settled(
      run,
      this.#apply(run, current, () => this.#deps.plan(current, scope)),
    )
    return 'Updating. This page shows the progress.'
  }

  /** Adds a plugin's package in a new release, like WordPress's Install Now. It arrives inactive. */
  install(packageName: string): string {
    const current = this.#current()
    if (!current) throw new ControlError(409, 'The site has no release yet.')
    const run = this.#begin('install', UPDATE_STEPS)
    this.#running = this.#settled(
      run,
      this.#apply(run, current, () => this.#deps.planInstall(current, packageName), {
        unchanged: `${packageName} was not installed.`,
        refused: (blockers) => `Not installed: ${blockers.join(' ')}`,
        done: (changes) =>
          `Installed ${changes.map((change) => `${change.name} ${change.to}`).join(', ')}. Activate it on the Plugins screen.`,
      }),
    )
    return `Installing ${packageName}. Dashboard › Updates shows the progress.`
  }

  /** Takes a plugin's package off the site in a new release, like WordPress's Delete. */
  remove(packageName: string): string {
    const current = this.#current()
    if (!current) throw new ControlError(409, 'The site has no release yet.')
    const run = this.#begin('remove', UPDATE_STEPS)
    this.#running = this.#settled(
      run,
      this.#apply(run, current, () => this.#deps.planRemove(current, packageName), {
        unchanged: `${packageName} was not removed.`,
        refused: (blockers) => `Not removed: ${blockers.join(' ')}`,
        done: (changes) => `Removed ${changes.map((change) => change.name).join(', ')}.`,
      }),
    )
    return `Removing ${packageName}. Dashboard › Updates shows the progress.`
  }

  /** Builds the release a plan describes, and switches to it: an update, an install, a removal. */
  async #apply(
    run: JobRun,
    current: Release,
    planner: () => Promise<UpdatePlan>,
    wording: Wording = UPDATE_WORDING,
  ): Promise<void> {
    const { now } = this.#deps
    let plan: UpdatePlan
    try {
      plan = await run.step('Check versions', planner)
    } catch (error) {
      const behind = await this.#recordBehind()
      return run.finish('failed', `Couldn't check versions: ${message(error)}${behind}`, now())
    }
    // Why not comes before "nothing to do": a refused install changes nothing either. Each
    // records a switch an earlier job couldn't, and says so.
    if (plan.blockers.length > 0) {
      const behind = await this.#recordBehind()
      return run.finish('failed', `${wording.refused(plan.blockers)}${behind}`, now())
    }
    if (plan.changes.length === 0) {
      const behind = await this.#recordBehind()
      return run.finish('succeeded', `${wording.unchanged}${behind}`, now())
    }

    let release: BuiltRelease
    let built: string[]
    try {
      const { notes = [], ...made } = await run.step('Build the new release', () =>
        this.#deps.build(this.#releaseId(), plan.changes, run.log),
      )
      release = made
      built = notes
    } catch (error) {
      const behind = await this.#recordBehind()
      return run.finish(
        'failed',
        `The new release didn't build, so nothing changed: ${message(error)}${behind}`,
        now(),
      )
    }

    // Asked of what was built, whatever the job: the Roll back's refusal guarded one door of a
    // state any job could reach (round ten's o3, finding 2).
    const older = beforeAddressRules(release.versions)
    const unplanned = unplannedMoves(current, release, plan.changes)
    if (older || unplanned.length > 0) {
      await this.#deps.remove(release).catch((error: unknown) => run.log(message(error)))
      const behind = await this.#recordBehind()
      const why = [
        older
          ? `The new release has @otwdesign/next ${release.versions['@otwdesign/next'] ?? '(none)'}, from before ${ADDRESS_RULES_SINCE}, and cms serve doesn’t put such a release live.${beforeAddressRules(current.versions) ? ' The release that runs is from before it too: update OTW CMS itself first.' : ''}`
          : '',
        unplanned.length > 0
          ? `It would also have moved ${unplanned.join(', ')}, which this job didn’t plan: the site’s package.json and lockfile are behind the release that runs (${current.id}). Copy them, and the route files cms generate keeps, from ${current.dir} into the site’s folder, then run the job again.`
          : '',
      ]
      return run.finish('failed', `Nothing changed. ${why.join(' ').trim()}${behind}`, now())
    }

    const embedded = this.#options.database === 'embedded'
    const previous = this.#live
    let backup: string | null = null
    try {
      await run.step('Back up and migrate', async () => {
        if (embedded) {
          // Only one process may hold the embedded database: visitors get "being updated".
          this.#live = null
          await previous?.stop()
          backup = await this.#deps.backup()
        }
        await this.#deps.migrate(release, run.log)
      })
      const next = await run.step('Start the new release', () => this.#deps.start(release, run.log))
      await run.step('Switch', async () => {
        this.#goLive(next, release)
        if (!embedded) await previous?.stop().catch((error) => run.log(message(error)))
      })
    } catch (error) {
      const restored = await this.#recover(embedded, backup, current, run)
      this.#state.releases.push({ ...release, status: 'failed', reason: message(error) })
      await this.#deps.remove(release).catch(() => {})
      // The site is on the release it was running, which the record on disk names already:
      // only this failure's own record is lost.
      await this.#save().catch((saving: unknown) => {
        this.#deps.output(`cms: The failed update’s record couldn’t be saved: ${message(saving)}`)
      })
      return run.finish(
        'failed',
        `${message(error)} ${restored ? 'The site is back on the release it was running.' : 'The previous release did not start again: see the log, and start `node cms.mjs serve` again.'}`,
        now(),
      )
    }

    // The new release answers from here on: the state says so before anything else can fail.
    for (const each of this.#state.releases) if (each.status === 'live') each.status = 'previous'
    this.#state.releases.push({ ...release, status: 'live' })
    this.#state.current = release.id
    // The check described the site before this update.
    this.#state.lastCheck = null
    const unrecorded = await this.#record(
      run,
      `The new release (${release.id}) is live`,
      current,
      release,
    )
    if (unrecorded) return
    let left: readonly string[] = []
    const copied = await run
      .step('Finish', async () => {
        left = (await this.#deps.writeBack(release, plan.changes)) ?? []
        await this.#prune()
        await this.#save()
      })
      .then(
        () => null,
        (error: unknown) => message(error),
      )
    if (copied !== null) {
      const said = copyBackFailed('The new release is live', copied, release.dir)
      run.log(`cms: ${said}`)
      this.#deps.output(`cms: ${said}`)
      return run.finish('failed', said, now())
    }
    const stale = staleServe(this.#options.ownVersion, release.versions)
    // Said last, and in what the Updates screen keeps: the log's early lines scroll away. An
    // install after a Roll back keeps an older release live, and its note with it.
    const notes = [
      ...built,
      ...left,
      ...(stale ? [stale] : []),
      ...(this.older() ? [OLDER_RELEASE_NOTE] : []),
    ]
    for (const note of notes) run.log(`cms: ${note}`)
    const summary = [wording.done(plan.changes), ...notes].join(' ')
    run.finish('succeeded', summary, now())
    // The Updates screen keeps a job's last word only until the next job, a scheduled check
    // included, and an automatic update has nobody watching: what it put right is said here too.
    if (notes.length > 0) this.#deps.output(`cms: ${summary}`)
  }

  /**
   * Saves the state after a switch. Where it can't, the release that answers is on no record
   * and a restart would start the one before: the job ends saying so, and how to put it right,
   * and nothing of the site's is copied and no release removed (round eight's m3, finding 3).
   * Whether it couldn't.
   */
  async #record(
    run: JobRun,
    what: string,
    before: BuiltRelease,
    after: BuiltRelease,
  ): Promise<boolean> {
    const failed = await this.#save().then(
      () => null,
      (error: unknown) => message(error),
    )
    if (failed === null) return false
    this.#unrecorded = after.id
    const said = `${what}, but cms serve couldn’t record that it is: ${failed}. Started again now, cms serve would start the release before (${before.id}). Put right what stopped it (a .cms folder cms serve can’t write, a full disk), then press Check again on Dashboard › Updates, which records it, and copy package.json, the lockfile and the route files cms generate keeps from ${after.dir} into the site’s folder.`
    run.log(`cms: ${said}`)
    this.#deps.output(`cms: ${said}`)
    run.finish('failed', said, this.#deps.now())
    return true
  }

  /** After a failed update: the old release serves again, on its own database. */
  async #recover(embedded: boolean, backup: string | null, current: Release, run: JobRun) {
    if (!embedded) return this.#live !== null
    try {
      if (backup) await this.#deps.restore(backup)
      this.#goLive(await this.#deps.start(current, run.log), current)
      return true
    } catch (error) {
      run.log(`Restarting the previous release failed: ${message(error)}`)
      return false
    }
  }

  /** Keeps the newest releases that worked, never the live one; failed ones are only records. */
  async #prune(): Promise<void> {
    const working = this.#state.releases.filter((release) => release.status !== 'failed')
    const failed = this.#state.releases.filter((release) => release.status === 'failed')
    const excess = [
      ...working
        .slice(0, Math.max(0, working.length - this.#options.keep))
        .filter((release) => release.id !== this.#state.current),
      ...failed.slice(0, Math.max(0, failed.length - FAILED_KEPT)),
    ]
    for (const release of excess) {
      if (release.status !== 'failed') await this.#deps.remove(release).catch(() => {})
    }
    this.#state.releases = this.#state.releases.filter((release) => !excess.includes(release))
  }

  /** Switches back to an earlier release. Its code runs on the newer schema (migrations add). */
  rollback(id: string): string {
    const current = this.#current()
    const target = this.#state.releases.find((release) => release.id === id)
    if (!current || !target || target.status !== 'previous') {
      throw new ControlError(404, 'There is no earlier release with that id to go back to.')
    }
    // Never across the line: a release from before 1.26.0 has none of its rules for visitors'
    // addresses, and the note an owner had to read on its own screen failed four rounds
    // (round nine's n3). Going back that far isn’t supported.
    if (beforeAddressRules(target.versions)) {
      throw new ControlError(409, olderRefused(target))
    }
    const run = this.#begin('rollback', ['Start the previous release', 'Switch', 'Finish'])
    this.#running = this.#settled(run, this.#rollback(run, current, target))
    return `Going back to the release from ${target.createdAt.slice(0, 16).replace('T', ' ')}.`
  }

  async #rollback(run: JobRun, current: Release, target: Release): Promise<void> {
    const { now } = this.#deps
    const embedded = this.#options.database === 'embedded'
    const previous = this.#live
    try {
      if (embedded) {
        this.#live = null
        await previous?.stop()
      }
      const next = await run.step('Start the previous release', () =>
        this.#deps.start(target, run.log),
      )
      await run.step('Switch', async () => {
        this.#goLive(next, target)
        if (!embedded) await previous?.stop().catch((error) => run.log(message(error)))
      })
    } catch (error) {
      const restored = await this.#recover(embedded, null, current, run)
      // The release it stayed on may be one an earlier job couldn't record (round ten's o3, 5).
      const behind = restored ? await this.#recordBehind() : ''
      return run.finish(
        'failed',
        `${message(error)} ${restored ? 'The site stayed on its current release.' : 'Start `node cms.mjs serve` again.'}${behind}`,
        now(),
      )
    }
    current.status = 'previous'
    target.status = 'live'
    this.#state.current = target.id
    // The check described the release left behind.
    this.#state.lastCheck = null
    if (
      await this.#record(
        run,
        `Rolled back: the release gone back to (${target.id}) is live`,
        current,
        target,
      )
    ) {
      return
    }
    let left: readonly string[] = []
    const copied = await run
      .step('Finish', async () => {
        // What the release going live has that the one leaving doesn't, and the other way round:
        // a plugin added since goes from the site's files, one removed since comes back.
        const changes = [
          ...Object.entries(target.versions)
            .filter(([name, version]) => current.versions[name] !== version)
            .map(([name, version]) => ({ name, from: current.versions[name] ?? '', to: version })),
          ...Object.entries(current.versions)
            .filter(([name]) => !(name in target.versions))
            .map(([name, version]) => ({ name, from: version, to: '' })),
        ]
        left = (await this.#deps.writeBack(target, changes)) ?? []
      })
      .then(
        () => null,
        (error: unknown) => message(error),
      )
      .then((copied) => {
        // The release gone back to answers; only the site's files weren't brought in step,
        // and the job says so as its last word, as an update's does.
        if (copied === null) return null
        const said = copyBackFailed(
          'Rolled back: the release gone back to is live',
          copied,
          target.dir,
        )
        run.log(`cms: ${said}`)
        this.#deps.output(`cms: ${said}`)
        return said
      })
    const older = this.older()
    if (older) {
      run.log(`cms: ${OLDER_RELEASE_NOTE}`)
      this.#deps.output(`cms: ${OLDER_RELEASE_NOTE}`)
    }
    for (const each of left) run.log(`cms: ${each}`)
    if (left.length > 0) this.#deps.output(`cms: ${left.join(' ')}`)
    // Said by this program, in the job's last word: the screen that shows it is the older
    // release's own, which knows nothing of this.
    const note = [...left, ...(older ? [OLDER_RELEASE_NOTE] : [])]
      .map((each) => ` ${each}`)
      .join('')
    if (copied !== null) run.finish('failed', `${copied}${note}`, now())
    else run.finish('succeeded', `Rolled back.${note}`, now())
  }

  async setAutoUpdate(mode: AutoUpdateMode): Promise<string> {
    this.#state.autoUpdate = mode
    const recorded = await this.#save()
    const said =
      mode === 'patch'
        ? 'Patch releases of core and plugins will be installed automatically.'
        : 'Automatic updates are off.'
    // A notice, which is cut at 300 characters: the folder is in the job the screen shows.
    return recorded === null
      ? said
      : `${said} The switch to the release ${recorded} is recorded now: copy the site’s files from its folder, as the last job on Dashboard › Updates says.`
  }

  /** The twice-daily run: check, then apply patch releases if automatic updates are on. */
  async tick(): Promise<void> {
    if (this.#job?.job.status === 'running') return
    await this.check()
    if (this.#state.autoUpdate !== 'patch') return
    const current = this.#current()
    if (!current) return
    const patches = await this.#deps.plan(current, { patchOnly: true }).catch(() => null)
    if (!patches || patches.changes.length === 0 || patches.blockers.length > 0) return
    this.update({ patchOnly: true })
    await this.idle()
  }
}

const EMPTY_PLAN: UpdatePlan = {
  core: null,
  changes: [],
  plugins: [],
  blockers: [],
  warnings: [],
  linked: [],
}

/**
 * What a job says when copying a release's files back to the site failed after the switch:
 * some of the site's files may already say the release that is live, and some not, and an
 * update finds nothing to do until a newer release is out. So it names the folder to copy
 * them from.
 */
function copyBackFailed(what: string, failure: string, from: string): string {
  return `${what}, and copying its files back to the site failed: ${failure}. Some of the site’s own files (package.json, the lockfile, the route files cms generate keeps) may not say that release yet. Put right what stopped the copy (a file cms serve can’t write, say), then copy those files from ${from} into the site’s folder.`
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
