import { describe, expect, it } from 'vitest'
import type { UpdateOverview, UpdateService } from '@otwdesign/core'
import {
  githubUpdates,
  sayStaleServe,
  supervisorUpdates,
  updateServiceFromEnv,
} from '../src/runtime/updates'

type Call = { url: string; init: RequestInit }

function fake(answers: Record<string, [number, unknown]>) {
  const calls: Call[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    const key = `${init.method} ${url}`
    const [status, body] = answers[key] ?? [404, { error: 'not found' }]
    return status === 204 ? new Response(null, { status }) : Response.json(body, { status })
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}

describe('supervisorUpdates', () => {
  const URL = 'http://127.0.0.1:5000'

  it('calls cms serve with its token and returns its notices', async () => {
    const { calls, fetchImpl } = fake({
      [`POST ${URL}/update`]: [200, { notice: 'Updating.' }],
      [`PUT ${URL}/auto-update`]: [200, { notice: 'Saved.' }],
      [`POST ${URL}/install`]: [200, { notice: 'Installing @acme/wiki.' }],
      [`POST ${URL}/remove`]: [200, { notice: 'Removing @acme/wiki.' }],
      [`GET ${URL}/status`]: [200, { channel: 'serve', releases: [] }],
    })
    const service = supervisorUpdates(URL, 'secret', fetchImpl, { statuses: new Map() })
    expect(await service.update({ packages: ['@acme/forum'] })).toBe('Updating.')
    expect(await service.setAutoUpdate('patch')).toBe('Saved.')
    expect(await service.install!('@acme/wiki')).toBe('Installing @acme/wiki.')
    expect(await service.remove!('@acme/wiki')).toBe('Removing @acme/wiki.')
    expect(calls.slice(2, 4).map((call) => call.init.body)).toEqual([
      '{"package":"@acme/wiki"}',
      '{"package":"@acme/wiki"}',
    ])
    expect(await service.overview()).toEqual({ channel: 'serve', releases: [] })
    expect(new Headers(calls[0]!.init.headers).get('authorization')).toBe('Bearer secret')
    expect(calls[0]!.init.body).toBe('{"packages":["@acme/forum"]}')
  })

  it('shows its refusals as form errors, and is unavailable when it doesn’t answer', async () => {
    const { fetchImpl } = fake({
      [`POST ${URL}/rollback`]: [409, { error: 'An update is already running.' }],
    })
    const service = supervisorUpdates(URL, 'secret', fetchImpl)
    await expect(service.rollback('r1')).rejects.toThrow('An update is already running.')

    const down = supervisorUpdates(
      URL,
      'secret',
      (async () => {
        throw new TypeError('fetch failed')
      }) as unknown as typeof fetch,
      { statuses: new Map() },
    )
    expect(await down.overview()).toEqual({
      channel: 'unavailable',
      reason: "Couldn't reach cms serve: fetch failed",
    })
    await expect(down.check()).rejects.toThrow("Couldn't reach cms serve: fetch failed")
  })
})

describe('the supervisor’s status', () => {
  const URL = 'http://127.0.0.1:5000'
  const status = (job: string | null) => ({
    channel: 'serve',
    releases: [],
    job: job ? { id: 'j', kind: 'update', status: job } : null,
  })

  it('is reused for a few seconds, shared while in flight, and asked again after', async () => {
    let clock = 0
    const { calls, fetchImpl } = fake({ [`GET ${URL}/status`]: [200, status(null)] })
    const service = supervisorUpdates(URL, 'secret', fetchImpl, {
      now: () => clock,
      statuses: new Map(),
    })
    await Promise.all([service.overview(), service.overview(), service.overview()])
    expect(calls).toHaveLength(1)
    clock = 4_999
    await service.overview()
    expect(calls).toHaveLength(1)
    clock = 5_000
    await service.overview()
    expect(calls).toHaveLength(2)
  })

  it('is asked afresh while an update runs, and after an update action', async () => {
    const { calls, fetchImpl } = fake({
      [`GET ${URL}/status`]: [200, status('running')],
      [`POST ${URL}/check`]: [200, { notice: 'Checking.' }],
    })
    const service = supervisorUpdates(URL, 'secret', fetchImpl, {
      now: () => 0,
      statuses: new Map(),
    })
    await service.overview()
    await service.overview()
    expect(calls.filter((call) => call.url.endsWith('/status'))).toHaveLength(2)

    const idle = fake({
      [`GET ${URL}/status`]: [200, status(null)],
      [`POST ${URL}/check`]: [200, { notice: 'Checking.' }],
    })
    const quiet = supervisorUpdates(URL, 'secret', idle.fetchImpl, {
      now: () => 0,
      statuses: new Map(),
    })
    await quiet.overview()
    await quiet.check()
    await quiet.overview()
    expect(idle.calls.filter((call) => call.url.endsWith('/status'))).toHaveLength(2)
  })

  it('is one for the whole server, so an action in a route handler reaches the admin’s screens', async () => {
    // Next bundles route handlers and server components apart, each with its own kernel and
    // update service: here, two services for one supervisor.
    const SHARED = 'http://127.0.0.1:5001'
    const { calls, fetchImpl } = fake({
      [`GET ${SHARED}/status`]: [200, status(null)],
      [`POST ${SHARED}/check`]: [200, { notice: 'Checking.' }],
    })
    const screens = supervisorUpdates(SHARED, 'secret', fetchImpl, { now: () => 0 })
    const actions = supervisorUpdates(SHARED, 'secret', fetchImpl, { now: () => 0 })
    await screens.overview()
    await actions.overview()
    expect(calls).toHaveLength(1)
    await actions.check()
    await screens.overview()
    expect(calls.filter((call) => call.url.endsWith('/status'))).toHaveLength(2)
  })
})

describe('githubUpdates', () => {
  const DISPATCH =
    'POST https://api.github.com/repos/acme/shop/actions/workflows/cms-update.yml/dispatches'

  it('starts the workflow with the plugins asked for', async () => {
    const { calls, fetchImpl } = fake({ [DISPATCH]: [204, null] })
    const service = githubUpdates({ repository: 'acme/shop', token: 'ghp_x' }, fetchImpl)
    expect(await service.update({ packages: ['@acme/forum', 'core'] })).toBe(
      'Started the update on GitHub. It opens a pull request if there is anything to update: https://github.com/acme/shop/actions/workflows/cms-update.yml',
    )
    await service.update({ pluginsOnly: true })
    expect(calls.map((call) => JSON.parse(String(call.init.body)))).toEqual([
      { ref: 'main', inputs: { packages: '@acme/forum core', plugins_only: 'false' } },
      { ref: 'main', inputs: { packages: '', plugins_only: 'true' } },
    ])
    expect(new Headers(calls[0]!.init.headers).get('authorization')).toBe('Bearer ghp_x')
    expect(await service.overview()).toEqual({
      channel: 'github',
      repository: 'acme/shop',
      runsUrl: 'https://github.com/acme/shop/actions/workflows/cms-update.yml',
    })
  })

  it('asks the workflow to add or remove a plugin, with inputs only that asks carry', async () => {
    const { calls, fetchImpl } = fake({ [DISPATCH]: [204, null] })
    const service = githubUpdates({ repository: 'acme/shop', token: 'ghp_x' }, fetchImpl)
    expect(await service.install!('@acme/forum')).toMatch(
      /^Asked GitHub to add @acme\/forum\. It opens a pull request; merging it deploys the plugin, inactive: https:/,
    )
    expect(await service.remove!('@acme/forum')).toMatch(/^Asked GitHub to remove @acme\/forum\./)
    expect(calls.map((call) => JSON.parse(String(call.init.body)).inputs)).toEqual([
      { packages: '', plugins_only: 'false', add_plugin: '@acme/forum' },
      { packages: '', plugins_only: 'false', remove_plugin: '@acme/forum' },
    ])
  })

  it('says to replace a workflow file from before plugins could be added', async () => {
    const { fetchImpl } = fake({
      [DISPATCH]: [422, { message: 'Unexpected inputs provided: ["add_plugin"]' }],
    })
    const service = githubUpdates({ repository: 'acme/shop', token: 'ghp_x' }, fetchImpl)
    await expect(service.install!('@acme/forum')).rejects.toThrow(
      'cms-update.yml is from before plugins could be added from the admin',
    )
  })

  it('explains what GitHub refused, and what it can’t do', async () => {
    const { fetchImpl } = fake({
      [DISPATCH]: [403, { message: 'Resource not accessible by integration' }],
    })
    const service = githubUpdates({ repository: 'acme/shop', token: 'ghp_x' }, fetchImpl)
    await expect(service.check()).rejects.toThrow(
      "GitHub didn't start the update workflow (403: Resource not accessible by integration).",
    )
    await expect(service.rollback('x')).rejects.toThrow('revert the update’s pull request')
    await expect(service.setAutoUpdate('patch')).rejects.toThrow("The workflow's schedule decides")
  })

  it('refuses a repository or workflow that could change the URL', () => {
    expect(() => githubUpdates({ repository: 'acme/shop/../x', token: 't' })).toThrow('owner/name')
    expect(() =>
      githubUpdates({ repository: 'acme/shop', token: 't', workflow: '../x.yml' }),
    ).toThrow('workflow file name')
  })
})

describe('updateServiceFromEnv', () => {
  it('prefers the supervisor that started the release, then GitHub, then none', () => {
    expect(updateServiceFromEnv({})).toBeUndefined()
    expect(updateServiceFromEnv({ CMS_GITHUB_REPO: 'acme/shop' })).toBeUndefined()
    expect(
      updateServiceFromEnv({ CMS_GITHUB_REPO: 'acme/shop', CMS_GITHUB_TOKEN: 't' }),
    ).toBeDefined()
    expect(
      updateServiceFromEnv({ CMS_SUPERVISOR_URL: 'http://127.0.0.1:1', CMS_SUPERVISOR_TOKEN: 't' }),
    ).toBeDefined()
  })
})

describe('what a release says of the cms serve in front of it, when it starts', () => {
  const serve = { CMS_SUPERVISOR_URL: 'http://127.0.0.1:5000', CMS_SUPERVISOR_TOKEN: 'secret' }
  const answering = (overview: UpdateOverview | Error) =>
    ({
      overview: () =>
        overview instanceof Error ? Promise.reject(overview) : Promise.resolve(overview),
    }) as unknown as UpdateService
  const status = (serveVersion?: string): UpdateOverview => ({
    channel: 'serve',
    ...(serveVersion ? { serveVersion } : {}),
    database: 'postgres',
    current: null,
    releases: [],
    autoUpdate: 'off',
    lastCheck: null,
    job: null,
  })
  const said = async (overview: UpdateOverview | Error, env: Record<string, string> = serve) => {
    const lines: string[] = []
    await sayStaleServe(env, '1.26.0', (line) => lines.push(line), answering(overview))
    return lines
  }

  it('says that cms serve is the older of the two, in the start’s own log', async () => {
    // An update from the admin replaced the site and not cms serve: its proxy is the old one.
    expect(await said(status('1.25.0'))).toEqual([
      expect.stringMatching(
        /^\[cms\] cms serve itself is version 1\.25\.0, and this site is 1\.26\.0\./,
      ),
    ])
    // One from before it said its version at all.
    expect(await said(status())).toEqual([
      expect.stringContaining('cms serve itself is from before 1.26.0'),
    ])
  })

  it('says nothing where cms serve is as new, doesn’t answer, or isn’t there', async () => {
    expect(await said(status('1.26.0'))).toEqual([])
    expect(await said(status('1.27.0'))).toEqual([])
    expect(await said({ channel: 'unavailable', reason: 'restarting' })).toEqual([])
    expect(await said(new Error('ECONNREFUSED'))).toEqual([])
    // Not under cms serve: nothing is asked of anybody.
    const lines: string[] = []
    await sayStaleServe({}, '1.26.0', (line) => lines.push(line))
    await sayStaleServe({ CMS_GITHUB_REPO: 'a/b', CMS_GITHUB_TOKEN: 't' }, '1.26.0', (line) =>
      lines.push(line),
    )
    expect(lines).toEqual([])
  })

  it('asks the cms serve that started it, by the address and token it was given', async () => {
    const calls: string[] = []
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url} ${new Headers(init.headers).get('authorization')}`)
      return Response.json(status('1.25.0'))
    }) as unknown as typeof fetch
    const lines: string[] = []
    await sayStaleServe(
      serve,
      '1.26.0',
      (line) => lines.push(line),
      supervisorUpdates(serve.CMS_SUPERVISOR_URL, serve.CMS_SUPERVISOR_TOKEN, fetchImpl, {
        statuses: new Map(),
      }),
    )
    expect(calls).toEqual(['GET http://127.0.0.1:5000/status Bearer secret'])
    expect(lines).toHaveLength(1)
  })
})
