import { PGlite } from '@electric-sql/pglite'
import { context, propagation, trace } from '@opentelemetry/api'
import type { PluginContext, RequestSummary, RequestTrace } from '@otwdesign/sdk'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { beforeEach, describe, expect, it } from 'vitest'
import { createKernel, type KernelOptions } from '../src/kernel'
import {
  addressHeaderName,
  addressNotices,
  cleanAddress,
  currentTraceId,
  noteConnection,
  registerTracerProvider,
  traceQueries,
  TraceCollector,
  traced,
} from '../src/tracing'
import { memoryLogger, plugin } from './helpers'

declare module '@otwdesign/sdk' {
  interface Filters {
    'shop.price': [number, Record<string, never>]
  }
  interface Actions {
    'shop.viewed': { slug: string }
  }
}

// One provider per test file, as one per server process; each test gets a fresh collector state.
const collector = new TraceCollector()
registerTracerProvider(collector)
const tracer = trace.getTracer('test')

beforeEach(() => collector.setEnabled(true))

/** Runs `fn` as Next.js runs a request: inside a root span that ends with the response. */
async function request(
  path: string,
  fn: (id: string) => Promise<void>,
  keep = true,
): Promise<string> {
  return tracer.startActiveSpan(
    `GET ${path}`,
    { attributes: { 'http.method': 'GET', 'http.target': path, 'next.route': '/[...slug]' } },
    async (root) => {
      const id = currentTraceId()!
      if (keep) collector.keep(id)
      await fn(id)
      root.setAttribute('http.status_code', 200)
      root.end()
      return id
    },
  )
}

function tracedDb() {
  return drizzle(traceQueries(new PGlite()))
}

const shop = plugin('shop', {
  setup(cms: PluginContext) {
    cms.hooks.addFilter('shop.price', (price) => price + 1)
    cms.routes.page({
      name: 'product',
      path: '/product/:slug',
      load: async ({ params }) => {
        await cms.db.execute(sql`SELECT ${params.slug!}::text AS slug`)
        await cms.hooks.doAction('shop.viewed', { slug: params.slug! })
        return { price: await cms.hooks.applyFilters('shop.price', 10, {}) }
      },
      component: () => null,
    })
  },
})

const discounts = plugin('discounts', {
  requires: { shop: '*' },
  setup(cms: PluginContext) {
    cms.hooks.addFilter('shop.price', (price) => price - 2)
    cms.hooks.addAction('shop.viewed', async () => {
      await cms.db.execute(sql`SELECT 1`)
    })
  },
})

// As the performance plugin does: a kernel records requests only while a plugin asks it to.
const tracing = plugin('tracing', {
  setup(cms: PluginContext) {
    cms.traces.enable()
  },
})

function boot(options: Partial<KernelOptions> = {}) {
  return createKernel({
    db: tracedDb(),
    logger: memoryLogger(),
    strict: true,
    plugins: [shop, discounts, tracing],
    traces: collector,
    ...options,
  })
}

const spansOf = (trace: RequestTrace, kind: string) =>
  trace.spans.filter((span) => span.kind === kind)

