import type { SigningApi } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import { createFlashCodec } from '../src/flash'
import { createSigner } from '../src/signing'
import { bootKernel, plugin } from './helpers'

const SECRET = 'a-test-site-secret'

/** A site with a shop and a school, each keeping the signing it was handed. */
async function site(secret = SECRET) {
  const seen: Record<string, SigningApi> = {}
  const keeper = (id: string) =>
    plugin(id, {
      setup(cms) {
        seen[id] = cms.signing
      },
    })
  await bootKernel({ plugins: [keeper('shop'), keeper('school')], secret })
  return seen as { shop: SigningApi; school: SigningApi }
}

describe('a plugin’s signatures', () => {
  it('are 43 characters safe in an address, the same each time for the same value', async () => {
    const { shop } = await site()
    const signature = shop.sign('order-link:7f3c1e0a')
    expect(signature).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(shop.sign('order-link:7f3c1e0a')).toBe(signature)
    expect(shop.verify('order-link:7f3c1e0a', signature)).toBe(true)
    // Any text is signed as it is: nothing is tidied on the way.
    for (const value of ['', ' ', 'ü ☕ \n', 'a'.repeat(4096)]) {
      expect(shop.verify(value, shop.sign(value)), JSON.stringify(value.slice(0, 8))).toBe(true)
    }
  })

  it('pass for the value they were made for and no other', async () => {
    const { shop } = await site()
    const signature = shop.sign('order-link:1')
    for (const value of ['order-link:2', 'order-link:1 ', 'Order-link:1', 'order-full:1', '']) {
      expect(shop.verify(value, signature), value).toBe(false)
    }
  })

  it('are one plugin’s own: another’s never passes for it', async () => {
    const { shop, school } = await site()
    expect(school.sign('order-link:1')).not.toBe(shop.sign('order-link:1'))
    expect(shop.verify('order-link:1', school.sign('order-link:1'))).toBe(false)
    expect(school.verify('order-link:1', shop.sign('order-link:1'))).toBe(false)
  })

  it('are one site’s own, and the same again once the site restarts', async () => {
    const first = await site()
    const again = await site()
    const other = await site('another-site-secret')
    expect(again.shop.sign('x')).toBe(first.shop.sign('x'))
    expect(other.shop.verify('x', first.shop.sign('x'))).toBe(false)
  })

  it('pass only as they were written', async () => {
    const { shop } = await site()
    const signature = shop.sign('order-link:1')
    const flipped = signature.at(-1) === 'A' ? 'B' : 'A'
    for (const changed of [
      // Spellings a decoder would read as the same bytes.
      `${signature}=`,
      `${signature}\n`,
      ` ${signature}`,
      signature.replace(/-/g, '+').replace(/_/g, '/'),
      // And what simply isn't it.
      signature.slice(0, -1),
      `${signature.slice(0, -1)}${flipped}`,
      signature.toUpperCase() === signature ? signature.toLowerCase() : signature.toUpperCase(),
      `${signature}${signature}`,
      '',
    ]) {
      if (changed === signature) continue
      expect(shop.verify('order-link:1', changed), JSON.stringify(changed)).toBe(false)
    }
  })

  it('say no, and never throw, to what isn’t a signature or a value at all', async () => {
    const { shop } = await site()
    const signature = shop.sign('x')
    for (const given of [null, undefined, 5, {}, [signature], true, Symbol('s'), () => signature]) {
      expect(shop.verify('x', given)).toBe(false)
    }
    for (const value of [null, undefined, 5, {}, ['x']]) {
      expect(shop.verify(value as never, signature)).toBe(false)
    }
    expect(shop.verify('a'.repeat(4097), signature)).toBe(false)
  })

  it('aren’t made for what isn’t text, or is too long to be a link’s', async () => {
    const { shop } = await site()
    for (const value of [null, undefined, 5, {}, ['x']]) {
      expect(() => shop.sign(value as never)).toThrow(TypeError)
    }
    expect(() => shop.sign('a'.repeat(4097))).toThrow(RangeError)
  })

  it('are nothing core’s own signing accepts, and accept nothing of core’s', () => {
    // A one-time message's signature is made with the site's secret itself.
    const flash = createFlashCodec(SECRET)
    const [payload, flashSignature] = flash.encode({ kind: 'notice', message: 'Saved.' }).split('.')
    const shop = createSigner(SECRET, 'shop')
    expect(shop.verify(payload!, flashSignature)).toBe(false)
    // And a plugin can't write one: its signature over a message's payload isn't the site's.
    expect(flash.decode(`${payload}.${shop.sign(payload!)}`)).toBeNull()
    // The key is worked out from the secret and the id, never the two run together: a site
    // whose secret ends as a plugin's id begins shares no key with another.
    expect(createSigner('abc', 'd').sign('v')).not.toBe(createSigner('ab', 'cd').sign('v'))
    // Nor does a plugin named like the purpose get another plugin's key.
    expect(createSigner(SECRET, 'shop\0x').sign('v')).not.toBe(
      createSigner(SECRET, 'shop').sign('\0xv'),
    )
  })
})
