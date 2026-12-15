import type { ApiKey } from '@otwdesign/sdk'
import { describe, expect, it, vi } from 'vitest'

// The screen is a server component; here only what it says of a key is read.
vi.mock('server-only', () => ({}))
import { from, works } from '../src/admin/screens/api-keys'

// A key made before 1.26.0 may be limited to this server or a private network. No caller is
// taken to come from there any more, so the screen says what such a key still does.

const key = (allowedAddresses: string[], expiresAt: Date | null = null): ApiKey =>
  ({
    id: 'k1',
    userId: 'u1',
    name: 'Job',
    prefix: 'otw_abcd',
    scopes: ['shop.orders:read'],
    allowedAddresses,
    expiresAt,
    lastUsedAt: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
  }) as ApiKey

describe('a key on Users › API Keys', () => {
  it('works from nowhere where its list names only private addresses, and says what to do', () => {
    for (const list of [['127.0.0.1'], ['::1', '10.0.0.0/8'], ['192.168.1.0/24', 'fd00::/8']]) {
      expect(works(key(list)), list.join(' ')).toBe(
        'From nowhere: its list names only addresses that aren’t the internet’s (this server, private networks, documentation and other kept ranges), which no list takes any more. Make a key without a list for a caller on the server.',
      )
    }
    // A public address beside them: it still works from there.
    expect(works(key(['127.0.0.1', '1.2.3.9']))).toBe('Until revoked')
    expect(works(key([]))).toBe('Until revoked')
    // An expired key is expired first.
    expect(works(key(['127.0.0.1'], new Date('2026-01-01')), Date.parse('2026-12-15'))).toBe(
      'Expired',
    )
    expect(works(key(['1.2.3.9'], new Date('2027-01-01')), Date.parse('2026-12-15'))).toBe(
      'Until 2027-01-01',
    )
  })

  it('marks each entry of its list that no caller matches any more', () => {
    expect(from(key([]))).toBe('Anywhere')
    expect(from(key(['1.2.3.0/24', '2a01:4f8::1']))).toBe('1.2.3.0/24, 2a01:4f8::1')
    expect(from(key(['127.0.0.1', '1.2.3.9', '10.0.0.0/8']))).toBe(
      '127.0.0.1 (not the internet’s: no longer taken), 1.2.3.9, 10.0.0.0/8 (not the internet’s: no longer taken)',
    )
    // A range that takes such addresses in and public ones too still matches the public
    // ones: it is not marked, and the key works from there (round six's K2-1 and K3-4).
    expect(from(key(['0.0.0.0/0']))).toBe('0.0.0.0/0')
    expect(from(key(['::/0', '192.0.0.0/8']))).toBe('::/0, 192.0.0.0/8')
    expect(works(key(['0.0.0.0/0']))).toBe('Until revoked')
    expect(works(key(['2000::/3']))).toBe('Until revoked')
    // Documentation and benchmarking ranges are nobody's address: marked, as private ones are.
    expect(from(key(['203.0.113.0/24', '2001:2::/48']))).toBe(
      '203.0.113.0/24 (not the internet’s: no longer taken), 2001:2::/48 (not the internet’s: no longer taken)',
    )
    expect(works(key(['203.0.113.0/24', '10.0.0.0/8']))).toContain('From nowhere')
    // A range across two such blocks matches nobody too: multicast and the reserved block
    // beside it (round seven's l2, finding 5).
    expect(works(key(['224.0.0.0/3']))).toContain('From nowhere')
    expect(works(key(['2002::/16', '4000::/2']))).toContain('From nowhere')
  })
})