describe('request traces', () => {
  it('times the request and attributes each query and hook to its plugin', async () => {
    const kernel = await boot()
    const id = await request('/product/mug', async () => {
      await kernel.resolvePage('/product/mug')
    })
    const recorded = collector.get(id)!

    expect(recorded).toMatchObject({
      method: 'GET',
      path: '/product/mug',
      route: '/[...slug]',
      status: 200,
    })
    expect(recorded.duration).toBeGreaterThan(0)
    expect(recorded.memory!.heapUsed).toBeGreaterThan(0)
    expect(recorded.spans[0]).toMatchObject({ kind: 'request', parentId: null, start: 0 })

    expect(spansOf(recorded, 'page')).toEqual([
      expect.objectContaining({ name: 'load shop.product', plugin: 'shop' }),
    ])
    const queries = spansOf(recorded, 'query')
    expect(queries.map((span) => span.plugin)).toEqual(['shop', 'discounts'])
    expect(queries[0]!.attributes).toMatchObject({
      'db.statement': 'SELECT $1::text AS slug',
      'db.params': 1,
      'db.rows': 1,
    })
    // Values never reach the trace.
    expect(JSON.stringify(recorded)).not.toContain('"mug"')

    expect(spansOf(recorded, 'hook').map((span) => [span.name, span.plugin])).toEqual([
      ['action shop.viewed', 'discounts'],
      ['filter shop.price', 'shop'],
      ['filter shop.price', 'discounts'],
    ])
  })

  it('records the boot of a kernel started during a request: setup and migrations per plugin', async () => {
    const id = await request('/', async () => {
      await boot({
        plugins: [
          tracing,
          plugin('notes', {
            migrations: [
              { id: '0001', up: (db) => db.execute(sql`CREATE TABLE notes (body text)`) },
            ],
          }),
        ],
      })
    })
    const recorded = collector.get(id)!
    expect(spansOf(recorded, 'boot')).toHaveLength(1)
    expect(spansOf(recorded, 'setup').map((span) => span.plugin)).toEqual(['notes', 'tracing'])
    expect(spansOf(recorded, 'migration').map((span) => span.name)).toContain('migrate notes/0001')
  })

  it('keeps only the requests a plugin asked for, and drops the rest when they end', async () => {
    const kept = await request('/a', async () => {})
    const dropped = await request('/b', async () => {}, false)
    expect(collector.get(kept)).toBeDefined()
    expect(collector.get(dropped)).toBeUndefined()
    expect(collector.list()[0]!.id).toBe(kept)
  })

  it('shows a kept request while it runs, without a duration yet', async () => {
    await request('/slow', async (id) => {
      expect(collector.get(id)).toMatchObject({ path: '/slow', duration: null })
      expect(collector.list().find((entry) => entry.id === id)).toBeDefined()
    })
  })

  it('records failures on the span that failed', async () => {
    const id = await request('/', async () => {
      await expect(
        traced('broken', { 'otw.kind': 'other' }, () => Promise.reject(new Error('disk full'))),
      ).rejects.toThrow('disk full')
    })
    expect(collector.get(id)!.spans.find((span) => span.name === 'broken')!.error).toBe('disk full')
  })

  it('caps the spans of one request', async () => {
    const id = await request('/', async () => {
      for (let i = 0; i < 2010; i++) tracer.startSpan(`span ${i}`).end()
    })
    const recorded = collector.get(id)!
    expect(recorded.spans).toHaveLength(2000)
    expect(recorded.droppedSpans).toBe(11)
  })

  it('lists spans that start in the same millisecond parents first', async () => {
    // Start times are whole milliseconds, and children end, so are collected, before parents.
    const startTime = Date.now()
    const root = tracer.startSpan('GET /same', { startTime })
    const id = root.spanContext().traceId
    collector.keep(id)
    const parent = trace.setSpan(context.active(), root)
    const child = tracer.startSpan('child', { startTime }, parent)
    tracer.startSpan('grandchild', { startTime }, trace.setSpan(parent, child)).end()
    child.end()
    root.end()
    expect(collector.get(id)!.spans.map((span) => span.name)).toEqual([
      'GET /same',
      'child',
      'grandchild',
    ])
  })

  it('records nothing while tracing is off, and runs the work all the same', async () => {
    collector.setEnabled(false)
    let ran = false
    await tracer.startActiveSpan(
      'GET /off',
      { attributes: { 'http.target': '/off' } },
      async (root) => {
        expect(currentTraceId()).toBeUndefined()
        await traced('work', {}, () => {
          ran = true
        })
        root.end()
      },
    )
    expect(ran).toBe(true)
    expect(collector.list().some((entry) => entry.path === '/off')).toBe(false)
  })
})

