import type { Kernel, UpdateOverview } from '@otwdesign/core'
import type { User } from '@otwdesign/sdk'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { CannotInstall } from '../src/admin/screens/plugin-install'
import { StaleServe } from '../src/admin/screen'
import { ManualUpdates, ServeUpdates } from '../src/admin/screens/updates'
import { updateOverview } from '../src/admin/update-overview'

// The screens' modules reach the site's kernel, which only a server may load.
vi.mock('server-only', () => ({}))

// What the admin tells an owner to type on the server. The package named `cms` on npm is
// someone else's: a screen that said `npx cms update` would send every owner who read it to
// that package, with the site's database address and secret in the environment.

const kernel = { brand: { name: 'OTW CMS' }, coreVersion: '1.26.0' } as unknown as Kernel
/** A screen's words, as a person reads them. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&apos;/g, '’')
    .replace(/\s+/g, ' ')

describe('the Updates screen of a site that can’t update itself', () => {
  const said = text(renderToStaticMarkup(<ManualUpdates kernel={kernel} />))

  it('names every command by the name that is the project’s on npm', () => {
    for (const typed of [
      'node cms.mjs serve',
      'node cms.mjs update --check',
      'node cms.mjs update',
      'node cms.mjs migrate',
    ]) {
      expect(said, typed).toContain(typed)
    }
  })

  it('says never to type the other name, and whose it is', () => {
    expect(said).toContain(
      'Start the command through the site’s own file, node cms.mjs , never as npx cms : the package named cms on npm is someone else’s.',
    )
    // Outside that sentence, no line names the bare `cms` after a runner.
    const rest = said.replace('never as npx cms', '')
    expect(rest).not.toMatch(/\b(npx|bunx|pnpm|yarn)\s+cms\b(?!-)/)
    expect(rest).not.toMatch(/(^|\s)cms (update|migrate|generate|plugin)\b/)
  })
})

describe('every admin screen of a site under cms serve', () => {
  const overview = (serveVersion?: string): Extract<UpdateOverview, { channel: 'serve' }> => ({
    channel: 'serve',
    ...(serveVersion ? { serveVersion } : {}),
    database: 'postgres',
    current: null,
    releases: [],
    autoUpdate: 'off',
    lastCheck: null,
    job: null,
  })
  const notice = (given: UpdateOverview | null) =>
    text(renderToStaticMarkup(<StaleServe overview={given} siteVersion="1.26.0" />))

  it('says when cms serve itself is older than the site it serves, and what to do', () => {
    // After an update from the admin the proxy in front of the site is still the old one,
    // and whoever makes an API key in that window is not on the Updates screen.
    for (const older of [undefined, '1.25.0']) {
      const said = notice(overview(older))
      expect(said, String(older)).toContain('cms serve itself is older than this site')
      expect(said).toContain('install in the site’s folder')
      expect(said).toContain('start cms serve again')
      expect(said).toContain('Until then the proxy in front of the site is the older one.')
    }
    expect(notice(overview())).toContain(
      'cms serve itself is from before 1.26.0, and this site is 1.26.0',
    )
    expect(notice(overview('1.25.0'))).toContain('cms serve itself is version 1.25.0')
  })

  it('says nothing where the two are the same version, cms serve is the newer, or there is none', () => {
    for (const same of ['1.26.0', '1.27.1']) expect(notice(overview(same)), same).toBe('')
    // Not under cms serve, and for someone who may not run updates (no answer is asked for them).
    expect(notice({ channel: 'none' })).toBe('')
    expect(notice({ channel: 'github', repository: 'a/b', runsUrl: 'https://example.test' })).toBe(
      '',
    )
    expect(notice(null)).toBe('')
  })
})

describe('the Updates screen after a check that failed', () => {
  it('claims nothing the check didn’t find, and still shows its warnings', () => {
    // "The last check failed" stood beside "You have the latest version" and "Your plugins
    // are all up to date": nothing was learnt (round eight's m3, finding 2).
    const serving = {
      ...kernel,
      actionUrl: (plugin: string, name: string) => `/admin/action/${plugin}/${name}`,
    } as unknown as Kernel
    const note = 'This release is from before 1.26.0.'
    const said = (error?: string) =>
      text(
        renderToStaticMarkup(
          <ServeUpdates
            kernel={serving}
            overview={{
              channel: 'serve',
              database: 'postgres',
              current: null,
              releases: [],
              autoUpdate: 'off',
              lastCheck: {
                at: '2026-12-17T09:00:00.000Z',
                core: null,
                plugins: [],
                warnings: [note],
                blockers: [],
                ...(error ? { error } : {}),
              },
              job: null,
            }}
          />,
        ),
      )
    const failed = said('npm didn’t answer in 60 seconds')
    expect(failed).toContain('The last check failed')
    expect(failed).not.toContain('latest version')
    expect(failed).not.toContain('up to date')
    expect(failed).toContain('You have OTW CMS 1.26.0.')
    expect(failed).toContain(note)
    // A check that answered says what it found.
    const answered = said()
    expect(answered).toContain('You have the latest version of OTW CMS 1.26.0.')
    expect(answered).toContain('Your plugins are all up to date.')
    expect(answered).toContain(note)
  })
})

describe('the Updates screen’s releases', () => {
  it('offers no Roll back to a release from before 1.26.0, and says it is done by hand', () => {
    // cms serve refuses it (round nine's n3): a button that only says no is no button.
    const serving = {
      ...kernel,
      actionUrl: (plugin: string, name: string) => `/admin/action/${plugin}/${name}`,
    } as unknown as Kernel
    const release = (id: string, version: string, status: 'live' | 'previous') => ({
      id,
      createdAt: '2026-10-30T09:00:00.000Z',
      versions: { '@otwdesign/next': version },
      status,
    })
    const html = renderToStaticMarkup(
      <ServeUpdates
        kernel={serving}
        overview={{
          channel: 'serve',
          database: 'postgres',
          current: release('r2', '1.26.0', 'live'),
          releases: [
            release('r0', '1.25.0', 'previous'),
            release('r1', '1.26.0', 'previous'),
            release('r2', '1.26.0', 'live'),
          ],
          autoUpdate: 'off',
          lastCheck: null,
          job: null,
        }}
      />,
    )
    expect(text(html)).toContain('Previous, from before 1.26.0: roll back to it by hand')
    expect(html.match(/Roll back to this release/g)).toHaveLength(1)
    expect(html).toContain('value="r1"')
    expect(html).not.toContain('value="r0"')
  })
})

describe('who is told what cms serve says', () => {
  it('is someone who may update the site, and nobody else is even asked for', async () => {
    // The overview names releases, versions and cms serve's own state: a role without the
    // capability is shown no notice and no overview (round five's J3-8, round six's K3-10).
    const asked: string[] = []
    const site = {
      can: (user: User, capability: string) =>
        capability === 'core.manage_updates' && user.role === 'administrator',
      updates: {
        overview: async () => {
          asked.push('overview')
          return { channel: 'serve' } as UpdateOverview
        },
      },
    } as unknown as Kernel
    const person = (role: string) => ({ id: role, role }) as unknown as User
    for (const role of ['editor', 'author', 'subscriber', 'shop_manager']) {
      expect(await updateOverview(site, person(role)), role).toBeNull()
    }
    expect(asked).toEqual([])
    expect(await updateOverview(site, person('administrator'))).toEqual({ channel: 'serve' })
    expect(asked).toEqual(['overview'])
  })
})

describe('the Add Plugins screen of a site that can’t add one from the admin', () => {
  it('names the command by the name that is the project’s on npm', () => {
    const said = text(renderToStaticMarkup(<CannotInstall />))
    expect(said).toContain('runs node cms.mjs plugin add with the plugin’s package name')
    expect(said).not.toMatch(/\b(npx|bunx)\s+cms\b(?!-)/)
  })
})
