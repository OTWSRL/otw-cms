import { subscribe } from 'node:diagnostics_channel'
import { isIP } from 'node:net'
import {
  context,
  createContextKey,
  isSpanContextValid,
  propagation,
  ProxyTracerProvider,
  SpanKind,
  SpanStatusCode,
  trace,
  TraceFlags,
  type Attributes,
  type Context,
  type HrTime,
  type TextMapGetter,
  type TextMapPropagator,
} from '@opentelemetry/api'
// Types only: the SDK loads once a plugin turns tracing on (see registerTracerProvider).
import type {
  ReadableSpan,
  Sampler,
  SamplingDecision,
  Span,
  SpanProcessor,
} from '@opentelemetry/sdk-trace'
import type { RequestSummary, RequestTrace, TraceSpan, TraceSpanKind } from '@otwdesign/sdk'

// Asked for when a span starts, not when this module loads: a tracer taken before the site's
// instrumentation registers its provider, from another copy of the API, would never record.
const tracer = () => trace.getTracer('otw-cms')

/**
 * Runs `fn` in a span of its own when the current request is being traced, and as it is
 * otherwise: when nothing records, this costs one context lookup.
 */
export function traced<T>(
  name: string,
  attributes: Attributes,
  fn: () => T | Promise<T>,
): T | Promise<T> {
  if (!trace.getActiveSpan()?.isRecording()) return fn()
  return tracer().startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn()
    } catch (error) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : String(error),
      })
      throw error
    } finally {
      span.end()
    }
  })
}

const MAX_STATEMENT = 2000

/** A driver's query method: PGlite's `query(sql, params)`, or pg's `query(config | text, values)`. */
type QueryMethod = (...args: never[]) => Promise<unknown>

/**
 * Replaces `target.query` with one that records each query in a span of the current request:
 * the statement, how many parameters (never their values), the row count and how long it took.
 */
export function traceQueries<T extends { query: QueryMethod }>(target: T): T {
  const query = target.query.bind(target) as (...args: unknown[]) => Promise<unknown>
  target.query = ((...args: unknown[]) => {
    const [first, second] = args
    // Callback-style calls (pg's legacy form) run untraced.
    if (!trace.getActiveSpan()?.isRecording() || args.some((arg) => typeof arg === 'function')) {
      return query(...args)
    }
    const text =
      typeof first === 'string' ? first : String((first as { text?: unknown })?.text ?? '')
    const params = Array.isArray(second) ? second : (first as { values?: unknown[] })?.values
    return tracer().startActiveSpan(
      'db.query',
      {
        kind: SpanKind.CLIENT,
        attributes: {
          'otw.kind': 'query',
          'db.system': 'postgresql',
          'db.statement': text.length > MAX_STATEMENT ? `${text.slice(0, MAX_STATEMENT)}…` : text,
          'db.params': params?.length ?? 0,
        },
      },
      async (span) => {
        try {
          const result = (await query(...args)) as { rows?: unknown[]; rowCount?: number | null }
          span.setAttribute(
            'db.rows',
            Array.isArray(result?.rows) ? result.rows.length : (result?.rowCount ?? 0),
          )
          return result
        } catch (error) {
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: error instanceof Error ? error.message : String(error),
          })
          throw error
        } finally {
          span.end()
        }
      },
    )
  }) as T['query']
  return target
}

/** The id of the trace the current request is recorded in, if it is being recorded. */
export function currentTraceId(): string | undefined {
  const span = trace.getActiveSpan()
  return span?.isRecording() ? span.spanContext().traceId : undefined
}

const MAX_SPANS = 2000
const MAX_KEPT = 100
const KEPT_FOR_MS = 10 * 60_000
// Requests in flight at once; past this, the oldest are forgotten rather than growing forever.
const MAX_PENDING = 1000
const MAX_ATTRIBUTES = 30
const MAX_VALUE = 2000

