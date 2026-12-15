import { isNear } from './near'
import { rangeList } from './public-address'

/*
 * Which connections a trusted proxy's word is taken from. `CMS_TRUST_PROXY=1` says a proxy
 * of the operator's stands in front; that proxy connects from this machine or a private
 * network (nginx beside the site, a load balancer on the LAN, a host's own bridge). A
 * connection from the internet is its caller's own, whatever headers it carries: someone who
 * reaches the site's port without going through the proxy writes them. A proxy that connects
 * from addresses of the internet (a CDN) is named by its ranges (`CMS_TRUST_PROXY=<ranges>`),
 * and then only those, and this machine, are its.
 *
 * A connection nobody noted (a runtime that doesn't say when a request starts, the first
 * request of a serverless instance) can't be told apart, and is taken for the proxy's as it
 * was before: the header names the visitor there. `X-Forwarded-For` is not believed on such a
 * request in any case (`addressSaid()`).
 */

/** Whether a request's connection is the trusted proxy's: see the top of this file. */
export type ProxyTrust = (connection: string | null) => boolean

const isLoopback = (address: string) =>
  address === '::1' || /^(::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/i.test(address)

/** The test for `ranges` (`CMS_TRUST_PROXY`'s list), or for this machine and private networks. */
export function proxyTrust(ranges?: readonly string[]): ProxyTrust {
  if (!ranges || ranges.length === 0) return (own) => own === null || isNear(own)
  const listed = rangeList(ranges)
  return (own) => own === null || isLoopback(own) || listed(own)
}
