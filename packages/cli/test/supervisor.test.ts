import { describe, expect, it } from 'vitest'
import { ControlError } from '../src/serve/control.ts'
import { ADDRESS_RULES_SINCE, beforeAddressRules } from '@otwdesign/core'
import {
  OLDER_RELEASE_NOTE,
  Supervisor,
  type ServeState,
  type SupervisorDeps,
} from '../src/serve/supervisor.ts'
import type { UpdatePlan } from '../src/update.ts'

const FORUM = '@acme/forum'
/** The CMS a release has installed: one that has today's rules for visitors' addresses. */
const CMS = { '@otwdesign/next': '1.26.0' }

const plan = (changes: UpdatePlan['changes'], extra: Partial<UpdatePlan> = {}): UpdatePlan => ({
  core: null,
  changes,
  plugins: changes.map(({ name, from, to }) => ({
    name,
    from,
    to,
    latest: to,
    compatible: 'yes' as const,
  })),
  blockers: [],
  warnings: [],
  linked: [],
  ...extra,
})

const UPDATE = plan([{ name: FORUM, from: '1.0.0', to: '1.1.0' }])

/** Fake side effects that record, in order, what happened to which release. */
function harness(
  options: {
    fail?: Partial<Record<string, string>>
    plans?: UpdatePlan[]
    /** What adding or removing a plugin would change, by its package name. */
    plugins?: Record<string, UpdatePlan>
    /** What the site's package.json and lockfile hold, which a release is built from. */
    site?: Record<string, string>
  } = {},
) {
  const events: string[] = []
  const saved: ServeState[] = []
  /** What went to `cms serve`'s own log. */
  const said: string[] = []
  const plans = [...(options.plans ?? [UPDATE])]
  let clock = Date.parse('2026-11-01T10:00:00Z')
  let nextPort = 4000
  const fail = (step: string, id: string) => {
    const reason = options.fail?.[`${step} ${id}`] ?? options.fail?.[step]
    if (reason) throw new Error(reason)
  }
  const deps: SupervisorDeps = {
    async plan(release, scope) {
      events.push(`plan ${release.id} ${JSON.stringify(scope)}`)
      return plans.length > 1 ? plans.shift()! : plans[0]!
    },
    async planInstall(release, name) {
      events.push(`plan install ${release.id} ${name}`)
      return options.plugins?.[name] ?? plan([])
    },
    async planRemove(release, name) {
      events.push(`plan remove ${release.id} ${name}`)
      return options.plugins?.[name] ?? plan([])
    },
    async build(id, changes) {
      events.push(`build ${id} ${changes.map((c) => `${c.name}@${c.to}`).join(' ')}`)
      fail('build', id)
      // What the release runs: the site's files, and whatever was added and not removed.
      const versions: Record<string, string> = { ...(options.site ?? { ...CMS, [FORUM]: '1.0.0' }) }
      for (const change of changes) {
        if (change.to === '') delete versions[change.name]
        else versions[change.name] = change.to
      }
      return {
        id,
        dir: `/site/.cms/releases/${id}`,
        createdAt: new Date(clock).toISOString(),
        versions,
      }
    },
    async migrate(release) {
      events.push(`migrate ${release.id}`)
      fail('migrate', release.id)
    },
    async backup() {
      events.push('backup')
      return '/site/.cms/backups/1'
    },
    async restore(backup) {
      events.push(`restore ${backup}`)
    },
    async start(release) {
      events.push(`start ${release.id}`)
      fail('start', release.id)
      const port = nextPort++
      return {
        port,
        stop: async () => {
          events.push(`stop ${release.id}`)
        },
      }
    },
    async writeBack(release, changes) {
      events.push(`write back ${release.id} ${changes.map((c) => `${c.name}@${c.to}`).join(' ')}`)
    },
    async remove(release) {
      events.push(`remove ${release.id}`)
    },
    async save(state) {
      saved.push(structuredClone(state))
    },
    output: (line) => void said.push(line),
    now: () => new Date((clock += 60_000)),
  }
  return { deps, events, saved, said }
}

const live = (id: string, version = '1.0.0'): ServeState['releases'][number] => ({
  id,
  dir: `/site/.cms/releases/${id}`,
  createdAt: '2026-10-31T09:00:00.000Z',
  versions: { ...CMS, [FORUM]: version },
  status: 'live',
})

const state = (extra: Partial<ServeState> = {}): ServeState => ({
  current: 'r1',
  releases: [live('r1')],
  autoUpdate: 'off',
  lastCheck: null,
  ...extra,
})

async function started(
  database: 'embedded' | 'postgres',
  options: Parameters<typeof harness>[0] = {},
  initial = state(),
) {
  const h = harness(options)
  const supervisor = new Supervisor(initial, h.deps, { database })
  await supervisor.start(() => {})
  h.events.length = 0
  return { ...h, supervisor }
}

