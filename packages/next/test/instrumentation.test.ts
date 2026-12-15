import type * as Core from '@otwdesign/core'
import { afterEach, expect, it, vi } from 'vitest'

// Next.js compiles the site's instrumentation.ts for the Edge runtime too, where the CMS's
// Node-only code (node:crypto, process.memoryUsage) must stay out.
const loaded = vi.hoisted(() => ({ tracing: false }))
vi.mock('../src/runtime/tracing', () => {
  loaded.tracing = true
  return { registerTracing: vi.fn() }
})
// The rest of the core as it is; the one call is watched.
const watched = vi.hoisted(() => ({ calls: 0 }))
vi.mock('@otwdesign/core', async (original) => ({
  ...(await original<typeof Core>()),
  watchClientAddresses: () => {
    watched.calls++
  },
}))

// What it asks of the `cms serve` in front of it is watched, and asks nobody.
const stale = vi.hoisted(() => ({ calls: [] as [unknown, unknown][] }))
vi.mock('../src/runtime/updates', () => ({
  sayStaleServe: async (env: unknown, version: unknown) => {
    stale.calls.push([env, version])
  },
}))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
  loaded.tracing = false
  watched.calls = 0
  stale.calls.length = 0
})

it('asks, as the server starts, whether the cms serve in front of it is older than the site', async () => {
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  const { register } = await import('../src/instrumentation')
  await register()
  const { CORE_VERSION } = await import('@otwdesign/core')
  // With the site's own environment, where cms serve put its address, and the site's version.
  expect(stale.calls).toEqual([[process.env, CORE_VERSION]])
  vi.stubEnv('NEXT_RUNTIME', 'edge')
  await register()
  expect(stale.calls).toHaveLength(1)
})

it('loads nothing Node-only on the Edge runtime', async () => {
  vi.stubEnv('NEXT_RUNTIME', 'edge')
  const { register } = await import('../src/instrumentation')
  await register()
  expect(loaded.tracing).toBe(false)
})

it('installs tracing on the Node.js runtime', async () => {
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  const { register } = await import('../src/instrumentation')
  await register()
  const { registerTracing } = await import('../src/runtime/tracing')
  expect(registerTracing).toHaveBeenCalledOnce()
})

it('notes each request’s connection from the server’s start, so the first is counted like the rest', async () => {
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  const { register } = await import('../src/instrumentation')
  expect(watched.calls).toBe(0)
  await register()
  expect(watched.calls).toBe(1)
  // On the Edge runtime there is no server of Node's to watch.
  vi.stubEnv('NEXT_RUNTIME', 'edge')
  await register()
  expect(watched.calls).toBe(1)
})

it('says what the proxy settings leave wrong when the server starts, before any request', async () => {
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  vi.stubEnv('CMS_TRUST_PROXY', '1')
  vi.stubEnv('CMS_ADDRESS_HEADER', '')
  vi.stubEnv('VERCEL', '')
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const { forgetProxySettingsSaid } = await import('../src/runtime/settings')
    forgetProxySettingsSaid()
    const { register } = await import('../src/instrumentation')
    await register()
    // No kernel has booted and no request has come: the line is in the start's own log.
    expect(said.mock.calls.map(([line]) => String(line))).toEqual([
      expect.stringMatching(/^\[cms\] The site is behind a proxy it trusts .*names no header/),
    ])
    // A second start of the same process's code, as each route bundle makes, says no more.
    await register()
    expect(said).toHaveBeenCalledTimes(1)
    forgetProxySettingsSaid()
  } finally {
    said.mockRestore()
  }
})

it('says nothing at start where the settings are in order', async () => {
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  vi.stubEnv('CMS_TRUST_PROXY', '1')
  vi.stubEnv('CMS_ADDRESS_HEADER', 'x-forwarded-for')
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const { forgetProxySettingsSaid } = await import('../src/runtime/settings')
    forgetProxySettingsSaid()
    const { register } = await import('../src/instrumentation')
    await register()
    expect(said).not.toHaveBeenCalled()
    forgetProxySettingsSaid()
  } finally {
    said.mockRestore()
  }
})
