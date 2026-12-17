import { describe, expect, it } from 'vitest'
import { isPublicAddress, rangeHasNoPublic } from '../src/public-address'
import { connectionNote, readConnectionNote, socketAddress } from '../src/tracing'

// Protections round ten's reviewers removed one at a time without any test failing (o1's N11,
// o2's finding 6). Each test here fails where its protection is taken out.

describe('the documentation range 3fff::/20', () => {
  it('is no visitor’s address, and a list may not name it', () => {
    // A survivor three rounds running (round ten's o2, finding 6).
    for (const address of ['3fff::1', '3fff:fff:ffff:ffff::1']) {
      expect(isPublicAddress(address), address).toBe(false)
    }
    expect(rangeHasNoPublic('3fff::', 20)).toBe(true)
    // Just past it, the internet again.
    expect(isPublicAddress('3fff:1000::1')).toBe(true)
  })
})

describe('the note taken as a request arrives', () => {
  it('records X-Forwarded-Proto apart from -For and -Host', () => {
    // Never noted, nginx's two-line block (Host, X-Forwarded-Proto) carried nothing of a
    // proxy's (round ten's o1, N11; o2, finding 6).
    expect(
      readConnectionNote(connectionNote('127.0.0.1', { 'x-forwarded-proto': 'https' })),
    ).toEqual({
      address: '127.0.0.1',
      forwardedFor: false,
      forwardedHost: false,
      forwardedProto: true,
    })
    expect(readConnectionNote(connectionNote('127.0.0.1', {}))).toMatchObject({
      forwardedProto: false,
    })
  })

  it('takes a socket with no address for this machine only where it is a unix socket', () => {
    // A TCP connection reset before it was read has no address: it is nobody, never ::1
    // (round seven's reset connections; round ten's o2, finding 6).
    const tcp = {
      remoteAddress: undefined,
      server: { address: () => ({ address: '0.0.0.0', port: 3000 }) },
    }
    expect(socketAddress(tcp as never)).toBeUndefined()
    const unix = { remoteAddress: undefined, server: { address: () => '/run/site.sock' } }
    expect(socketAddress(unix as never)).toBe('::1')
  })
})