describe('Supervisor', () => {
  it('builds the site into its first release when it has none', async () => {
    const h = harness()
    const supervisor = new Supervisor(state({ current: null, releases: [] }), h.deps, {
      database: 'embedded',
    })
    await supervisor.start(() => {})
    expect(h.events).toEqual(['build 20261101-100100 ', 'start 20261101-100100'])
    expect(supervisor.target()).toBe(4000)
    expect(supervisor.overview().current).toMatchObject({ id: '20261101-100100', status: 'live' })
  })

  it('updates with Postgres without a gap: the old release serves until the new one answers', async () => {
    const { supervisor, events, saved } = await started('postgres')
    expect(supervisor.update({ packages: [FORUM] })).toBe('Updating. This page shows the progress.')
    // While it builds, the old release still serves.
    expect(supervisor.target()).toBe(4000)
    await supervisor.idle()

    expect(events).toEqual([
      `plan r1 {"only":["${FORUM}"]}`,
      `build 20261101-100200 ${FORUM}@1.1.0`,
      'migrate 20261101-100200',
      'start 20261101-100200',
      'stop r1',
      `write back 20261101-100200 ${FORUM}@1.1.0`,
    ])
    expect(supervisor.target()).toBe(4001)
    const overview = supervisor.overview()
    expect(overview.job).toMatchObject({
      kind: 'update',
      status: 'succeeded',
      summary: `Updated: ${FORUM} 1.0.0 → 1.1.0.`,
    })
    expect(overview.job!.steps.every((step) => step.status === 'done')).toBe(true)
    expect(overview.releases.map(({ id, status }) => `${id} ${status}`)).toEqual([
      'r1 previous',
      '20261101-100200 live',
    ])
    expect(saved.at(-1)!.current).toBe('20261101-100200')
  })

  it('ends an update with what its build put right and what it left, where the screen keeps it', async () => {
    // The lines a build logs first are long gone from a screen that shows a log's end.
    const h = harness()
    const build = h.deps.build
    h.deps.build = async (...args) => ({
      ...(await build(...args)),
      notes: [
        'It moved @otwdesign/cli from devDependencies to dependencies in package.json.',
        'Other files of the site may still start the command by the name cms: `node cms.mjs update --check` shows the lines that hold it.',
      ],
    })
    const supervisor = new Supervisor(state(), h.deps, { database: 'postgres' })
    await supervisor.start(() => {})
    supervisor.update({ packages: [FORUM] })
    await supervisor.idle()
    const { job, releases } = supervisor.overview()
    expect(job!.summary).toBe(
      `Updated: ${FORUM} 1.0.0 → 1.1.0. It moved @otwdesign/cli from devDependencies to dependencies in package.json. Other files of the site may still start the command by the name cms: \`node cms.mjs update --check\` shows the lines that hold it.`,
    )
    // In the log too, as its last lines.
    expect(job!.log.slice(-2).join('\n')).toContain('may still start the command by the name cms')
    // And in cms serve's own log, which a later check does not replace as it does the screen's.
    expect(h.said).toEqual([`cms: ${job!.summary}`])
    await supervisor.check()
    expect(supervisor.overview().job!.summary).not.toContain('moved @otwdesign/cli')
    expect(h.said).toHaveLength(1)
    // The notes are the update's to say, not the release's to keep.
    expect(releases.some((release) => 'notes' in release)).toBe(false)
    expect(h.saved.at(-1)!.releases.some((release) => 'notes' in release)).toBe(false)
  })

  it('says so when the release it switched to has a newer command than the cms serve that runs it', async () => {
    // An update from the admin replaces the site, and can't replace the program doing it: the
    // proxy and the update steps go on being the old version's until someone installs in the
    // site's folder and starts cms serve again.
    const h = harness()
    const build = h.deps.build
    h.deps.build = async (...args) => {
      const built = await build(...args)
      return { ...built, versions: { ...built.versions, '@otwdesign/cli': '1.26.0' } }
    }
    const supervisor = new Supervisor(state(), h.deps, {
      database: 'postgres',
      ownVersion: '1.25.0',
    })
    await supervisor.start(() => {})
    supervisor.update({ packages: [FORUM] })
    await supervisor.idle()
    const { job } = supervisor.overview()
    expect(job).toMatchObject({ status: 'succeeded' })
    expect(job!.summary).toContain(`Updated: ${FORUM} 1.0.0 → 1.1.0.`)
    expect(job!.summary).toContain('cms serve itself is still version 1.25.0')
    expect(job!.summary).toContain('start cms serve again')
    // And it says its own version to the site, which is the one to tell an administrator.
    expect(supervisor.overview().serveVersion).toBe('1.25.0')

    // The same version on both sides: nothing more to say.
    const same = harness()
    const sameBuild = same.deps.build
    same.deps.build = async (...args) => {
      const built = await sameBuild(...args)
      return { ...built, versions: { ...built.versions, '@otwdesign/cli': '1.26.0' } }
    }
    const current = new Supervisor(state(), same.deps, {
      database: 'postgres',
      ownVersion: '1.26.0',
    })
    await current.start(() => {})
    current.update({ packages: [FORUM] })
    await current.idle()
    expect(current.overview().job!.summary).toBe(`Updated: ${FORUM} 1.0.0 → 1.1.0.`)
  })

  it('stops the old release before migrating the embedded database, and the proxy waits', async () => {
    const { supervisor, events } = await started('embedded')
    supervisor.update({})
    await supervisor.idle()
    expect(events).toEqual([
      'plan r1 {}',
      `build 20261101-100200 ${FORUM}@1.1.0`,
      'stop r1',
      'backup',
      'migrate 20261101-100200',
      'start 20261101-100200',
      `write back 20261101-100200 ${FORUM}@1.1.0`,
    ])
    expect(supervisor.target()).toBe(4001)
  })

  it('answers 503 between releases on the embedded database', async () => {
    const h = harness()
    let duringMigrate: number | null | undefined
    const supervisor = new Supervisor(
      state(),
      {
        ...h.deps,
        async migrate() {
          duringMigrate = supervisor.target()
        },
      },
      { database: 'embedded' },
    )
    await supervisor.start(() => {})
    supervisor.update({})
    await supervisor.idle()
    expect(duringMigrate).toBeNull()
  })

  it('changes nothing when the new release doesn’t build', async () => {
    const { supervisor, events } = await started('embedded', {
      fail: { build: 'next build failed' },
    })
    supervisor.update({})
    await supervisor.idle()
    expect(events).toEqual(['plan r1 {}', `build 20261101-100200 ${FORUM}@1.1.0`])
    expect(supervisor.target()).toBe(4000)
    expect(supervisor.overview().job).toMatchObject({
      status: 'failed',
      summary: "The new release didn't build, so nothing changed: next build failed",
    })
    expect(supervisor.overview().job!.steps.map((step) => step.status)).toEqual([
      'done',
      'failed',
      'skipped',
      'skipped',
      'skipped',
      'skipped',
    ])
  })

  it('puts the embedded database back and restarts the old release when the new one won’t start', async () => {
    const { supervisor, events } = await started('embedded', {
      fail: { 'start 20261101-100200': 'It did not answer within 60 seconds' },
    })
    supervisor.update({})
    await supervisor.idle()
    expect(events.slice(2)).toEqual([
      'stop r1',
      'backup',
      'migrate 20261101-100200',
      'start 20261101-100200',
      'restore /site/.cms/backups/1',
      'start r1',
      'remove 20261101-100200',
    ])
    expect(supervisor.target()).toBe(4001)
    const overview = supervisor.overview()
    expect(overview.current?.id).toBe('r1')
    expect(overview.job?.summary).toBe(
      'It did not answer within 60 seconds The site is back on the release it was running.',
    )
    expect(overview.releases.at(-1)).toMatchObject({
      status: 'failed',
      reason: 'It did not answer within 60 seconds',
    })
  })

  it('keeps the old release serving with Postgres when the new one fails', async () => {
    const { supervisor, events } = await started('postgres', {
      fail: { migrate: 'relation "x" already exists' },
    })
    supervisor.update({})
    await supervisor.idle()
    expect(events).not.toContain('stop r1')
    expect(supervisor.target()).toBe(4000)
    expect(supervisor.overview().job?.status).toBe('failed')
  })

  it('refuses a second job while one runs, and an update with blockers', async () => {
    const { supervisor } = await started('postgres')
    supervisor.update({})
    expect(() => supervisor.update({})).toThrow(ControlError)
    await expect(supervisor.check()).rejects.toThrow('An update is already running')
    await supervisor.idle()

    const blocked = await started('postgres', {
      plans: [plan(UPDATE.changes, { blockers: ['@acme/lms 1.0.0 would be switched off.'] })],
    })
    blocked.supervisor.update({})
    await blocked.supervisor.idle()
    expect(blocked.supervisor.overview().job?.summary).toBe(
      'Not updated: @acme/lms 1.0.0 would be switched off.',
    )
    expect(blocked.events).toEqual(['plan r1 {}'])
  })

  it('rolls back to the previous release and writes its versions back to the site', async () => {
    const { supervisor, events } = await started('postgres')
    supervisor.update({})
    await supervisor.idle()
    events.length = 0

    expect(supervisor.rollback('r1')).toBe('Going back to the release from 2026-10-31 09:00.')
    await supervisor.idle()
    expect(events).toEqual(['start r1', 'stop 20261101-100200', `write back r1 ${FORUM}@1.0.0`])
    expect(supervisor.overview().current?.id).toBe('r1')
    expect(() => supervisor.rollback('nope')).toThrow('There is no earlier release')
  })

  it('installs a plugin in a new release, and says to activate it', async () => {
    const WIKI = '@acme/wiki'
    const { supervisor, events } = await started('postgres', {
      plugins: { [WIKI]: plan([{ name: WIKI, from: '', to: '2.1.0' }]) },
    })
    expect(supervisor.install(WIKI)).toBe(
      `Installing ${WIKI}. Dashboard › Updates shows the progress.`,
    )
    await supervisor.idle()
    const [, id] = /^build (\S+)/.exec(events[1]!)!
    expect(events).toEqual([
      `plan install r1 ${WIKI}`,
      `build ${id} ${WIKI}@2.1.0`,
      `migrate ${id}`,
      `start ${id}`,
      'stop r1',
      `write back ${id} ${WIKI}@2.1.0`,
    ])
    const overview = supervisor.overview()
    expect(overview.job).toMatchObject({
      kind: 'install',
      status: 'succeeded',
      summary: `Installed ${WIKI} 2.1.0. Activate it on the Plugins screen.`,
    })
    expect(overview.current?.versions).toEqual({ ...CMS, [FORUM]: '1.0.0', [WIKI]: '2.1.0' })

    // Rolling back takes it off the site's own files again.
    events.length = 0
    supervisor.rollback('r1')
    await supervisor.idle()
    expect(events.at(-1)).toBe(`write back r1 ${WIKI}@`)
  })

  it('ends a Roll back as failed when its files can’t be copied back, saying where they are', async () => {
    // It ended "succeeded" with the site's files saying another release (round seven's l3,
    // findings 7 and 9).
    const { supervisor, deps } = await started('postgres')
    supervisor.update({ packages: [FORUM] })
    await supervisor.idle()
    deps.writeBack = async () => {
      throw new Error('EACCES: permission denied, open package.json')
    }
    supervisor.rollback('r1')
    await supervisor.idle()
    const { job, current } = supervisor.overview()
    expect(current?.id).toBe('r1')
    expect(job).toMatchObject({ kind: 'rollback', status: 'failed' })
    expect(job!.summary).toContain('copying its files back to the site failed: EACCES')
    expect(job!.summary).toMatch(/copy those files from \S+ into the site’s folder/)
  })

  it('removes a plugin in a new release, and installs or removes nothing that is refused', async () => {
    const { supervisor, events } = await started('postgres', {
      plugins: {
        [FORUM]: plan([{ name: FORUM, from: '1.0.0', to: '' }]),
        'left-pad': plan([], { blockers: ['left-pad isn’t a plugin for this CMS.'] }),
      },
    })
    supervisor.install('left-pad')
    await supervisor.idle()
    expect(supervisor.overview().job).toMatchObject({
      kind: 'install',
      status: 'failed',
      summary: 'Not installed: left-pad isn’t a plugin for this CMS.',
    })
    expect(events).toEqual(['plan install r1 left-pad'])

    events.length = 0
    expect(supervisor.remove(FORUM)).toBe(
      `Removing ${FORUM}. Dashboard › Updates shows the progress.`,
    )
    await supervisor.idle()
    expect(events[0]).toBe(`plan remove r1 ${FORUM}`)
    expect(events[1]).toMatch(new RegExp(`^build \\S+ ${FORUM}@$`))
    expect(supervisor.overview().job).toMatchObject({
      kind: 'remove',
      status: 'succeeded',
      summary: `Removed ${FORUM}.`,
    })
    expect(supervisor.overview().current?.versions).toEqual(CMS)
  })

  it('records a check, including one that fails', async () => {
    const { supervisor } = await started('postgres')
    expect(await supervisor.check()).toBe('1 update(s) available.')
    expect(supervisor.overview().lastCheck).toMatchObject({
      core: null,
      plugins: [{ name: FORUM, to: '1.1.0' }],
    })

    const offline = await started('postgres')
    const failing = new Supervisor(
      state(),
      {
        ...offline.deps,
        plan: async () => {
          throw new Error('getaddrinfo ENOTFOUND registry.npmjs.org')
        },
      },
      { database: 'postgres' },
    )
    expect(await failing.check()).toBe(
      "Couldn't check for updates: getaddrinfo ENOTFOUND registry.npmjs.org",
    )
    expect(failing.overview().lastCheck?.error).toBe('getaddrinfo ENOTFOUND registry.npmjs.org')
  })

  it('applies patch releases on its own when automatic updates are on', async () => {
    const quiet = await started('postgres')
    await quiet.supervisor.tick()
    expect(quiet.events).toEqual(['plan r1 {}'])

    const auto = await started('postgres', {}, state({ autoUpdate: 'patch' }))
    await auto.supervisor.tick()
    expect(auto.events.slice(0, 3)).toEqual([
      'plan r1 {}',
      'plan r1 {"patchOnly":true}',
      'plan r1 {"patchOnly":true}',
    ])
    expect(auto.supervisor.overview().current?.versions[FORUM]).toBe('1.1.0')
    expect(await auto.supervisor.setAutoUpdate('off')).toBe('Automatic updates are off.')
  })

  it('keeps three working releases, and never removes the live one', async () => {
    const releases = [live('r1'), live('r2'), live('r3')].map((release, index) => ({
      ...release,
      status: index === 2 ? ('live' as const) : ('previous' as const),
    }))
    const { supervisor, events } = await started('postgres', {}, state({ current: 'r3', releases }))
    supervisor.update({})
    await supervisor.idle()
    expect(events).toContain('remove r1')
    expect(supervisor.overview().releases.map((release) => release.id)).toEqual([
      'r2',
      'r3',
      '20261101-100200',
    ])
  })
})

