import { channel } from 'node:diagnostics_channel'
import { trace } from '@opentelemetry/api'
import { TracerProvider } from '@opentelemetry/sdk-trace'
import { afterEach, expect, it, vi } from 'vitest'
import { cmsTracing, traceCollector } from '../src/runtime/tracing'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

// The handbook's recipe for a site that sets up OpenTelemetry itself (Hosting › Tracing): its
// own tracer provider with the CMS's span processor, then the CMS's own register(). Without that
// last call nothing noted which connection a request came from until the kernel booted, so the
// first visitor was counted as unknown and nothing was said at start (round five's J2-5).
it('keeps the site’s tracer provider and still does the rest of the CMS’s start', async () => {
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  vi.stubEnv('CMS_TRUST_PROXY', '1')
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const started = channel('http.server.request.start')
  expect(started.hasSubscribers).toBe(false)

  const cms = cmsTracing()
  const provider = new TracerProvider({ spanProcessors: [cms.spanProcessor] })
  trace.setGlobalTracerProvider(provider)
  const { register } = await import('../src/instrumentation')
  await register()

  // The site's provider stays, with the CMS's processor in it, and nothing says tracing is off.
  expect(traceCollector()).toBe(cms.spanProcessor)
  expect(warned).not.toHaveBeenCalled()
  // Connections are noted from the server's start, and the proxy settings are said at start.
  expect(started.hasSubscribers).toBe(true)
  expect(said).toHaveBeenCalledWith(expect.stringContaining('CMS_ADDRESS_HEADER'))
})