describe('a summary of every request', () => {
  /** A kernel with a plugin that listens, and what it was told. */
  async function listening(extra: Partial<KernelOptions> = {}) {
    const heard: RequestSummary[] = []
    const kernel = await boot({
      plugins: [
        shop,
        discounts,
        plugin('log', {
          setup(cms: PluginContext) {
            cms.traces.enable()
            cms.traces.onRequest((request) => heard.push(request))
          },
        }),
      ],
      ...extra,
    })
    return { kernel, heard }
  }

  it('is handed over when each request ends, kept or not, with its queries counted', async () => {
    const { kernel, heard } = await listening()
    const id = await request(
      '/product/pen',
      async () => {
        await kernel.resolvePage('/product/pen')
      },
      false,
    )
    expect(heard).toHaveLength(1)
    const [summary] = heard
    expect(summary).toMatchObject({ id, method: 'GET', path: '/product/pen', status: 200 })
    // The page's own query, and the one a hook ran.
    expect(summary!.queries.count).toBe(2)
    expect(summary!.queries.time).toBeGreaterThan(0)
    expect(summary!.duration).toBeGreaterThanOrEqual(summary!.queries.time)
    expect(summary!.startedAt).toBeGreaterThan(Date.now() - 60_000)
    expect(summary!.heapUsed).toBeGreaterThan(1_000_000)
    // It wasn't kept: the listener is told all the same, and nothing stays in memory for it.
    expect(collector.get(id)).toBeUndefined()
  })

  it('leaves the query string out: a log kept for weeks would hold its tokens', async () => {
    const { heard } = await listening()
    await request('/account/reset?token=secret-value&next=%2F', async () => {}, false)
    await request('/search#results', async () => {}, false)
    expect(heard.map((summary) => summary.path)).toEqual(['/account/reset', '/search'])
    expect(JSON.stringify(heard)).not.toContain('secret-value')
  })

  it('has no summary for a root that isn’t a request', async () => {
    const { heard } = await listening()
    await tracer.startActiveSpan('a job', async (root) => {
      await traced('work', { 'otw.kind': 'other' }, async () => {})
      root.end()
    })
    expect(heard).toEqual([])
  })

  it('tells every listener, and logs one that throws without stopping the others', async () => {
    const logger = memoryLogger()
    const heard: string[] = []
    await boot({
      logger,
      plugins: [
        plugin('broken', {
          setup(cms: PluginContext) {
            cms.traces.enable()
            cms.traces.onRequest(() => {
              throw new Error('disk full')
            })
          },
        }),
        plugin('log', {
          setup(cms: PluginContext) {
            cms.traces.onRequest((request) => heard.push(request.path ?? ''))
          },
        }),
      ],
    })
    const id = await request('/still-answered', async () => {})
    expect(heard).toEqual(['/still-answered'])
    expect(collector.get(id)?.status).toBe(200)
    expect(logger.entries).toContainEqual(
      expect.objectContaining({
        level: 'error',
        message: 'A plugin’s request listener threw',
        context: expect.objectContaining({ plugin: 'broken' }),
      }),
    )
  })

  it('belongs to the kernel that is running: one made again doesn’t leave the last one’s', async () => {
    const first = await listening()
    const second = await listening()
    await request('/once', async () => {}, false)
    expect(first.heard).toEqual([])
    expect(second.heard).toHaveLength(1)
    // And a kernel with no listener stops the telling.
    await boot({ plugins: [tracing] })
    await request('/nobody-listens', async () => {}, false)
    expect(second.heard).toHaveLength(1)
  })

  it('is registered in setup(), not later', async () => {
    let api: PluginContext['traces'] | undefined
    await boot({
      plugins: [
        plugin('late', {
          setup(cms: PluginContext) {
            api = cms.traces
          },
        }),
      ],
    })
    expect(() => api!.onRequest(() => {})).toThrow(/after boot/)
  })
})

