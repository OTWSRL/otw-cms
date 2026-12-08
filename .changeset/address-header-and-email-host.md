---
'@otwdesign/sdk': minor
'create-otw-cms': minor
'@otwdesign/core': minor
'@otwdesign/next': minor
'@otwdesign/cli': minor
---

Security, from the second round of the review of Commerce. Three things a site behind a proxy
should read.

**Whose address a visitor is counted by.** 1.24.1 believed the last address of
`X-Forwarded-For` before `X-Real-IP`. That closed one proxy's hole and opened another's: where
a proxy writes only `X-Real-IP` and passes the visitor's own `X-Forwarded-For` on, a visitor
again chose the address every limit counts them by (sign-in, guesses, forms, an API key's
allowed addresses). A site can't tell which header its proxy wrote, so:

- **New: `CMS_ADDRESS_HEADER`** names the one header your proxy writes the visitor's address
  in (`x-real-ip`, `x-forwarded-for`, `cf-connecting-ip`, …). Only that header is then
  believed. Set it: it is the one setting that leaves nothing to guess. `cms serve` reads it
  too, for the proxy in front of it.
- Without it, the two headers are believed where they agree or only one is sent. Where they
  name different visitors, neither is: such requests are counted together, and the log says
  so. A site that trusts its proxy and names no header says so at every start.
- On Vercel nothing needs setting: its `X-Forwarded-For` is the one read.

If your proxy sets both headers to the visitor's address, as the hosting handbook's examples
do, nothing changes for you.

**Links in emails.** A site with no Site address filled it in when an administrator next used
the admin (since 1.22.0); until then a sign-up or lost-password email linked to whatever host
the request named, and a stranger's request could name one. Now, while the Site address is
empty, those two forms send nothing and say why, unless the request came by this machine or a
`.test` name. Set **Settings › General › Site address**, or sign in to the admin at the
site's own address once.

**Frames.** Every page is now sent with `frame-ancestors 'self'` and
`X-Frame-Options: SAMEORIGIN`: only the site itself may show its pages in a frame. Before,
only the account and the admin had a rule, and a page on a sibling address (same site,
another origin) could frame a checkout or a form with the visitor signed in, and lead a
click. A site meant to be shown inside other sites sets `CMS_FRAMES=any`, which frees its
pages and never the account or the admin.

Also: every refusal and failure of the API (`401`, `403`, `404`, `429`, `500`…) is sent with
`Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

**New for plugins: one count for several doors.** A rate limit may name what it counts:
`rateLimit: { limit: 10, windowSeconds: 300, counted: 'coupon-guess' }`. Every route and
form action of the plugin that names the same thing shares one count. Without it a form and
the API route that does the same were two allowances: a guess limited to ten was twenty.
Left out, each route and action is counted on its own, as before.

**New for plugins: a count of your own, inside the handler.** A route's or an action's
`rateLimit` counts every request alike, at the door. For what depends on what was sent, the
handler's context now has `counted(name, limit)`: it counts one more against the request's
visitor and answers `{ allowed, retryAfterSeconds }`, sharing its count with any `rateLimit`
that names the same thing. `counted(name, limit, 'give-back')` takes one off again, for
what was counted and then didn't happen. Commerce uses it to bound how many orders that
wait for payment one visitor may place in a day.

**New for plugins: `settings.saved`.** Once a settings screen is saved, this action runs with
who saved and each setting that is other than it was (`{ page, by, changes: [{ key, before,
after }] }`): for keeping a record, or telling someone a setting that matters was touched. A
save that changed nothing runs nothing. Commerce uses it to tell a shop that its bank
account, or the address its orders are sent to, was changed.

**Next.js 16.4.5 or later.** Next.js 16.0.0 to 16.4.4 has seven published advisories, among
them a response shown to another client on self-hosted sites and cached content leaking
between visitors (GHSA-pc58-hwjq-p385, GHSA-rhh4-g77r-r9qj and five more, all fixed in
16.4.5). `@otwdesign/next` now asks for `next@^16.4.5`, a new site is made with 16.4.6 or
later, and the CMS is tested on 16.4.6. On a site you have: `pnpm up next`, then build.