interface Recorded {
  root: Span | ReadableSpan
  spans: ReadableSpan[]
  dropped: number
  kept: boolean
  /** Set when the request's root span ends. */
  ended?: { memory: RequestTrace['memory'] }
  keptAt?: number
  /** Counted as its queries end, while someone listens for summaries. */
  queries: number
  queryTime: number
  /** The request's own headers, where they can be read, while a listener wants them. */
  incoming?: Incoming
}

/** A request's headers as its server holds them, and how to read one. */
interface Incoming {
  carrier: unknown
  getter: TextMapGetter<unknown>
}

const INCOMING = createContextKey('otw-cms incoming request')
const MAX_HEADER = 512
/** What signs someone in: never handed to a listener, whatever it asks for. */
const NEVER_HANDED = new Set(['cookie', 'set-cookie', 'authorization', 'proxy-authorization'])
const HEADER_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/

/** A header's whole value as one string; `undefined` when it wasn't sent. */
function wholeHeader({ carrier, getter }: Incoming, name: string): string | undefined {
  const value = getter.get(carrier, name)
  const text = Array.isArray(value) ? value.join(', ') : value
  return typeof text === 'string' && text !== '' ? text : undefined
}

/** A header's value of a bounded length, as a listener is handed it. */
function header(incoming: Incoming, name: string): string | undefined {
  return wholeHeader(incoming, name)?.slice(0, MAX_HEADER)
}

// The address each connection came from, by its request's headers object: what a server hands
// OpenTelemetry to read headers from is that same object. Node's own http server says when a
// request starts; nothing a visitor sends can change what it says.
const connections = new WeakMap<object, string>()
let watching = false

/** Notes the address a request's connection came from. Exported for the test kernel. */
export function noteConnection(headers: object, address: string): void {
  connections.set(headers, address)
}

function watchConnections(): void {
  if (watching) return
  watching = true
  subscribe('http.server.request.start', (message) => {
    const request = (
      message as { request?: { headers?: object; socket?: { remoteAddress?: string } } }
    ).request
    const address = request?.socket?.remoteAddress
    if (request?.headers && address) noteConnection(request.headers, address)
  })
}

/** An address as one IP, or `null`: without a port, brackets or the IPv4-in-IPv6 prefix. */
export function cleanAddress(value: string | undefined): string | null {
  let text = value?.trim() ?? ''
  // "203.0.113.7:4711" and "[2001:db8::1]:4711", as some proxies write them.
  const withPort =
    /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(text) ?? /^\[([0-9a-f:.]+)\](?::\d+)?$/i.exec(text)
  if (withPort) text = withPort[1]!
  if (/^::ffff:\d{1,3}(\.\d{1,3}){3}$/i.test(text)) text = text.slice(7)
  return isIP(text) ? text.toLowerCase() : null
}

/**
 * The visitor's address as a trusted proxy's headers say it: an address, `null` when they
 * can't be believed, `undefined` when they say nothing (the request didn't come by the proxy).
 *
 * `named` is the one header the operator says their proxy writes (`x-real-ip`,
 * `x-forwarded-for`, a platform's own): then only that header is read. For
 * `x-forwarded-for` it is the last address, the one the nearest proxy added; the first is
 * whatever the visitor sent.
 *
 * With none named, a proxy is known to write `X-Forwarded-For` or `X-Real-IP`, and to pass
 * the other on as the visitor wrote it, and nothing here can tell which. So one of them
 * alone is believed, and both when they agree. Where they name different visitors neither
 * is: whichever was preferred, a visitor behind the other kind of proxy would choose the
 * address they are counted by.
 *
 * `connection` is the address the request's own connection came from, where the caller knows
 * it. Next.js fills `X-Forwarded-For` in itself, from the connection, on a request that has
 * none: behind a proxy that writes `X-Real-IP` alone, that is the proxy's address on every
 * request. One address that only repeats the connection is therefore read as not sent; taken
 * for a visitor's, it would never agree with `X-Real-IP` and nobody would be named.
 *
 * `get` hands over a header whole: the proxy's word is at the end of `X-Forwarded-For`, and a
 * value cut short would end in whatever the visitor put there.
 */
