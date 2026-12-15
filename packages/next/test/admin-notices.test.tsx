import type { UpdateOverview } from '@otwdesign/core'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

// What every screen of the admin shows above its own content. Its parts reach the site's
// kernel and the signed-in user, which stand in here.

vi.mock('server-only', () => ({}))
const state = vi.hoisted(() => ({
  overview: null as unknown,
  asked: [] as unknown[],
}))
const kernel = {
  coreVersion: '1.26.0',
  databaseUpdates: [],
  can: () => true,
  plugins: () => [],
  actionUrl: () => '/api/p/core/actions/x',
}
const user = { id: 'u1', email: 'admin@site.test' }
vi.mock('../src/runtime/kernel', () => ({ getKernel: async () => kernel }))
vi.mock('../src/runtime/session', () => ({ getCurrentUser: async () => user }))
vi.mock('../src/admin/update-overview', () => ({
  updateOverview: async (...given: unknown[]) => {
    state.asked.push(given)
    return state.overview
  },
}))

const { AdminNotices, StaleServe } = await import('../src/admin/screen')

/** Every element of a tree, as it was returned and before anything renders it. */
function elementsOf(node: ReactNode): ReactElement[] {
  if (Array.isArray(node)) return node.flatMap(elementsOf)
  if (!isValidElement(node)) return []
  const { children } = node.props as { children?: ReactNode }
  return [node, ...elementsOf(children)]
}

describe('the notices on every admin screen', () => {
  it('carry the word about an older cms serve, from the answer the menu’s counts came from', async () => {
    const overview: UpdateOverview = {
      channel: 'serve',
      serveVersion: '1.25.0',
      database: 'postgres',
      current: null,
      releases: [],
      autoUpdate: 'off',
      lastCheck: null,
      job: null,
    }
    state.overview = overview
    const stale = elementsOf(await AdminNotices()).filter((element) => element.type === StaleServe)
    expect(stale).toHaveLength(1)
    expect(stale[0]!.props).toEqual({ overview, siteVersion: '1.26.0' })
    // Asked as the menu asks it: of this kernel, for this user, who may or may not run updates.
    expect(state.asked).toEqual([[kernel, user]])
  })
})
