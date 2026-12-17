// Stands in for `cms serve`'s control port in the e2e suite, so the Updates screen can be
// driven without building releases. Same routes and token check as the real one.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

const PORT = Number(process.env.FAKE_SUPERVISOR_PORT ?? 3199)
const TOKEN = process.env.CMS_SUPERVISOR_TOKEN ?? 'e2e-supervisor-token'
const UPDATE_STEPS = [
  'Check versions',
  'Build the new release',
  'Back up and migrate',
  'Start the new release',
  'Switch',
  'Finish',
]

const OWN_VERSION = JSON.parse(
  readFileSync(new URL('../../../packages/cli/package.json', import.meta.url), 'utf8'),
).version

const release = (id, version, status) => ({
  id,
  createdAt: `2026-10-${{ r0: '29', r1: '30', r2: '31' }[id]}T09:00:00.000Z`,
  versions: { '@otwdesign/next': version, 'library-fixture': '0.1.0' },
  status,
})

const state = {
  autoUpdate: 'off',
  // Releases of today's rules, and one from before 1.26.0, which cms serve never rolls back to.
  releases: [
    release('r0', '1.25.0', 'previous'),
    release('r1', '1.26.0', 'previous'),
    release('r2', '1.26.0', 'live'),
  ],
  lastCheck: {
    at: '2026-11-01T06:00:00.000Z',
    core: { from: '0.1.0', to: '0.1.3' },
    plugins: [
      {
        name: 'library-fixture',
        from: '0.1.0',
        to: '0.1.5',
        latest: '1.0.0',
        compatible: 'yes',
        note: 'courier-fixture 0.1.0 needs library-fixture ^0.1.0',
      },
      {
        name: 'courier-fixture',
        from: '0.1.0',
        to: null,
        latest: null,
        compatible: 'yes',
      },
    ],
    warnings: [],
    blockers: [],
  },
  job: null,
  requests: [],
  /** What Plugins › Add Plugins and Delete asked for. */
  plugins: [],
}

/** What npm's search would answer: two tagged plugins, one of them on the site already. */
const DIRECTORY = [
  {
    name: '@acme/forum',
    version: '1.2.0',
    description: 'Topics and replies for your site.',
    keywords: ['otw-cms-plugin', 'forum'],
    publisher: { username: 'acme' },
  },
  {
    name: 'library-fixture',
    version: '0.1.0',
    description: 'Books on the site and loans in the admin.',
    keywords: ['otw-cms-plugin', 'books'],
  },
]

/** Each status read moves a running job one step on, so the screen's progress can be watched. */
function advance() {
  const job = state.job
  if (!job || job.status !== 'running') return
  const next = job.steps.find((step) => step.status !== 'done')
  if (next.status === 'running') next.status = 'done'
  const pending = job.steps.find((step) => step.status === 'pending')
  if (pending) pending.status = 'running'
  if (job.steps.every((step) => step.status === 'done')) {
    job.status = 'succeeded'
    job.summary =
      job.kind === 'rollback'
        ? 'Rolled back.'
        : job.kind === 'install'
          ? `Installed ${job.describe} 1.2.0. Activate it on the Plugins screen.`
          : job.kind === 'remove'
            ? `Removed ${job.describe}.`
            : `Updated: ${job.describe}.`
    job.finishedAt = new Date().toISOString()
  }
}

function startJob(kind, steps, describe) {
  if (state.job?.status === 'running')
    return [409, { error: 'An update is already running. Wait for it to finish.' }]
  state.job = {
    id: `${kind}-1`,
    kind,
    status: 'running',
    startedAt: new Date().toISOString(),
    steps: steps.map((name, index) => ({ name, status: index === 0 ? 'running' : 'pending' })),
    log: ['== Check versions'],
    describe,
  }
  return null
}

const routes = {
  'GET /status': () => {
    advance()
    const { job } = state
    return [
      200,
      {
        channel: 'serve',
        // As a `cms serve` in step with the site says of itself.
        serveVersion: OWN_VERSION,
        database: 'embedded',
        current: state.releases.find((r) => r.status === 'live'),
        releases: state.releases,
        autoUpdate: state.autoUpdate,
        lastCheck: state.lastCheck,
        job: job && { ...job, describe: undefined },
      },
    ]
  },
  'POST /check': () => {
    state.lastCheck.at = new Date().toISOString()
    return [200, { notice: '1 update(s) available.' }]
  },
  'POST /update': (body) => {
    state.requests.push(body)
    const names = body.packages?.length ? body.packages.join(', ') : 'everything'
    return (
      startJob('update', UPDATE_STEPS, names) ?? [
        200,
        { notice: 'Updating. This page shows the progress.' },
      ]
    )
  },
  'POST /rollback': (body) => {
    if (body.release !== 'r1')
      return [404, { error: 'There is no earlier release with that id to go back to.' }]
    return (
      startJob('rollback', ['Start the previous release', 'Switch', 'Finish'], '') ?? [
        200,
        { notice: 'Going back to the release from 2026-10-30 09:00.' },
      ]
    )
  },
  'PUT /auto-update': (body) => {
    state.autoUpdate = body.mode
    return [
      200,
      {
        notice:
          body.mode === 'patch'
            ? 'Patch releases of core and plugins will be installed automatically.'
            : 'Automatic updates are off.',
      },
    ]
  },
  'POST /install': (body) => {
    state.plugins.push({ install: body.package })
    return (
      startJob('install', UPDATE_STEPS, body.package) ?? [
        200,
        { notice: `Installing ${body.package}. Dashboard › Updates shows the progress.` },
      ]
    )
  },
  'POST /remove': (body) => {
    state.plugins.push({ remove: body.package })
    return (
      startJob('remove', UPDATE_STEPS, body.package) ?? [
        200,
        { notice: `Removing ${body.package}. Dashboard › Updates shows the progress.` },
      ]
    )
  },
  // For the tests: what the admin asked for.
  'GET /requests': () => [200, state.requests],
  'GET /plugin-requests': () => [200, state.plugins],
}

createServer((request, response) => {
  if (request.url === '/health') return response.end('ok')
  // Stands in for npm's search too, which takes no token: CMS_PLUGIN_SEARCH_URL points here.
  if (request.url.startsWith('/search?')) {
    const words = (new URL(request.url, 'http://x').searchParams.get('text') ?? '')
      .split(' ')
      .filter((word) => word && !word.startsWith('keywords:'))
    const found = DIRECTORY.filter((plugin) =>
      words.every((word) => `${plugin.name} ${plugin.description}`.toLowerCase().includes(word)),
    )
    return response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ objects: found.map((plugin) => ({ package: plugin })) }))
  }
  if (request.headers.authorization !== `Bearer ${TOKEN}`) {
    return response.writeHead(401).end('{"error":"Unauthorized"}')
  }
  let body = ''
  request.on('data', (chunk) => (body += chunk))
  request.on('end', () => {
    const route = routes[`${request.method} ${request.url}`]
    const [status, payload] = route
      ? route(body ? JSON.parse(body) : {})
      : [404, { error: 'Not found' }]
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload))
  })
}).listen(PORT, '127.0.0.1')
