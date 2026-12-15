import { isIP } from 'node:net'
import { isPublicAddress, rangeIsAllPublic } from './public-address'

/*
 * "Near": an address no visitor from the internet has. This machine, a private network,
 * what a carrier or an overlay hands out, documentation and benchmarking ranges, and every
 * other address `isPublicAddress()` doesn't take for the internet's. Where a proxy of the
 * site's own connects from, and what nothing is ever let in by.
 */

// Asked of every request behind a proxy, whose address is the same each time: the answers for
// the last few hundred addresses are kept. Bounded, so many callers can't make it grow.
const answers = new Map<string, boolean>()
const ANSWERS_KEPT = 512

/** Whether an address is one no visitor from the internet has. A zone's address is near. */
export function isNear(address: string): boolean {
  const known = answers.get(address)
  if (known !== undefined) return known
  const near = isIP(address) !== 0 && !isPublicAddress(address)
  if (answers.size >= ANSWERS_KEPT) answers.clear()
  answers.set(address, near)
  return near
}

/** Whether a range of addresses (`10.0.0.0/8`, or one address) holds any that is near. */
export function rangeIsNear(address: string, prefix: number): boolean {
  return isIP(address) !== 0 && !rangeIsAllPublic(address, prefix)
}
