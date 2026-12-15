import { channel } from 'node:diagnostics_channel'
import { describe, expect, it, vi } from 'vitest'
import { createDb, memoryLogger, tempDir } from './helpers'

// A site's instrumentation starts noting each request's connection when its server starts.
// A kernel booted without one (a script, a custom server) starts it itself.

describe('a kernel booted where nothing else noted connections', () => {
  it('notes them itself, from its boot on', async () => {
    // A copy of the modules of its own, as a process of its own would have: nothing that
    // another test started is watching for it.
    delete (globalThis as { __otwConnections?: unknown }).__otwConnections
    vi.resetModules()
    const { createKernel } = await import('../src/kernel')
    const { readAddress } = await import('../src/client-address')
    const started = channel('http.server.request.start')
    const arrive = (remoteAddress: string) => {
      started.publish({ request: { headers: {}, socket: { remoteAddress } } })
      return readAddress(new Headers(), false).address
    }
    expect(arrive('203.0.113.7')).toBeNull()
    await createKernel({
      db: createDb(),
      logger: memoryLogger(),
      strict: true,
      passwordHashing: 'fast',
      uploads: { dir: tempDir() },
      plugins: [],
    })
    expect(arrive('203.0.113.8')).toBe('203.0.113.8')
  })
})