describe('who a request comes from', () => {
  /** A request as a server hands it over: its headers to OpenTelemetry, its connection noted. */
  async function from(
    headers: Record<string, string | string[]>,
    address: string | undefined,
    path = '/who',
  ) {
    if (address) noteConnection(headers, address)
    return context.with(propagation.extract(context.active(), headers), () =>
      request(path, async () => {}, false),
    )
  }

  async function listening(options: Partial<KernelOptions> = {}, headers = ['user-agent']) {
    const heard: RequestSummary[] = []
    await boot({
      plugins: [
        plugin('log', {
          setup(cms: PluginContext) {
            cms.traces.enable()
            cms.traces.onRequest((request) => heard.push(request), { headers })
          },
        }),
      ],
      ...options,
    })
    return heard
  }

  it('is the connection’s own address, whatever the request’s headers claim', async () => {
    const heard = await listening()
    await from(
      { 'x-forwarded-for': '10.9.8.7', 'x-real-ip': '10.9.8.7', 'user-agent': 'Probe/1.0' },
      '1.2.3.7',
    )
    await from({}, '::ffff:5.6.7.4')
    await from({}, '2A01:4F8::1')
    expect(heard.map((summary) => summary.ip)).toEqual(['1.2.3.7', '5.6.7.4', '2a01:4f8::1'])
    expect(heard[0]!.headers).toEqual({ 'user-agent': 'Probe/1.0' })
  })

  it('is the connection’s behind a trusted proxy that names no header: none is believed', async () => {
    const heard = await listening({ trustProxy: true })
    await from({ 'x-real-ip': '1.2.3.7', 'x-forwarded-for': '6.6.6.6, 1.2.3.7' }, '10.0.0.1')
    await from({ 'x-forwarded-for': '6.6.6.6, 5.6.7.4' }, '10.0.0.1')
    // As Next.js fills X-Forwarded-For in behind a proxy that writes X-Real-IP alone.
    await from({ 'x-real-ip': '1.2.3.7', 'x-forwarded-for': '10.0.0.1' }, '10.0.0.1')
    await from({ 'x-real-ip': '1.2.3.7' }, undefined)
    expect(heard.map((summary) => summary.ip)).toEqual(['10.0.0.1', '10.0.0.1', '10.0.0.1', null])
  })

  it('reads no header where the site trusts no proxy, whatever names one', async () => {
    const heard = await listening({ addressHeader: 'x-real-ip' })
    await from({ 'x-real-ip': '6.6.6.6' }, '1.2.3.7')
    expect(heard.map((summary) => summary.ip)).toEqual(['1.2.3.7'])
  })

  it('is what a trusted proxy says in the header the site names: X-Real-IP, or the last of X-Forwarded-For', async () => {
    const real = await listening({ trustProxy: true, addressHeader: 'X-Real-IP' })
    // The other header is whatever the visitor sent, and says nothing.
    await from({ 'x-real-ip': '10.9.8.7', 'x-forwarded-for': '6.6.6.6, 1.2.3.7' }, '127.0.0.1')
    await from({ 'x-forwarded-for': '6.6.6.6' }, '127.0.0.1')
    expect(real.map((summary) => summary.ip)).toEqual(['10.9.8.7', '127.0.0.1'])

    const forwarded = await listening({ trustProxy: true, addressHeader: 'x-forwarded-for' })
    // The first address is whatever the visitor sent; the last is the one the proxy saw.
    await from({ 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '6.6.6.6, 5.6.7.4' }, '127.0.0.1')
    await from({ 'x-forwarded-for': 'not an address' }, '127.0.0.1')
    await from({ 'x-forwarded-for': '5.6.7.9:4711' }, '127.0.0.1')
    // Nobody noted how this one arrived: its header may be the framework's own fill, or
    // anyone's, and is not read.
    await from({ 'x-forwarded-for': '5.6.7.77' }, undefined)
    expect(forwarded.map((summary) => summary.ip)).toEqual([
      '5.6.7.4',
      '127.0.0.1',
      '5.6.7.9',
      null,
    ])
  })

  it('is the connection’s own where it doesn’t come from the proxy, whatever it carries', async () => {
    // A port reached past the proxy: its caller is itself in the log too (round six's K2-2).
    // `CMS_TRUST_PROXY=1` takes this machine's word only: a private network is past the proxy
    // too (round eight's m2, finding 1: an engine's gateway hands every caller to the site).
    const lan = await listening({ trustProxy: true, addressHeader: 'x-real-ip' })
    await from({ 'x-real-ip': '1.2.3.9' }, '127.0.0.1')
    await from({ 'x-real-ip': '1.2.3.9' }, '10.0.0.1')
    await from({ 'x-real-ip': '1.2.3.9' }, '172.17.0.1')
    await from({ 'x-real-ip': '1.2.3.9' }, '5.6.7.8')
    expect(lan.map((summary) => summary.ip)).toEqual([
      '1.2.3.9',
      '10.0.0.1',
      '172.17.0.1',
      '5.6.7.8',
    ])
    // A CDN told by its ranges: its word, and a private network's no longer.
    const cdn = await listening({
      trustProxy: true,
      trustedProxies: ['173.245.48.0/20'],
      addressHeader: 'x-real-ip',
    })
    await from({ 'x-real-ip': '1.2.3.9' }, '173.245.48.9')
    await from({ 'x-real-ip': '1.2.3.9' }, '10.0.0.1')
    // A request nobody noted names nobody, whatever it carries (round seven's l2, finding 1).
    await from({ 'x-real-ip': '1.2.3.9' }, undefined)
    expect(cdn.map((summary) => summary.ip)).toEqual(['1.2.3.9', '10.0.0.1', null])
  })

  it('doesn’t take the framework’s own X-Forwarded-For for the proxy’s word', async () => {
    const heard = await listening({ trustProxy: true, addressHeader: 'x-forwarded-for' })
    // The request arrives without the header and is noted; then the framework writes one into
    // the same headers, with the connection's address, before anything reads them.
    const arrived: Record<string, string> = { 'x-real-ip': '1.2.3.7' }
    noteConnection(arrived, '127.0.0.1')
    arrived['x-forwarded-for'] = '127.0.0.1'
    await context.with(propagation.extract(context.active(), arrived), () =>
      request('/who', async () => {}, false),
    )
    // Whatever was written into the headers after the request arrived: what the note says of
    // its arrival decides, not what the header holds by now.
    const later: Record<string, string> = {}
    noteConnection(later, '127.0.0.1')
    later['x-forwarded-for'] = '1.2.3.66'
    await context.with(propagation.extract(context.active(), later), () =>
      request('/who', async () => {}, false),
    )
    // One that arrived with the header: the proxy's word, at its end.
    await from({ 'x-forwarded-for': '6.6.6.6, 1.2.3.8' }, '127.0.0.1')
    expect(heard.map((summary) => summary.ip)).toEqual(['127.0.0.1', '127.0.0.1', '1.2.3.8'])
  })

  it('reads the proxy’s address from the end of X-Forwarded-For, however long a visitor made it', async () => {
    const heard = await listening({ trustProxy: true, addressHeader: 'x-forwarded-for' })
    // A visitor's own list, as long as what a listener is handed of a header and ending in an
    // address of their choosing; the proxy added the real one after it.
    const chosen = ', 66.66.1.66'
    const sent = `${'1'.repeat(512 - chosen.length)}${chosen}`
    expect(sent).toHaveLength(512)
    await from({ 'x-forwarded-for': `${sent}, 1.2.3.7` }, '127.0.0.1')
    // An "address" with a zone as long as one likes is none.
    await from({ 'x-forwarded-for': `6.6.6.6, fe80::1%${'a'.repeat(15_000)}` }, '127.0.0.1')
    expect(heard.map((summary) => summary.ip)).toEqual(['1.2.3.7', '127.0.0.1'])
  })

  it('can come from a proxy’s header without trusting that proxy’s word for the site’s own address', async () => {
    const heard = await listening({
      trustProxy: false,
      addressFromProxy: true,
      addressHeader: 'x-real-ip',
    })
    await from({ 'x-real-ip': '1.2.3.7' }, '127.0.0.1')
    expect(heard.map((summary) => summary.ip)).toEqual(['1.2.3.7'])
  })

  it('is not an X-Forwarded-For that nobody noted the arrival of, on any host', async () => {
    // A host that hands requests over without a server of Node's leaves nothing noted. The
    // header may then be the framework's own fill: a site there names another header.
    const heard = await listening({ addressFromProxy: true, addressHeader: 'x-forwarded-for' })
    await from({ 'x-forwarded-for': '1.2.3.7' }, undefined)
    await from({ 'x-forwarded-for': '6.6.6.6, 1.2.3.8' }, '127.0.0.1')
    expect(heard.map((summary) => summary.ip)).toEqual([null, '1.2.3.8'])
  })

  it('reads a link-local caller’s address without the interface it came by', async () => {
    const heard = await listening()
    await from({}, 'fe80::1%en0')
    expect(heard.map((summary) => summary.ip)).toEqual(['fe80::1'])
  })

  it('isn’t told when nothing can tell it', async () => {
    const heard = await listening()
    await from({ 'x-forwarded-for': '1.2.3.7' }, undefined)
    await request('/no-headers', async () => {}, false)
    expect(heard.map((summary) => summary.ip)).toEqual([null, null])
    expect(heard[1]!.headers).toEqual({})
  })

  it('hands over the headers asked for, each of a bounded length, and no others', async () => {
    const heard = await listening({}, ['User-Agent', 'x-vercel-ip-as-number', 'accept-language'])
    await from(
      {
        'user-agent': 'A'.repeat(5000),
        'x-vercel-ip-as-number': '15169',
        cookie: 'cms_session=secret-value',
        accept: ['text/html', 'application/json'],
      },
      '1.2.3.7',
    )
    expect(heard[0]!.headers).toEqual({
      'user-agent': 'A'.repeat(512),
      'x-vercel-ip-as-number': '15169',
    })
    expect(JSON.stringify(heard)).not.toContain('secret-value')
  })

  it('never hands over what signs someone in', async () => {
    for (const name of ['cookie', 'Cookie', 'authorization', 'set-cookie', 'proxy-authorization']) {
      await expect(listening({}, [name])).rejects.toThrow(/signs someone in/)
    }
    await expect(listening({}, ['not a header'])).rejects.toThrow(/isn’t a header/)
    // Six sites are started here, one after another: more than a busy runner does in the usual time.
  }, 60_000)

  it('keeps every request a trace of its own: a traceparent is still ignored', async () => {
    const heard = await listening()
    const theirs = '0af7651916cd43dd8448eb211c80319c'
    const id = await from({ traceparent: `00-${theirs}-b7ad6b7169203331-01` }, '1.2.3.7')
    expect(id).not.toBe(theirs)
    expect(heard[0]!.id).toBe(id)
  })

  it('reads an address out of what proxies write', () => {
    expect(cleanAddress(' 1.2.3.7 ')).toBe('1.2.3.7')
    expect(cleanAddress('1.2.3.7:8080')).toBe('1.2.3.7')
    expect(cleanAddress('[2a01:4f8::1]:443')).toBe('2a01:4f8::1')
    expect(cleanAddress('::FFFF:1.2.3.7')).toBe('1.2.3.7')
    for (const not of [undefined, '', 'unknown', '999.1.1.1', '1.2.3.7, 10.0.0.1', "1'; DROP"]) {
      expect(cleanAddress(not)).toBeNull()
    }
  })
})