export function addressSaid(
  get: (name: string) => string | undefined,
  named: string | null,
  connection: string | null = null,
): string | null | undefined {
  const last = (value: string | undefined) => value?.split(',').at(-1)
  if (named) {
    return cleanAddress(named === 'x-forwarded-for' ? last(get(named)) : get(named)) ?? undefined
  }
  const sent = get('x-forwarded-for')
  const repeatsConnection =
    connection !== null &&
    sent !== undefined &&
    !sent.includes(',') &&
    cleanAddress(sent) === connection
  const forwarded = repeatsConnection ? null : cleanAddress(last(sent))
  const real = cleanAddress(get('x-real-ip'))
  if (forwarded && real && forwarded !== real) return null
  return forwarded ?? real ?? undefined
}

/** A header's name as the operator typed it for `CMS_ADDRESS_HEADER`, or `null` for none. */
export function addressHeaderName(typed: string | undefined): string | null {
  const name = typed?.trim().toLowerCase() ?? ''
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(name) ? name : null
}

/**
 * Who asked. Behind a proxy the site trusts, what the proxy says (`addressSaid()`); otherwise
 * the connection's own address, and never a header's.
 */
function addressOf(incoming: Incoming | undefined, wants: RequestWants): string | null {
  if (!incoming) return null
  const { carrier } = incoming
  const connection =
    typeof carrier === 'object' && carrier !== null ? cleanAddress(connections.get(carrier)) : null
  if (wants.proxied) {
    const said = addressSaid(
      (name) => wholeHeader(incoming, name),
      wants.addressHeader ?? null,
      connection,
    )
    if (said !== undefined) return said
  }
  return connection
}

/** What listeners want from each request beside its summary. */
export interface RequestWants {
  /** Lower-case header names. */
  headers: readonly string[]
  /** Whether the visitor's address comes from a proxy's headers. */
  proxied: boolean
  /** The one header the operator says the proxy writes the address in, when they named one. */
  addressHeader?: string | null
}

/** The header names a listener may be handed, lower-cased; throws for one it may not. */
export function listenerHeaders(names: readonly string[] = []): string[] {
  return names.map((name) => {
    const lower = typeof name === 'string' ? name.toLowerCase() : ''
    if (!HEADER_NAME.test(lower)) throw new TypeError(`"${String(name)}" isn’t a header’s name`)
    if (NEVER_HANDED.has(lower)) {
      throw new TypeError(
        `The ${lower} header signs someone in: a request listener isn’t handed it`,
      )
    }
    return lower
  })
}

const toMs = ([seconds, nanos]: HrTime) => seconds * 1e3 + nanos / 1e6

// SamplingDecision's values, which the SDK defines.
const NOT_RECORD = 0 as SamplingDecision
const RECORD_AND_SAMPLED = 2 as SamplingDecision

/** Loads the SDK and installs it behind a registered provider, once per collector. */
const installers = new WeakMap<TraceCollector, () => Promise<void>>()

// Next.js's span types, by what they time.
const NEXT_KINDS: Record<string, TraceSpanKind> = {
  'BaseServer.handleRequest': 'request',
  'AppRender.getBodyResult': 'render',
  'AppRender.fetch': 'other',
  'ResolveMetadata.generateMetadata': 'render',
  'NextNodeServer.findPageComponents': 'render',
  'AppRouteRouteHandlers.runHandler': 'api',
}

const KINDS = new Set<TraceSpanKind>([
  'request',
  'render',
  'query',
  'hook',
  'page',
  'admin',
  'api',
  'boot',
  'setup',
  'migration',
  'other',
])

function kindOf(span: ReadableSpan, isRoot: boolean): TraceSpanKind {
  if (isRoot) return 'request'
  const own = span.attributes['otw.kind']
  if (typeof own === 'string' && KINDS.has(own as TraceSpanKind)) return own as TraceSpanKind
  const next = span.attributes['next.span_type']
  return (typeof next === 'string' && NEXT_KINDS[next]) || 'other'
}

