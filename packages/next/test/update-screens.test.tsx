import type { Kernel, UpdateOverview } from '@otwdesign/core'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { CannotInstall } from '../src/admin/screens/plugin-install'
import { ManualUpdates, ServeUpdates } from '../src/admin/screens/updates'

// The screens' modules reach the site's kernel, which only a server may load.
vi.mock('server-only', () => ({}))

// What the admin tells an owner to type on the server. The package named `cms` on npm is
// someone else's: a screen that said `npx cms update` would send every owner who read it to
// that package, with the site's database address and secret in the environment.

const kernel = {
  brand: { name: 'OTW CMS' },
  coreVersion: '1.26.0',
  actionUrl: (plugin: string, action: string) => `/api/p/${plugin}/actions/${action}`,
} as unknown as Kernel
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
      'npx otw-cms serve',
      'npx otw-cms update --check',
      'npx otw-cms update',
      'npx otw-cms migrate',
    ]) {
      expect(said, typed).toContain(typed)
    }
  })

  it('says never to type the other name, and whose it is', () => {
    expect(said).toContain(
      'The command is otw-cms , never npx cms : the package named cms on npm is someone else’s.',
    )
    // Outside that sentence, no line names the bare `cms` after a runner.
    const rest = said.replace('never npx cms', '')
    expect(rest).not.toMatch(/\b(npx|bunx|pnpm|yarn)\s+cms\b(?!-)/)
    expect(rest).not.toMatch(/(^|\s)cms (update|migrate|generate|plugin)\b/)
  })
})

describe('the Updates screen of a site under cms serve', () => {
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
  const screen = (serveVersion?: string) =>
    text(renderToStaticMarkup(<ServeUpdates kernel={kernel} overview={overview(serveVersion)} />))

  it('says when cms serve itself is older than the site it serves, and what to do', () => {
    // After an update from the admin the proxy in front of the site is still the old one.
    for (const older of [undefined, '1.25.0']) {
      const said = screen(older)
      expect(said, String(older)).toContain('cms serve itself is older than this site')
      expect(said).toContain('install in the site’s folder')
      expect(said).toContain('start cms serve again')
      expect(said).toContain('Until then the proxy in front of the site is the older one.')
    }
    expect(screen()).toContain('cms serve itself is from before 1.26.0, and this site is 1.26.0')
    expect(screen('1.25.0')).toContain('cms serve itself is version 1.25.0')
  })

  it('says nothing of it where the two are the same version, or cms serve is the newer', () => {
    for (const same of ['1.26.0', '1.27.1']) {
      expect(screen(same), same).not.toContain('cms serve itself')
    }
  })
})

describe('the Add Plugins screen of a site that can’t add one from the admin', () => {
  it('names the command by the name that is the project’s on npm', () => {
    const said = text(renderToStaticMarkup(<CannotInstall />))
    expect(said).toContain('runs npx otw-cms plugin add with the plugin’s package name')
    expect(said).not.toMatch(/\b(npx|bunx)\s+cms\b(?!-)/)
  })
})
