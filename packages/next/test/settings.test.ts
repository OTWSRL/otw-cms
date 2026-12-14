import { describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import {
  activePluginsFromEnv,
  framesNotice,
  migrationModeFromEnv,
  uploadsFromEnv,
} from '../src/runtime/settings'

describe('activePluginsFromEnv', () => {
  it('leaves activation to the database when unset or blank', () => {
    expect(activePluginsFromEnv({})).toBeUndefined()
    expect(activePluginsFromEnv({ CMS_ACTIVE_PLUGINS: '  ' })).toBeUndefined()
  })

  it('parses a comma-separated list', () => {
    expect(activePluginsFromEnv({ CMS_ACTIVE_PLUGINS: 'commerce, commerce-stripe,,' })).toEqual([
      'commerce',
      'commerce-stripe',
    ])
  })
})

describe('migrationModeFromEnv', () => {
  it('migrates at startup unless told the deploy does it', () => {
    expect(migrationModeFromEnv({})).toBe('startup')
    expect(migrationModeFromEnv({ CMS_MIGRATIONS: ' ' })).toBe('startup')
    expect(migrationModeFromEnv({ CMS_MIGRATIONS: 'deploy' })).toBe('deploy')
  })

  it('refuses a value it doesn’t know, rather than guessing', () => {
    expect(() => migrationModeFromEnv({ CMS_MIGRATIONS: 'never' })).toThrow(
      'CMS_MIGRATIONS must be "startup" or "deploy", not "never"',
    )
  })
})

describe('uploadsFromEnv', () => {
  it('keeps uploads in .data/uploads, up to 64 MB each, unless told otherwise', () => {
    expect(uploadsFromEnv({})).toEqual({
      dir: resolve('.data/uploads'),
      maxBytes: 64 * 1024 * 1024,
    })
    expect(uploadsFromEnv({ CMS_UPLOADS_DIR: '/srv/uploads', CMS_MAX_UPLOAD_MB: '0.5' })).toEqual({
      dir: '/srv/uploads',
      maxBytes: 512 * 1024,
    })
  })

  it('refuses a limit that isn’t a size', () => {
    for (const value of ['0', '-1', '64MB', '20000']) {
      expect(() => uploadsFromEnv({ CMS_MAX_UPLOAD_MB: value })).toThrow('CMS_MAX_UPLOAD_MB')
    }
  })
})

describe('framesNotice', () => {
  it('says nothing while CMS_FRAMES is what the site was built with', () => {
    expect(framesNotice({}, 'own')).toBeNull()
    expect(framesNotice({ CMS_FRAMES: 'any' }, 'any')).toBeNull()
    // Only the one word frees a site's pages, at build and at start alike.
    expect(framesNotice({ CMS_FRAMES: 'none' }, 'own')).toBeNull()
  })

  it('says the site is still open to frames when the variable was taken away after the build', () => {
    expect(framesNotice({}, 'any')).toMatch(/they still can.*Build it again without CMS_FRAMES/)
    expect(framesNotice({ CMS_FRAMES: 'own' }, 'any')).toMatch(/they still can/)
  })

  it('says the site is still closed when the variable was only set where it starts', () => {
    expect(framesNotice({ CMS_FRAMES: 'any' }, 'own')).toMatch(
      /still can’t.*Build it again with CMS_FRAMES=any/,
    )
  })

  it('says nothing for a site withCms() didn’t build', () => {
    expect(framesNotice({ CMS_FRAMES: 'any' }, undefined)).toBeNull()
    expect(framesNotice({}, '')).toBeNull()
  })
})