describe('a release from before the rules for visitors’ addresses', () => {
  it('is known by the version of the CMS it has installed, and taken for one where that isn’t known', () => {
    expect(ADDRESS_RULES_SINCE).toBe('1.26.0')
    const older = (version: string | undefined) =>
      beforeAddressRules(version === undefined ? {} : { '@otwdesign/next': version })
    expect(older('1.25.0')).toBe(true)
    expect(older('1.25.9')).toBe(true)
    expect(older('0.9.0')).toBe(true)
    expect(older('1.26.0')).toBe(false)
    expect(older('1.26.1')).toBe(false)
    expect(older('2.0.0')).toBe(false)
    // Not known, or not a version: named too little costs a shared limit, too much lets a
    // stranger in.
    expect(older(undefined)).toBe(true)
    expect(older('workspace:*')).toBe(true)
    expect(older('')).toBe(true)
    expect(beforeAddressRules({ '@otwdesign/core': '1.26.0', '@acme/forum': '9.0.0' })).toBe(true)
    // The number alone decides: a build that kept an older number (a checkout of the CMS
    // between two releases) is taken for that older release (round six's K3-2).
    expect(older('1.25.0')).toBe(true)
    // A pre-release of the version with the rules comes before it (round seven's l3, finding 9).
    expect(older('1.26.0-beta.1')).toBe(true)
    expect(older('1.26.0')).toBe(false)
    expect(older('1.26.1-rc.0')).toBe(false)
  })

  it('is what the proxy is told while it answers, from the moment it does and no later', async () => {
    // Live by a start on the release on record: the only door left to one (round nine's n3).
    const h = harness({
      plans: [plan([{ name: '@otwdesign/next', from: '1.25.0', to: '1.26.0' }])],
      site: { '@otwdesign/next': '1.25.0' },
    })
    const start = h.deps.start
    const at: boolean[] = []
    const supervisor = new Supervisor(
      state({ releases: [{ ...live('r1'), versions: { '@otwdesign/next': '1.25.0' } }] }),
      h.deps,
      { database: 'postgres', ownVersion: '1.26.0' },
    )
    h.deps.start = async (...args) => {
      at.push(supervisor.older())
      return start(...args)
    }
    await supervisor.start(() => {})
    expect(supervisor.older()).toBe(true)
    expect(h.said).toEqual([`cms: ${OLDER_RELEASE_NOTE}`])
    // Updated: the new release has the rules, from its switch on.
    supervisor.update({ packages: ['@otwdesign/next'] })
    await supervisor.idle()
    expect(supervisor.older()).toBe(false)
    // While the next release was only starting, the one still answering was the answer.
    expect(at).toEqual([false, true])
  })
  it('shows its own screen no failed check, which it would read as “the latest version”', async () => {
    // 1.25.0's Updates screen says "You have the latest version" for any check that names no
    // core update, a failed one included, while 1.26.2 is out (round ten's o3, finding 3). The
    // failed check's job, which that screen shows, says what happened.
    const h = harness()
    h.deps.plan = async () => {
      throw new Error('registry answered 503')
    }
    const supervisor = new Supervisor(
      state({ releases: [{ ...live('r1'), versions: { '@otwdesign/next': '1.25.0' } }] }),
      h.deps,
      { database: 'postgres', ownVersion: '1.26.2' },
    )
    await supervisor.start(() => {})
    await supervisor.check()
    expect(supervisor.overview().lastCheck).toBeNull()
    expect(supervisor.overview().job).toMatchObject({
      status: 'failed',
      summary: "Couldn't check for updates: registry answered 503",
    })
    // A release with the rules shows the failure itself.
    const today = new Supervisor(state(), h.deps, { database: 'postgres', ownVersion: '1.26.2' })
    await today.start(() => {})
    await today.check()
    expect(today.overview().lastCheck).toMatchObject({ error: 'registry answered 503' })
  })

  it('is said when cms serve starts on one, as after a restart on the release on record', async () => {
    const h = harness()
    const supervisor = new Supervisor(
      state({ releases: [{ ...live('r1'), versions: { '@otwdesign/next': '1.25.0' } }] }),
      h.deps,
      { database: 'embedded', ownVersion: '1.26.0' },
    )
    await supervisor.start(() => {})
    expect(supervisor.older()).toBe(true)
    expect(h.said).toEqual([`cms: ${OLDER_RELEASE_NOTE}`])
  })

  it('is never put live by a Roll back, and the refusal starts nothing, even by hand', async () => {
    // Rolled back to, it took this machine's address from cms serve's header for a caller that
    // is really there, and the note its own screen had to show failed four rounds (round
    // nine's n3, findings 1, 4 and 7). The way by hand it printed started that release on an
    // empty database with its set-up form open, and was cut at a notice's 300 characters
    // (round ten's o3, findings 1 and 4).
    const h = harness()
    const old = {
      ...live('r0'),
      status: 'previous' as const,
      versions: { '@otwdesign/next': '1.25.0' },
    }
    const supervisor = new Supervisor(state({ releases: [old, live('r1')] }), h.deps, {
      database: 'postgres',
      ownVersion: '1.26.0',
    })
    await supervisor.start(() => {})
    h.events.length = 0
    let refused: unknown
    try {
      supervisor.rollback('r0')
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(ControlError)
    const said = (refused as ControlError).message
    expect(said).toBe(
      'The release from 2026-10-31 09:00 is from before 1.26.0 and has none of its rules for visitors’ addresses. Going back across 1.26.0 isn’t supported: to go that far, restore a backup of the server from before the update.',
    )
    expect(said.length).toBeLessThanOrEqual(300)
    expect(said).not.toMatch(/next start|releases\/r0/)
    // Nothing started, nothing switched, no job.
    expect(h.events).toEqual([])
    expect(supervisor.overview().job).toBeNull()
    expect(supervisor.older()).toBe(false)
  })
  it('says only "Rolled back." where the release gone back to has the rules', async () => {
    const h = harness()
    const supervisor = new Supervisor(
      state({ releases: [{ ...live('r0'), status: 'previous' }, live('r1')] }),
      h.deps,
      { database: 'postgres' },
    )
    await supervisor.start(() => {})
    supervisor.rollback('r0')
    await supervisor.idle()
    expect(supervisor.overview().job!.summary).toBe('Rolled back.')
    expect(h.said).toEqual([])
  })
})

describe('a job that fails after the switch', () => {
  it('keeps cms serve up, says what failed, and names the release that answers', async () => {
    // A file of the site's that cms serve can't write: the copy back fails after the new
    // release went live (round six's K3-3).
    const h = harness()
    h.deps.writeBack = async () => {
      throw new Error('EACCES: permission denied, open src/app/(cms)/sitemap.xml/route.ts')
    }
    const supervisor = new Supervisor(state(), h.deps, {
      database: 'postgres',
      ownVersion: '1.26.0',
    })
    await supervisor.start(() => {})
    supervisor.update({ packages: [FORUM] })
    await supervisor.idle()
    const { job, current } = supervisor.overview()
    expect(job!.status).toBe('failed')
    expect(job!.summary).toContain(
      'The new release is live, and copying its files back to the site failed: EACCES',
    )
    expect(h.said).toEqual([expect.stringContaining('copying its files back to the site failed')])
    // The state names the release that answers, and the next job may start.
    expect(current?.versions[FORUM]).toBe('1.1.0')
    expect(h.saved.at(-1)!.current).toBe(current!.id)
    expect(() => supervisor.check()).not.toThrow()
    await supervisor.idle()
  })

  it('says that a restart would start the release before, where the switch can’t be recorded', async () => {
    // A .cms folder a sudo run left, a full disk: the new release answers and state.json
    // still names the one before, which an honest restart starts again, an update undone
    // without a word (round eight's m3, finding 3).
    const h = harness()
    const supervisor = new Supervisor(state(), h.deps, {
      database: 'postgres',
      ownVersion: '1.26.0',
    })
    await supervisor.start(() => {})
    const save = h.deps.save
    let failing = true
    h.deps.save = async (each) => {
      if (failing) throw new Error('EACCES: permission denied, open .cms/state.json.1.tmp')
      return save(each)
    }
    supervisor.update({ packages: [FORUM] })
    await supervisor.idle()
    const { job, current } = supervisor.overview()
    expect(job!.status).toBe('failed')
    expect(job!.summary).toBe(
      `The new release (${current!.id}) is live, but cms serve couldn’t record that it is: EACCES: permission denied, open .cms/state.json.1.tmp. Started again now, cms serve would start the release before (r1). Put right what stopped it (a .cms folder cms serve can’t write, a full disk), then press Check again on Dashboard › Updates, which records it, and copy package.json, the lockfile and the route files cms generate keeps from /site/.cms/releases/${current!.id} into the site’s folder.`,
    )
    expect(h.said).toEqual([`cms: ${job!.summary}`])
    // Nothing of the site's was copied, and no release removed, while the record is behind.
    expect(h.events.filter((event) => /^(write back|remove)/.test(event))).toEqual([])
    // Put right: Check again records the release that answers.
    failing = false
    await supervisor.check()
    expect(h.saved.at(-1)!.current).toBe(current!.id)
  })

  it('records a switch left unrecorded at the next job, even one that changes nothing, and says so', async () => {
    // Update again answered "Already up to date." and saved nothing, over the only word that
    // held the remedy (round nine's n3, finding 13).
    const h = harness({ plans: [UPDATE, plan([])] })
    const supervisor = new Supervisor(state(), h.deps, {
      database: 'postgres',
      ownVersion: '1.26.0',
    })
    await supervisor.start(() => {})
    const save = h.deps.save
    let failing = true
    h.deps.save = async (each) => {
      if (failing) throw new Error('EACCES')
      return save(each)
    }
    supervisor.update({ packages: [FORUM] })
    await supervisor.idle()
    const live = supervisor.overview().current!.id
    expect(supervisor.overview().job!.status).toBe('failed')
    failing = false
    supervisor.update({ packages: [FORUM] })
    await supervisor.idle()
    expect(supervisor.overview().job!.summary).toBe(
      `Already up to date. The switch to the release ${live} is recorded now: copy package.json, the lockfile and the route files cms generate keeps from /site/.cms/releases/${live} into the site’s folder, or the next update stops on them.`,
    )
    expect(h.saved.at(-1)!.current).toBe(live)
    // Said once: the next job has nothing of it to say.
    supervisor.update({ packages: [FORUM] })
    await supervisor.idle()
    expect(supervisor.overview().job!.summary).toBe('Already up to date.')
  })

  it('says the same after a Roll back whose switch can’t be recorded', async () => {
    const h = harness()
    const supervisor = new Supervisor(
      state({ releases: [{ ...live('r0'), status: 'previous' }, live('r1')] }),
      h.deps,
      { database: 'postgres', ownVersion: '1.26.0' },
    )
    await supervisor.start(() => {})
    h.deps.save = async () => {
      throw new Error('ENOSPC: no space left on device')
    }
    supervisor.rollback('r0')
    await supervisor.idle()
    const { job } = supervisor.overview()
    expect(job!.status).toBe('failed')
    expect(job!.summary).toContain(
      'Rolled back: the release gone back to (r0) is live, but cms serve couldn’t record that it is: ENOSPC',
    )
    expect(job!.summary).toContain(
      'Started again now, cms serve would start the release before (r1).',
    )
    expect(job!.summary).not.toContain('copying its files back')
  })

  it('puts no release live that moves what its job didn’t plan: the site’s files behind the live release', async () => {
    // A job plans from the live release and builds from the site's files; after a switch whose
    // copy-back didn't happen they lag, and Update Plugins put 1.25.0 back live, the automatic
    // patch update too (round ten's o3, finding 2).
    for (const site of [
      { '@otwdesign/next': '1.25.0', [FORUM]: '1.0.0' },
      { '@otwdesign/next': '1.26.0', [FORUM]: '1.0.0' },
    ]) {
      const h = harness({ site })
      const supervisor = new Supervisor(
        state({
          releases: [
            { ...live('r1'), versions: { '@otwdesign/next': '1.26.2', [FORUM]: '1.0.0' } },
          ],
        }),
        h.deps,
        { database: 'postgres', ownVersion: '1.26.2' },
      )
      await supervisor.start(() => {})
      h.events.length = 0
      supervisor.update({ packages: [FORUM] })
      await supervisor.idle()
      const { job, current } = supervisor.overview()
      expect(job!.status).toBe('failed')
      expect(job!.summary).toContain(
        `would also have moved @otwdesign/next from 1.26.2 to ${site['@otwdesign/next']}, which this job didn’t plan`,
      )
      expect(job!.summary).toContain('/site/.cms/releases/r1')
      expect(current!.id).toBe('r1')
      expect(h.events.filter((event) => /^(migrate|start|backup)/.test(event))).toEqual([])
      expect(h.events.at(-1)).toMatch(/^remove /)
    }
  })

  it('puts no release from before 1.26.0 live, whatever job built it', async () => {
    const older = plan([{ name: '@otwdesign/next', from: '1.26.0', to: '1.25.0' }])
    const h = harness({ plans: [older] })
    const supervisor = new Supervisor(state(), h.deps, {
      database: 'postgres',
      ownVersion: '1.26.0',
    })
    await supervisor.start(() => {})
    supervisor.update({ packages: ['@otwdesign/next'] })
    await supervisor.idle()
    const { job, current } = supervisor.overview()
    expect(job!.status).toBe('failed')
    expect(job!.summary).toContain(`from before ${ADDRESS_RULES_SINCE}`)
    expect(current!.id).toBe('r1')
    expect(h.events.filter((event) => /^(migrate|start)/.test(event))).toEqual(['start r1'])
  })

  it('records a left-behind switch at every way a job can end, and says where the site’s files are', async () => {
    // Each of these sayings was removable with no test failing (round ten's o3, finding 9).
    const endings: [string, Parameters<typeof harness>[0]][] = [
      ['plan fails', { plans: [UPDATE, UPDATE] }],
      ['refused', { plans: [UPDATE, plan([], { blockers: ['Not now.'] })] }],
      ['build fails', { plans: [UPDATE, UPDATE] }],
    ]
    for (const [ending, options] of endings) {
      const h = harness(options)
      const supervisor = new Supervisor(state(), h.deps, {
        database: 'postgres',
        ownVersion: '1.26.0',
      })
      await supervisor.start(() => {})
      const save = h.deps.save
      let failing = true
      h.deps.save = async (each) => {
        if (failing) throw new Error('EACCES')
        return save(each)
      }
      supervisor.update({ packages: [FORUM] })
      await supervisor.idle()
      const behind = supervisor.overview().current!.id
      failing = false
      if (ending === 'plan fails') {
        h.deps.plan = async () => {
          throw new Error('registry down')
        }
      }
      if (ending === 'build fails') {
        h.deps.build = async () => {
          throw new Error('next build failed')
        }
      }
      supervisor.update({ packages: [FORUM] })
      await supervisor.idle()
      const { summary } = supervisor.overview().job!
      expect(summary, ending).toContain(
        `The switch to the release ${behind} is recorded now: copy package.json, the lockfile and the route files cms generate keeps from /site/.cms/releases/${behind} into the site’s folder`,
      )
      expect(h.saved.at(-1)!.current, ending).toBe(behind)
    }
  })

  it('records a left-behind switch where a Roll back then fails, and says the site is on it', async () => {
    // "The site stayed on its current release" while that release was unrecorded, nothing saved,
    // and a restart serving the release before (round ten's o3, finding 5).
    const h = harness()
    const supervisor = new Supervisor(
      state({ releases: [{ ...live('r0'), status: 'previous' }, live('r1')] }),
      h.deps,
      { database: 'postgres', ownVersion: '1.26.0' },
    )
    await supervisor.start(() => {})
    const save = h.deps.save
    let failing = true
    h.deps.save = async (each) => {
      if (failing) throw new Error('EACCES')
      return save(each)
    }
    supervisor.update({ packages: [FORUM] })
    await supervisor.idle()
    const behind = supervisor.overview().current!.id
    failing = false
    h.deps.start = async () => {
      throw new Error('port in use')
    }
    supervisor.rollback('r0')
    await supervisor.idle()
    const { job } = supervisor.overview()
    expect(job!.status).toBe('failed')
    expect(job!.summary).toContain(`The switch to the release ${behind} is recorded now`)
    expect(h.saved.at(-1)!.current).toBe(behind)
  })

  it('ends a failed update as failed where its record can’t be saved either, and lets the next start', async () => {
    const h = harness({ fail: { migrate: 'migration 0042 failed' } })
    const supervisor = new Supervisor(state(), h.deps, {
      database: 'postgres',
      ownVersion: '1.26.0',
    })
    await supervisor.start(() => {})
    h.deps.save = async () => {
      throw new Error('disk full')
    }
    supervisor.update({ packages: [FORUM] })
    await supervisor.idle()
    expect(supervisor.overview().job).toMatchObject({
      status: 'failed',
      summary: 'migration 0042 failed The site is back on the release it was running.',
    })
    expect(h.said).toEqual(['cms: The failed update’s record couldn’t be saved: disk full'])
    expect(() => supervisor.update({ packages: [FORUM] })).not.toThrow()
    await supervisor.idle()
  })
})

describe('the note that an older release answers', () => {
  const older = () => ({ ...live('r1'), versions: { '@otwdesign/next': '1.25.0' } })

  it('is said in cms serve’s log at every start, on no screen, and no check is made for it', async () => {
    // The screen is the older release's own, which calls a failed check "the latest version"
    // (round nine's n3, finding 4): nothing is put on it.
    const h = harness()
    const supervisor = new Supervisor(state({ releases: [older()] }), h.deps, {
      database: 'postgres',
      ownVersion: '1.26.0',
    })
    await supervisor.start(() => {})
    await supervisor.idle()
    expect(h.said).toEqual([`cms: ${OLDER_RELEASE_NOTE}`])
    expect(h.events.filter((event) => event.startsWith('plan '))).toEqual([])
    expect(supervisor.overview().lastCheck).toBeNull()
    await supervisor.check()
    expect(supervisor.overview().lastCheck!.warnings).toEqual([])
  })
  it('stays while an older release answers, and no job builds another to put live', async () => {
    // A plugin's update on a site still on an older release built one that kept its CMS and put
    // it live (round seven's l3, finding 3; round ten's o3, finding 2): refused, with the way on.
    const h = harness({ site: { '@otwdesign/next': '1.25.0', [FORUM]: '1.0.0' } })
    const supervisor = new Supervisor(state({ releases: [older()] }), h.deps, {
      database: 'postgres',
      ownVersion: '1.26.0',
    })
    await supervisor.start(() => {})
    supervisor.update({ packages: [FORUM] })
    await supervisor.idle()
    expect(supervisor.overview().job?.status).toBe('failed')
    expect(supervisor.overview().job?.summary).toBe(
      `Nothing changed. The new release has @otwdesign/next 1.25.0, from before ${ADDRESS_RULES_SINCE}, and cms serve doesn’t put such a release live. The release that runs is from before it too: update OTW CMS itself first.`,
    )
    expect(supervisor.older()).toBe(true)
    // Once a release with the rules answers, nothing of it stands.
    const updated = new Supervisor(
      state({ releases: [{ ...live('r2'), versions: { '@otwdesign/next': '1.26.0' } }] }),
      harness().deps,
      { database: 'postgres', ownVersion: '1.26.0' },
    )
    await updated.start(() => {})
    expect(updated.overview().lastCheck?.warnings ?? []).toEqual([])
  })
})

describe('a check whose result can’t be saved', () => {
  it('shows what the registry said, says it wasn’t saved, and lets the next job start', async () => {
    // A state file cms serve can't write. It was left running for good (round seven's l3,
    // finding 2), then said "Couldn't check" of a check that had run (round eight's m3,
    // finding 2).
    const h = harness()
    const supervisor = new Supervisor(state(), h.deps, {
      database: 'postgres',
      ownVersion: '1.26.0',
    })
    await supervisor.start(() => {})
    h.deps.save = async () => {
      throw new Error('EACCES: permission denied, open .cms/state.json')
    }
    const said = await supervisor.check()
    expect(said).toBe(
      '1 update(s) available. Its result couldn’t be saved (EACCES: permission denied, open .cms/state.json): started again, cms serve shows the check before.',
    )
    const { job, lastCheck } = supervisor.overview()
    expect(job).toMatchObject({ kind: 'check', status: 'succeeded' })
    expect(lastCheck).not.toHaveProperty('error')
    expect(lastCheck!.plugins).toEqual(UPDATE.plugins)
    expect(h.said).toEqual([`cms: ${said}`])
    await expect(supervisor.check()).resolves.toContain('update(s) available')
  })

  it('says a check that failed as failed, and its own save’s failure beside it', async () => {
    const h = harness()
    const supervisor = new Supervisor(state(), h.deps, {
      database: 'postgres',
      ownVersion: '1.26.0',
    })
    await supervisor.start(() => {})
    h.deps.plan = async () => {
      throw new Error('npm didn’t answer in 60 seconds')
    }
    h.deps.save = async () => {
      throw new Error('EACCES')
    }
    expect(await supervisor.check()).toBe(
      "Couldn't check for updates: npm didn’t answer in 60 seconds",
    )
    expect(supervisor.overview().job).toMatchObject({ kind: 'check', status: 'failed' })
    expect(h.said).toContainEqual(expect.stringContaining('and its result could not be saved'))
  })
})

describe('what copying back leaves to the administrator', () => {
  it('is said in an update’s and a Roll back’s last word', async () => {
    const h = harness()
    const left = 'The site’s package-lock.json was left as it was: run npm install x@1'
    h.deps.writeBack = async () => [left]
    const supervisor = new Supervisor(
      state({ releases: [{ ...live('r0'), status: 'previous' }, live('r1')] }),
      h.deps,
      { database: 'postgres', ownVersion: '1.26.0' },
    )
    await supervisor.start(() => {})
    supervisor.rollback('r0')
    await supervisor.idle()
    expect(supervisor.overview().job).toMatchObject({
      status: 'succeeded',
      summary: `Rolled back. ${left}`,
    })
    supervisor.update({ packages: [FORUM] })
    await supervisor.idle()
    expect(supervisor.overview().job!.summary).toBe(`Updated: ${FORUM} 1.0.0 → 1.1.0. ${left}`)
    expect(h.said).toContain(`cms: Updated: ${FORUM} 1.0.0 → 1.1.0. ${left}`)
  })
})