function plainAttributes(span: ReadableSpan): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(span.attributes).slice(0, MAX_ATTRIBUTES)) {
    if (value === undefined || value === null) continue
    const plain = Array.isArray(value) ? value.join(', ') : value
    out[key] =
      typeof plain === 'string' && plain.length > MAX_VALUE
        ? `${plain.slice(0, MAX_VALUE)}…`
        : plain
  }
  return out
}

function errorOf(span: ReadableSpan): string | undefined {
  if (span.status.code !== SpanStatusCode.ERROR) return undefined
  const exception = span.events.find((event) => event.name === 'exception')
  const message = exception?.attributes?.['exception.message']
  return span.status.message || (typeof message === 'string' ? message : 'Failed')
}

function attribute(span: Span | ReadableSpan, ...keys: string[]): string | number | null {
  for (const key of keys) {
    const value = span.attributes[key]
    if (typeof value === 'string' || typeof value === 'number') return value
  }
  return null
}

/** A request's method: an HTTP server span has one; a root that isn't a request has none. */
const methodOf = (root: Span | ReadableSpan) =>
  attribute(root, 'http.method', 'http.request.method')

/** A request's path without its query string, which a log shouldn't hold. */
function pathOnly(target: string | number | null): string | null {
  if (typeof target !== 'string') return null
  const end = target.search(/[?#]/)
  return end < 0 ? target : target.slice(0, end)
}

function buildSummary(
  id: string,
  root: ReadableSpan,
  recorded: Recorded,
  wants: RequestWants,
): RequestSummary | null {
  const method = methodOf(root)
  // Roots that aren't requests (a kernel booting outside one, a job) have no summary.
  if (typeof method !== 'string') return null
  const status = attribute(root, 'http.status_code', 'http.response.status_code')
  return {
    id,
    method,
    path: pathOnly(attribute(root, 'http.target', 'url.path')),
    status: typeof status === 'number' ? status : status ? Number(status) : null,
    startedAt: toMs(root.startTime),
    duration: toMs(root.duration),
    queries: { count: recorded.queries, time: recorded.queryTime },
    heapUsed: process.memoryUsage().heapUsed,
    ip: addressOf(recorded.incoming, wants),
    headers: headersOf(recorded.incoming, wants.headers),
  }
}

function headersOf(incoming: Incoming | undefined, names: readonly string[]) {
  const found: Record<string, string> = {}
  if (!incoming) return found
  for (const name of names) {
    const value = header(incoming, name)
    if (value !== undefined) found[name] = value
  }
  return found
}

function buildTrace(id: string, recorded: Recorded): RequestTrace {
  const { root } = recorded
  const start = toMs(root.startTime)
  const rootId = root.spanContext().spanId
  const byId = new Map(recorded.spans.map((span) => [span.spanContext().spanId, span]))
  const parentOf = (span: ReadableSpan) =>
    span.parentSpanContext ? byId.get(span.parentSpanContext.spanId) : undefined
  const pluginOf = (span: ReadableSpan | undefined): string | null => {
    for (let at = span, depth = 0; at && depth < 100; depth++) {
      const plugin = at.attributes['otw.plugin']
      if (typeof plugin === 'string') return plugin
      at = parentOf(at)
    }
    return null
  }
  const depthOf = (span: ReadableSpan): number => {
    let depth = 0
    for (let at = parentOf(span); at && depth < 100; at = parentOf(at)) depth++
    return depth
  }
  const spans: TraceSpan[] = recorded.spans
    .map((span) => ({ span, at: Math.max(0, toMs(span.startTime) - start), depth: depthOf(span) }))
    // Start times are whole milliseconds, so a span and those it starts often tie: parents first.
    .sort((a, b) => a.at - b.at || a.depth - b.depth)
    .map(({ span, at }) => {
      const error = errorOf(span)
      return {
        id: span.spanContext().spanId,
        parentId: span.parentSpanContext?.spanId ?? null,
        name: span.name,
        kind: kindOf(span, span.spanContext().spanId === rootId),
        start: at,
        duration: toMs(span.duration),
        plugin: pluginOf(span),
        attributes: plainAttributes(span),
        ...(error ? { error } : {}),
      }
    })
  const method = methodOf(root)
  const status = attribute(root, 'http.status_code', 'http.response.status_code')
  return {
    id,
    method: typeof method === 'string' ? method : root.name.split(' ')[0] || 'GET',
    route: (attribute(root, 'next.route', 'http.route') as string | null) ?? null,
    path: (attribute(root, 'http.target', 'url.path') as string | null) ?? null,
    status: typeof status === 'number' ? status : status ? Number(status) : null,
    startedAt: start,
    duration: recorded.ended ? toMs((root as ReadableSpan).duration) : null,
    memory: recorded.ended?.memory ?? null,
    spans,
    droppedSpans: recorded.dropped,
  }
}

/**
 * Collects each request's spans into a trace. Requests are recorded only while a plugin has
 * enabled tracing, and kept only when a plugin asks (for a request someone may inspect); the
 * rest are dropped when they end.
 */
export class TraceCollector implements SpanProcessor {
  #enabled = false
  #installed?: Promise<void>
  readonly #recording = new Map<string, Recorded>()
  readonly #kept = new Map<string, Recorded>()
  #listeners: readonly ((request: RequestSummary) => void)[] = []
  #wants: RequestWants = { headers: [], proxied: false }

  /**
   * Reads nothing from a request and changes nothing about what's recorded: it keeps hold of
   * the request's headers while a listener is told about requests, for its summary. A
   * `traceparent` is still ignored, so a visitor can't have a request recorded, or made part of
   * another's trace, by sending one.
   */
  readonly propagator: TextMapPropagator = {
    inject: () => {},
    fields: () => [],
    extract: (parent: Context, carrier: unknown, getter: TextMapGetter<unknown>) =>
      this.#listeners.length > 0 ? parent.setValue(INCOMING, { carrier, getter }) : parent,
  }

  /**
   * Records a request only while tracing is enabled; spans inside it follow their request, as
   * the SDK's ParentBasedSampler has them.
   */
  readonly sampler: Sampler = {
    shouldSample: (parentContext) => {
      const parent = trace.getSpanContext(parentContext)
      const sampled =
        parent && isSpanContextValid(parent)
          ? (parent.traceFlags & TraceFlags.SAMPLED) === TraceFlags.SAMPLED
          : this.#enabled
      return { decision: sampled ? RECORD_AND_SAMPLED : NOT_RECORD }
    },
    toString: () => 'OtwCmsSampler',
  }

  get enabled(): boolean {
    return this.#enabled
  }

  /**
   * Turns recording on or off. Turned on for the first time, it loads OpenTelemetry's SDK when
   * the collector was registered with `registerTracerProvider()`; the promise settles once
   * requests can be recorded.
   */
  setEnabled(enabled: boolean): Promise<void> {
    this.#enabled = enabled
    const install = installers.get(this)
    if (!enabled || !install) return Promise.resolve()
    this.#installed ??= install()
    return this.#installed
  }

  keep(id: string): void {
    const recorded = this.#recording.get(id)
    if (recorded) recorded.kept = true
  }

  /**
   * Who is told when each recorded request ends, with its summary. Set whole, by the kernel
   * once its plugins have set up, so a kernel made again doesn't leave the last one's listeners.
   * With none, a request ending costs what it did.
   */
  setListeners(
    listeners: readonly ((request: RequestSummary) => void)[],
    wants: RequestWants = { headers: [], proxied: false },
  ): void {
    this.#listeners = listeners
    this.#wants = wants
    if (listeners.length > 0) watchConnections()
  }

  get(id: string): RequestTrace | undefined {
    this.#expire()
    const recorded = this.#kept.get(id) ?? this.#recording.get(id)
    return recorded?.kept ? buildTrace(id, recorded) : undefined
  }

  /** Kept traces, newest first: those finished, then those still running. */
  list(): RequestTrace[] {
    this.#expire()
    const running = [...this.#recording].filter(([, recorded]) => recorded.kept)
    return [...this.#kept, ...running].map(([id, recorded]) => buildTrace(id, recorded)).reverse()
  }

  onStart(span: Span, parent?: Context): void {
    if (span.parentSpanContext) return
    const { traceId } = span.spanContext()
    if (this.#recording.size >= MAX_PENDING) {
      const oldest = this.#recording.keys().next().value
      if (oldest !== undefined) this.#recording.delete(oldest)
    }
    this.#recording.set(traceId, {
      root: span,
      spans: [],
      dropped: 0,
      kept: false,
      queries: 0,
      queryTime: 0,
      incoming: parent?.getValue(INCOMING) as Incoming | undefined,
    })
  }

  onEnd(span: ReadableSpan): void {
    const { traceId, spanId } = span.spanContext()
    const recorded = this.#recording.get(traceId) ?? this.#kept.get(traceId)
    if (!recorded) return
    if (recorded.spans.length < MAX_SPANS) recorded.spans.push(span)
    else recorded.dropped++
    if (spanId !== recorded.root.spanContext().spanId) {
      if (this.#listeners.length > 0 && span.attributes['otw.kind'] === 'query') {
        recorded.queries++
        recorded.queryTime += toMs(span.duration)
      }
      return
    }

    this.#recording.delete(traceId)
    recorded.root = span
    if (this.#listeners.length > 0) {
      const summary = buildSummary(traceId, span, recorded, this.#wants)
      if (summary) for (const listener of this.#listeners) listener(summary)
    }
    if (!recorded.kept) return
    const { heapUsed, rss } = process.memoryUsage()
    recorded.ended = { memory: { heapUsed, rss } }
    recorded.keptAt = Date.now()
    this.#kept.set(traceId, recorded)
    this.#expire()
  }

  #expire(): void {
    const cutoff = Date.now() - KEPT_FOR_MS
    for (const [id, recorded] of this.#kept) {
      if (this.#kept.size > MAX_KEPT || (recorded.keptAt ?? 0) < cutoff) this.#kept.delete(id)
      else break
    }
  }

  forceFlush(): Promise<void> {
    return Promise.resolve()
  }

  shutdown(): Promise<void> {
    this.#recording.clear()
    this.#kept.clear()
    return Promise.resolve()
  }
}

/**
 * Makes `collector` the process's OpenTelemetry tracer provider, with the context manager spans
 * need to nest. Returns false, changing nothing, when another provider was registered first.
 *
 * What's registered here is a stand-in: the SDK, about 25 MB, loads only once the collector is
 * enabled, so a site with no plugin that traces never loads it. Until then, spans are no-ops.
 *
 * Its propagator reads no trace context: a `traceparent` header on an incoming request is
 * ignored, so every request is a root of its own, recorded only when the collector's sampler
 * says so. With one that did, anyone could have a request recorded by sending a sampled header,
 * and the collector, which collects roots, would miss requests from proxies that add one. It
 * only keeps hold of the request's headers for a listener's summary (see `propagator`).
 */
export function registerTracerProvider(collector: TraceCollector): boolean {
  const provider = new ProxyTracerProvider()
  if (!trace.setGlobalTracerProvider(provider)) return false
  installers.set(collector, async () => {
    const [{ TracerProvider }, { AsyncLocalStorageContextManager }] = await Promise.all([
      import('@opentelemetry/sdk-trace'),
      import('@opentelemetry/context-async-hooks'),
    ])
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
    propagation.setGlobalPropagator(collector.propagator)
    provider.setDelegate(
      new TracerProvider({ sampler: collector.sampler, spanProcessors: [collector] }),
    )
  })
  return true
}
