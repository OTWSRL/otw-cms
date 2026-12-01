import { createHmac, timingSafeEqual } from 'node:crypto'
import type { SigningApi } from '@otwdesign/sdk'

/** The longest value signed: a link's worth, and no more than a signature should cover. */
const MAX_VALUE = 4096

/**
 * A plugin's own signatures. The key is made from the site's secret and the plugin's id, so a
 * signature one plugin made never passes for another's, nor for anything core signs with the
 * secret itself.
 */
export function createSigner(secret: string, pluginId: string): SigningApi {
  const key = createHmac('sha256', secret).update(`plugin-signing\0${pluginId}`).digest()
  const signatureOf = (value: string) => createHmac('sha256', key).update(value).digest('base64url')

  return {
    sign(value) {
      if (typeof value !== 'string') throw new TypeError('A value to sign is text')
      if (value.length > MAX_VALUE) {
        throw new RangeError(`A value to sign is up to ${MAX_VALUE} characters`)
      }
      return signatureOf(value)
    },
    verify(value, signature) {
      if (typeof value !== 'string' || value.length > MAX_VALUE) return false
      if (typeof signature !== 'string') return false
      // Compared as written: decoding first would let one signature pass in two spellings.
      const expected = Buffer.from(signatureOf(value))
      const given = Buffer.from(signature)
      return given.length === expected.length && timingSafeEqual(given, expected)
    },
  }
}