describe('what a site is told about its address settings when it starts', () => {
  it('is nothing when they are in order', () => {
    expect(addressNotices(false, undefined)).toEqual([])
    expect(addressNotices(false, '')).toEqual([])
    expect(addressNotices(true, 'x-real-ip')).toEqual([])
    expect(addressNotices(true, ' X-Forwarded-For ')).toEqual([])
  })

  it('is that every visitor is the proxy, where a proxy is trusted and no header is named', () => {
    const [line, ...more] = addressNotices(true, undefined)
    expect(more).toEqual([])
    expect(line).toContain('CMS_ADDRESS_HEADER names no header')
    expect(line).toContain('share each rate limit')
    expect(line).toContain('an API key that is only good from some addresses is refused')
    // No one header is right for every proxy: the line names both common ones.
    expect(line).toContain('x-forwarded-for')
    expect(line).toContain('x-real-ip')
  })

  it('is that a header that never carries an address is not read, whatever the proxy does with it', () => {
    // Host and X-Forwarded-Host are written from what the visitor typed: named by a slip for
    // x-forwarded-for, a visitor's own Host header opened a key (round nine's n3, finding 2).
    // Forwarded holds an address in a grammar of its own, which nothing here reads.
    for (const typed of [
      'Host',
      'x-forwarded-host',
      'X-Forwarded-Proto',
      'x-forwarded-port',
      'x-original-host',
      'via',
      'origin',
      'referer',
      'user-agent',
      'cookie',
      'authorization',
      'content-type',
      'accept-language',
      'sec-fetch-dest',
    ]) {
      expect(addressHeaderName(typed), typed).toBeNull()
      const lines = addressNotices(true, typed)
      expect(lines[0], typed).toBe(
        `CMS_ADDRESS_HEADER names ${typed.toLowerCase()}, which carries what the visitor wrote about the request or the site, never their address, and is not read. Name the header your proxy writes the visitor’s address in, such as x-forwarded-for or x-real-ip.`,
      )
      expect(lines[1], typed).toContain('CMS_ADDRESS_HEADER names no header')
    }
    // Forwarded does carry one, in for=, in a grammar of its own that isn't read: said as
    // that, not as a header that never carries one (round ten's o3, finding 8).
    expect(addressHeaderName('Forwarded')).toBeNull()
    expect(addressNotices(true, 'Forwarded')[0]).toBe(
      'CMS_ADDRESS_HEADER names forwarded, which holds the visitor’s address in a grammar of its own (for=, RFC 7239) that the site doesn’t read, and is not read. Name a header your proxy writes the address alone in, such as x-forwarded-for or x-real-ip.',
    )
    // Every header that does carry one, a proxy's own included.
    for (const typed of [
      'x-forwarded-for',
      'X-Real-IP',
      'cf-connecting-ip',
      'x-my-proxy-ip',
      'true-client-ip',
    ]) {
      expect(addressHeaderName(typed), typed).toBe(typed.toLowerCase())
    }
  })

  it('is that a name which isn’t one is ignored', () => {
    const lines = addressNotices(true, 'x real ip')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('CMS_ADDRESS_HEADER isn’t a header’s name, and is ignored')
    expect(lines[1]).toContain('CMS_ADDRESS_HEADER names no header')
    // What was typed is shown cut short: a value pasted there by mistake isn't spread out.
    expect(addressNotices(false, `x_${'y'.repeat(300)}`)[0]!.length).toBeLessThan(260)
  })

  it('is that a header named alone is not read', () => {
    const lines = addressNotices(false, 'cf-connecting-ip')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('CMS_ADDRESS_HEADER names cf-connecting-ip')
    // Where CMS_TRUST_PROXY was set and nothing in it was read, `1` would be wrong advice for
    // a proxy elsewhere: the line names both (round nine's n2).
    expect(lines[0]).toContain(
      'tell the site where it connects from in CMS_TRUST_PROXY: 1 for one on this machine, or its addresses and ranges for one elsewhere',
    )
  })
})

describe('cms.traces', () => {
  it('turns recording on while a plugin that enables it is active, and off when none is', async () => {
    collector.setEnabled(false)
    await boot({ plugins: [tracing] })
    expect(collector.enabled).toBe(true)
    await boot({ plugins: [shop] })
    expect(collector.enabled).toBe(false)
  })

  it('gives plugins the current request’s trace, to keep and read back', async () => {
    let api: PluginContext['traces'] | undefined
    await boot({
      plugins: [
        plugin('reader', {
          setup(cms: PluginContext) {
            cms.traces.enable()
            api = cms.traces
          },
        }),
      ],
    })
    expect(api!.available).toBe(true)
    const id = await request(
      '/kept-by-plugin',
      async (current) => {
        expect(api!.currentId()).toBe(current)
        api!.keep(current)
      },
      false,
    )
    expect(api!.get(id)!.path).toBe('/kept-by-plugin')
    expect(api!.list()[0]!.id).toBe(id)
  })
})
