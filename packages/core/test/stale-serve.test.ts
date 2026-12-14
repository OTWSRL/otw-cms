import { describe, expect, it } from 'vitest'
import { staleServeNotice } from '../src/updates'

// An update from the admin builds a new release and switches to it. The `cms serve` that did
// so is the site's own install on the server, which nothing replaced: its proxy and its update
// steps go on being the older version's. Only the site, which is the newer of the two, can
// say so; the older `cms serve` doesn't know what a later version would have it say.

describe('what a site says of the cms serve in front of it', () => {
  it('is nothing when cms serve is the site’s version, or newer', () => {
    expect(staleServeNotice('1.26.0', '1.26.0')).toBeNull()
    expect(staleServeNotice('1.26.1', '1.26.0')).toBeNull()
    expect(staleServeNotice('2.0.0', '1.99.9')).toBeNull()
    // Ten is more than nine, as numbers.
    expect(staleServeNotice('1.10.0', '1.9.0')).toBeNull()
  })

  it('is that cms serve is older, with both versions and what to do', () => {
    const said = staleServeNotice('1.26.0', '1.27.1')
    expect(said).toContain('cms serve itself is version 1.26.0, and this site is 1.27.1')
    expect(said).toContain('install in the site’s folder')
    expect(said).toContain('start cms serve again')
    expect(staleServeNotice('1.9.0', '1.10.0')).not.toBeNull()
    expect(staleServeNotice('1.26.0', '1.26.1')).not.toBeNull()
  })

  it('takes a cms serve that doesn’t say its version for one from before it could', () => {
    // The very update that brings this version in is run by such a one.
    const said = staleServeNotice(undefined, '1.26.0')
    expect(said).toContain('cms serve itself is from before 1.26.0, and this site is 1.26.0')
    expect(said).toContain('start cms serve again')
  })
})
