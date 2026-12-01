---
'@otwdesign/core': minor
'@otwdesign/sdk': minor
'@otwdesign/next': minor
---

Connected sites: a customer can let a shop front kept on another address see their account,
without that site ever seeing their password. It is OAuth's authorization code with PKCE, for
the sites listed in **Settings › General › Sites that may use the API**:

1. The other site sends the customer to `/account/connect` here, with its address, a page of
   its own to come back to, and a code challenge.
2. The customer signs in here if they aren't, and is asked by the CMS's own screen whether
   that site may see their account. Yes sends them back with a code, good once and for a
   minute; no sends them back saying so.
3. The site's page trades the code at `POST /api/p/core/connect/token` for a token.

A route says `customer: true` (with `cors: { origins: 'listed' }`) to take such a token:
`context.user()` is then the customer, and `context.connection` the site. A token opens only
those routes, works only from the pages of the site it was given to, lasts thirty days, and
ends when the customer disconnects the site in their account, signs out everywhere, changes
their password or loses their account. Only hashes of codes and tokens are kept.

`GET /api/p/core/connect/me` says who the customer is, and `POST /api/p/core/connect/revoke`
is the site's own sign-out. The account template's props gain `connections` and
`actions.disconnect`.

Also: no other site may show the account's pages in a frame, and the admin may be framed only
by itself (`withCms()` adds the headers, beside a site's own).
