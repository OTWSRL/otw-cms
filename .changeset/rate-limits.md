---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
'@otwdesign/next': minor
'@otwdesign/testing': minor
---

Rate limits. An API route or a site form's action takes `rateLimit: { limit: 20, windowSeconds: 60 }`: a visitor over it is answered 429 with `Retry-After` (a form: sent back with a message) before the handler runs or the body is read. Each visitor is counted by the address their request comes from: the connection's own, or what the proxy says where the site trusts one (`CMS_TRUST_PROXY`), never a header a visitor can write; an IPv6 address is counted by its /64. Counts live in the database (a new table, `cms_rate_limits`, by a hash, so no address is stored), so they hold across servers and restarts.

The site's instrumentation now notes which address each request's connection comes from, one value set as a request starts (about a microsecond). `createTestKernel()`'s `request()` takes `address`, and says `TEST_ADDRESS` unless told.

Run `cms migrate` after updating: there is one new table.
