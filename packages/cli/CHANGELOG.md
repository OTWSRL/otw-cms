# @otwdesign/cli

## 1.25.0

### Minor Changes

- f096cc0: Security, from the second round of the review of Commerce. Three things a site behind a proxy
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

### Patch Changes

- Updated dependencies [f096cc0]
  - @otwdesign/sdk@1.25.0
  - @otwdesign/core@1.25.0
  - @otwdesign/next@1.25.0

## 1.24.1

### Patch Changes

- da7e7db: A visitor can no longer choose the address they are counted by. Behind a proxy, limits on
  sign-in, on guesses and on forms count each visitor by the address the proxy reports; two
  things let a visitor write that address themselves, and so be a new visitor in every request.

  - `cms serve` passed a visitor's own `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Host` and
    `Forwarded` headers on to the site, which trusts its proxy. It now says who is asking
    itself, and passes those headers on only from a proxy: a connection from the same machine
    (nginx or Caddy beside the site, a tunnel), or from anywhere once `CMS_TRUST_PROXY=1` is
    set for `cms serve` itself. **If your proxy runs on another machine than `cms serve`, set
    `CMS_TRUST_PROXY=1` in its environment**, or every visitor is counted as your proxy;
    `cms serve` says so once when it sees such a request.
  - With `CMS_TRUST_PROXY`, the site believed `X-Real-IP` before the address its proxy added to
    `X-Forwarded-For`, and most proxies pass an `X-Real-IP` on as the visitor wrote it. The
    address the proxy added is now believed first, and `X-Real-IP` only where there is no
    `X-Forwarded-For`. Have your proxy set both (the hosting handbook's examples do).

- Updated dependencies [8273b7c]
- Updated dependencies [da7e7db]
  - @otwdesign/core@1.24.1
  - @otwdesign/next@1.24.1
  - @otwdesign/sdk@1.24.1

## 1.24.0

### Patch Changes

- Updated dependencies [505a310]
- Updated dependencies [9331bb5]
  - @otwdesign/sdk@1.24.0
  - @otwdesign/next@1.24.0
  - @otwdesign/core@1.24.0

## 1.23.0

### Patch Changes

- Updated dependencies [e7b3597]
  - @otwdesign/core@1.23.0
  - @otwdesign/sdk@1.23.0
  - @otwdesign/next@1.23.0

## 1.22.0

### Minor Changes

- be9f860: Pages on other sites can call the API routes that let them (CORS). A route opts in with
  `cors`:

  ```ts
  cms.routes.api({
    method: 'POST',
    path: '/cart/items',
    cors: { origins: 'listed', headers: ['Shop-Cart-Token'], expose: ['Shop-Cart-Token'] },
    handler,
  })
  ```

  `origins: 'any'` is for what is public anyway; `'listed'` lets in only the sites in the new
  **Settings › General › Sites that may use the API**. The CMS answers the browser's preflight,
  adds the headers to every answer (errors and rate limits too, so the calling page can read
  them), and never sends `Access-Control-Allow-Credentials`.

  A request from another site's page is always a stranger's as far as cookies go: the session
  cookie and every other cookie are taken off before the handler runs, so who it is must come
  in a header (a cart's token, an API key). Routes without `cors` are as before: another site's
  post is refused, and its page can read nothing.

  Also: `HEAD` is answered as `GET` without the body, and `OPTIONS` says which methods a path
  has. `cms generate` rewrites the API route file to pass both on.

### Patch Changes

- Updated dependencies [4b23fab]
- Updated dependencies [be9f860]
- Updated dependencies [c5d4afa]
- Updated dependencies [e2df1dc]
  - @otwdesign/core@1.22.0
  - @otwdesign/sdk@1.22.0
  - @otwdesign/next@1.22.0

## 1.21.0

### Patch Changes

- Updated dependencies [638b30e]
  - @otwdesign/core@1.21.0
  - @otwdesign/sdk@1.21.0
  - @otwdesign/next@1.21.0

## 1.20.0

### Minor Changes

- a9001d3: A sitemap and a robots.txt, on every site. `/sitemap.xml` is an index of files under
  `/sitemaps/`: the home page and the type archives, each type's published entries at their
  addresses with when they last changed, and the terms of taxonomies with pages that have
  something published filed under them. A type's entries are cut into files of about ten
  thousand by id, so a file costs the same on a site with a million entries as on one with a
  thousand. `/robots.txt` keeps crawlers out of `/admin` and `/api/`, and names the sitemap.

  `cms generate` writes the three route files on the next build. A site with its own
  `app/sitemap.ts`, `app/robots.ts`, or the files themselves in `app` or `public`, keeps its
  own, and the CMS's aren't written.

  Plugins add pages of their own with the new `sitemap.pages` filter (a shop's `/shop`), and
  take entries out with `sitemap.entries`:

  ```ts
  cms.hooks.addFilter('sitemap.entries', (entries, { type }) =>
    type === 'shop.product' ? entries.filter((entry) => !hidden.has(entry.id)) : entries,
  )
  ```

### Patch Changes

- Updated dependencies [a9001d3]
  - @otwdesign/core@1.20.0
  - @otwdesign/sdk@1.20.0
  - @otwdesign/next@1.20.0

## 1.19.0

### Patch Changes

- Updated dependencies [85b2d17]
  - @otwdesign/sdk@1.19.0
  - @otwdesign/core@1.19.0
  - @otwdesign/next@1.19.0

## 1.18.0

### Patch Changes

- Updated dependencies [a9ec6a8]
  - @otwdesign/sdk@1.18.0
  - @otwdesign/core@1.18.0
  - @otwdesign/next@1.18.0

## 1.17.0

### Patch Changes

- Updated dependencies [550c96f]
  - @otwdesign/sdk@1.17.0
  - @otwdesign/core@1.17.0
  - @otwdesign/next@1.17.0

## 1.16.0

### Patch Changes

- Updated dependencies [696fdda]
- Updated dependencies [696fdda]
- Updated dependencies [696fdda]
- Updated dependencies [696fdda]
  - @otwdesign/sdk@1.16.0
  - @otwdesign/core@1.16.0
  - @otwdesign/next@1.16.0

## 1.15.0

### Minor Changes

- 6d9bf27: Money as whole numbers of a currency's smallest unit, formatted and read exactly.

  `formatMoney(minor, currency, locale)`, `parseMoney(text, currency, locale)` and
  `minorUnits(currency)` from `@otwdesign/sdk`, pure functions for the server and the browser.
  Formatting is exact for any whole number, a `bigint` included. Parsing reads the locale's own
  separators, checks that thousands are grouped as the locale groups them, and returns `null` for
  anything that isn't an amount or has more decimals than the currency: it never rounds one away.

### Patch Changes

- Updated dependencies [fa4d36e]
- Updated dependencies [fa4d36e]
- Updated dependencies [6d9bf27]
- Updated dependencies [fa4d36e]
- Updated dependencies [fa4d36e]
  - @otwdesign/sdk@1.15.0
  - @otwdesign/core@1.15.0
  - @otwdesign/next@1.15.0

## 1.14.0

### Minor Changes

- b498184: A box on the edit screen checks its inputs before anything is saved, and the screen comes back
  with what was typed.

  - **`ContentMetaBox.validate`** returns what's wrong by name, or `null`. If any box finds
    something, nothing is written; every box's findings come back together.
  - **The screen comes back with what was typed**: the title, body, excerpt and slug as they were
    sent, and each box's component gets the form as `submitted` and the findings as `errors`. The
    form is kept ten minutes, under an id only that redirect carries, for the person who sent it
    and the entry it was for. Other refusals (someone else having saved first) go back as before,
    where the editor offers the person's changes again from the browser.
  - **`new ActionError(message, { redirect })`** sends the user to a path on the site with the
    message, instead of back to the form.

  A custom field the CMS renders itself (a box's `fields`) shows its stored value after a failed
  save; boxes with a component of their own show what was typed.

- 54292b6: A plugin sorts, narrows and searches a content type's list by its own data.

  For a plugin that keeps something about entries in tables of its own, as a shop keeps a product's
  price, SKU and stock:

  - **`EntryQuery.sort`** orders a list by the plugin's value for each entry
    (`{ by: sql`sp.price`, join: { table: sql`shop_products AS sp`, on: sql`sp.entry_id = cms_entries.id` } }`),
    **`where`** narrows it by a condition of the plugin's, and **`searchAlso`** finds entries beside
    those the search's words are in. Each takes SQL made with Drizzle's `sql` tag; text is refused.
  - **A column's `sort`** makes its heading on the list screen sort by that value, as WordPress's
    sortable columns do.
  - **`cms.admin.listFilter(types, { name, label, options, where })`** adds a dropdown above the
    list. A value that isn't one of its choices narrows nothing.
  - **`cms.admin.listSearch(types, { name, find })`** makes the list's search box find by the
    plugin's data as well: a product by its SKU.

  A list with none of these is asked for exactly as before.

- 6bad2ae: A plugin's page reads the request's cookies, names what it shows, and gets the message a form
  left for it.

  A page route's `load` context gains:

  - **`cookies.get(name)`**: the request's cookies, to read, such as a cart's token. A page can't set
    one; an API route or a form's action does.
  - **`tag(...tags)`**: names what the page shows (`shop.product:42`), each starting with the
    plugin's id, so a page cache forgets the page when one of those things changes and only then.
    **`personal()`** says the page is its visitor's own and must never be kept for another.
  - **`flash`**: the one-time message a form's action left (`?flash=`, signed by this site), or `null`.
  - **`origin`**: the site's address as this visitor reached it, Settings › General's when set.

  The request is looked at only once a plugin's page matches, so other paths cost what they did.
  `PageProps`, what a page's component receives, is unchanged.

  Content pages name what they show too: `entry:<id>` for an entry's own page, `type:<name>` for a
  list of a type's entries, `term:<id>` for a term's archive.

  For a proxy that keeps pages, `@otwdesign/next/proxy` gains `expectPageFacts(id)`,
  `takePageFacts(id)` and `PAGE_FACTS_HEADER`: the proxy sends its own request for a page under a
  random id and reads back the page's tags and whether it's personal. Only ids a proxy registered
  are filled in, so a visitor who sends the header fills nothing, and a site with no such proxy
  never looks at the request for it.

- f1817d1: A site can replace a plugin's pages and parts of them, and a page says more of itself.

  - **A site's own component for a plugin's page.** `src/cms/templates.tsx` gives
    `pages: { 'shop.cart': Cart }`, and the site's component receives what the plugin's would. The
    plugin's `load` still runs, so the data and who may see the page stay the plugin's. A plugin
    promises a page's data by declaring it in the new `Pages` interface.
  - **Parts.** A plugin renders a piece a site may replace with
    `<Part name="shop.product.price" props={…} fallback={Price} />` from `@otwdesign/next/site`, and
    declares its props in `Parts`; a site gives `parts: { 'shop.product.price': OurPrice }`. Nothing
    is registered, so a default's code loads only with the pages that render it.
  - **Page metadata** gains `canonical` (a path on this site; anything else is left out), `robots`,
    `openGraph` (title, description, `website`, `article` or `product`, and pictures) and `jsonLd`,
    which the CMS writes into the page with `<` escaped. Content pages now say their canonical
    address: an entry's permalink, and each page of an archive its own.
  - **`new PageRedirect(path, { permanent: true })`** answers 308 for an address that moved for good.
  - **`cms.afterCommit(fn)`** runs `fn` once the outermost transaction commits, or at once outside
    one, and never after a rollback; what it throws is logged under the plugin and goes no further.
  - **`cms.routes.origin()`** is the site's own address, for an absolute link made in a job or an
    email, or `null` until Settings › General has one.
  - A plugin page's `metadata()` is worked out once per request, however often the render asks.

### Patch Changes

- Updated dependencies [b498184]
- Updated dependencies [54292b6]
- Updated dependencies [6bad2ae]
- Updated dependencies [f1817d1]
  - @otwdesign/sdk@1.14.0
  - @otwdesign/core@1.14.0
  - @otwdesign/next@1.14.0

## 1.13.0

### Minor Changes

- 877a5e3: Content lists, archives and saves cost the same on a site with a million entries as on one with
  a thousand.

  Measured with the new `pnpm bench:content` (PostgreSQL 17 in Docker, 1,000,000 posts in 2,000
  categories by 40 authors; medians of five runs, before → after):

  | What                                         | 1,500 entries | 1,000,000 entries |
  | -------------------------------------------- | ------------- | ----------------- |
  | Admin list, All, page 1                      | 2.4 → 1.0 ms  | 1,153 → 1.0 ms    |
  | The same, with everything the screen loads   | 35 → 27 ms    | 2,950 → 26 ms     |
  | Admin list by title                          | 2.1 → 0.9 ms  | 1,301 → 0.9 ms    |
  | Public archive, page 1                       | 1.4 → 0.7 ms  | 966 → 0.7 ms      |
  | Public category archive, page 1              | 0.7 → 0.7 ms  | 3.1 → 3.1 ms      |
  | Categories for a checklist or filter (1,000) | 26 → 23 ms    | 1,593 → 23 ms     |
  | Saving a new published post                  | 4.6 → 5.2 ms  | 476 → 5.3 ms      |
  | Search for a word an eighth of titles have   | 0.9 → 1.1 ms  | 267 → 174 ms      |
  | Search for a rare word                       | 0.6 → 0.7 ms  | 0.8 → 0.9 ms      |

  What changed:

  - **Lists no longer count by reading every match.** A list's total is read from the totals a
    trigger already keeps whenever only types, statuses and an author narrow it. `EntryQuery` gains
    `count`: `'exact'` (the default, as before), `'capped'` (stops at `ENTRY_COUNT_CAP` + 1, which
    says "more than 10,000") and `'none'`.
  - **Migration `0020_content_at_scale`** adds an index for lists newest first across every status
    but the trash, one for lists by title, and one for emptying the trash, and rebuilds the unique
    slug index so the search for a free slug reads only the slugs that start the same. On a table
    of a million entries each takes about half a second.
  - **A category's descendants are found before the query, from a tree kept in memory**, so the
    planner knows how many entries the terms have. The tree is forgotten the moment a term changes
    on this server and read again after thirty seconds, or at once for a term it doesn't know.
  - **Term lists can leave their counts out** (`TermQuery.counts: false`): the checklists and
    dropdowns that don't show them no longer count each term's entries.
  - **Searches, term filters and custom-field filters read their matches first**, then sort, in one
    statement, so the new index can't tempt the database into walking every entry for them.

  What you may notice:

  - A public archive ends at its 10,000 newest entries: a page number past that shows no entries.
    Older ones are reached by their own addresses, a search or a narrower archive.
  - The admin's lists say "More than 10,000 items" for a search or filter that matches more, and
    page through the first 10,000.
  - On several servers, a category moved under another parent shows in its old parent's archive on
    the other servers for up to thirty seconds.
  - `TableNav` takes `more` for a count that stopped at its cap.

  Still as slow as its matches are many: a list halfway through a million entries (200 ms; ask for
  a narrower list), a category with tens of thousands of entries (about 150 ms), and a save whose
  slug hundreds of thousands of others start with.

- 7860962: Matching a request to its route costs the same however many routes plugins add. Routes are kept
  in a tree by their segments and a path walks its own, where every match used to try every route:
  0.9 µs with 50 routes, 3.8 µs with 500 and 13 µs with 2,000 are now 0.7 µs each. The routes
  found, and their order (most specific first, then as added), are unchanged.
- e42e348: Managing users is never a way up, and webhooks stay off the site's own network.

  **A ceiling on managing users.** Until now every user screen asked for `core.manage_users` and
  nothing else, so a role a plugin gave it to (a shop manager) could make itself an administrator,
  add one, or change an administrator's address and send a reset link. Now:

  - A user gives a role only if their own allows everything it does, and edits, sends a reset link
    to, signs out or re-roles another user only on the same test. Administrators cover every role.
    A role whose plugin is inactive is covered by administrators alone.
  - Nobody changes their own role, administrators included: ask another administrator.
  - The auth service holds it for whoever calls it (`kernel.auth.acting(user)`), on the roles both
    users have in the database at that moment, with their rows locked. Edit User's name, address,
    role and fields now save together or not at all, and the note to the old address goes out once
    they are.
  - Add User, Edit User and "Change role to…" offer only the roles the viewer may give
    (`kernel.rolesToGive()`); a user above the viewer is listed but doesn't open.
  - Two meta capabilities ask the same question and can be narrowed with
    `cms.auth.extendCapability()`: `core.edit_user` (target) and `core.promote_user` (target or
    null, role). A plugin that changes a user for someone else checks `core.edit_user`.

  Only administrators hold `core.manage_users` unless a plugin grants it, so on a site without such
  a plugin the one change you can meet is the second point.

  **Webhooks and `cms.http.safeFetch()` refuse private addresses.** A delivery address that leads to
  this machine or a private network (loopback, private and link-local ranges, a cloud's metadata
  service, carrier-grade NAT, and their IPv6 forms, IPv4-in-IPv6 included) is refused when the
  webhook is saved and again at delivery, on the address the connection goes to: the name is looked
  up once and the connection is pinned to what was checked. A refused delivery is recorded as
  "Refused: the address is on a private network" and isn't retried.

  - `cms.http.safeFetch(url, init)` gives plugins the same guard for any address a person typed or
    another system sent. It follows no redirect, speaks only http and https, and stops reading an
    answer past `maxBytes` (1 MB unless said).
  - `CMS_ALLOW_PRIVATE_ADDRESSES=1` lets a deploy reach its own network: development, an intranet.
  - Tests: a kernel booted by `@otwdesign/testing` never asks the real resolver; every name leads
    somewhere public unless the test's `lookup` says where.

  A site that delivers webhooks to an address on its own network must set
  `CMS_ALLOW_PRIVATE_ADDRESSES=1`, or those deliveries stop.

### Patch Changes

- Updated dependencies [877a5e3]
- Updated dependencies [7860962]
- Updated dependencies [e42e348]
  - @otwdesign/sdk@1.13.0
  - @otwdesign/core@1.13.0
  - @otwdesign/next@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies
  - @otwdesign/sdk@1.12.0
  - @otwdesign/core@1.12.0
  - @otwdesign/next@1.12.0

## 1.11.0

### Minor Changes

- db6d69f: Fewer bytes on every admin screen, and on every click between them.

  - **The admin's frame is a layout.** The bar, the menu with its counts, and the footer are drawn
    once per page load, by `app/(cms)/admin/layout.tsx`, which `cms generate` now writes (a site's
    `dev` and `build` scripts run it). A click on a menu link fetches the screen alone: 42% fewer
    bytes for a click from Settings to Users, and about 0.2 ms less server time. Each page still
    checks who may open it. The `admin.footer` slot stays with each screen, so a fill can show that
    request, as the performance bar does. A screen someone may not open now shows inside the frame.
  - **A plugin's drawn icon and a sign-in button's mark come from an address.** Core serves them
    (`/api/p/core/icons/{plugin}`, to people who can open the admin, and
    `/api/p/core/sign-in/{provider}/image`), and browsers keep them for a year. Pages carry the
    address instead of the base64 image, which went out twice, or three times for a menu icon.
    Plugins change nothing.
  - **`AdminIcon` writes its image once**: the admin's stylesheet holds the mask, with and without
    the `-webkit-` prefix.
  - **`Tabs`** in `@otwdesign/admin-ui`: WordPress's tabs across a screen, for a plugin that keeps
    one link in the menu. A tab opens the next screen as a menu link does, without loading the page
    again; so does any link with `data-admin-link` (`ADMIN_LINK`).

### Patch Changes

- Updated dependencies [db6d69f]
- Updated dependencies [201744e]
  - @otwdesign/core@1.11.0
  - @otwdesign/next@1.11.0
  - @otwdesign/sdk@1.11.0

## 1.10.0

### Patch Changes

- Updated dependencies [35e9bba]
  - @otwdesign/sdk@1.10.0
  - @otwdesign/core@1.10.0
  - @otwdesign/next@1.10.0

## 1.9.2

### Patch Changes

- The admin's links no longer ask the server about their pages before they're clicked. Next.js
  fetches every link in view ahead of a click, and the admin's screens are made per request, so
  each of those was a wasted request: 14 to 24 on every screen, and again after every save. A new
  site's header links do the same; in an existing site, add `prefetch={false}` to the `<Link>`s in
  `src/app/(site)/layout.tsx`.
- Updated dependencies
  - @otwdesign/sdk@1.9.2
  - @otwdesign/core@1.9.2
  - @otwdesign/next@1.9.2

## 1.9.1

### Patch Changes

- Direct uploads, hardened after a security review, and files served with one storage call:

  - An upload that's given up or refused keeps its record until its signed address has run out,
    so bytes sent afterwards are swept, not left in storage; given-up uploads count against the
    account, and a deleted account's uploads are still swept.
  - Beginning an upload is refused by its length before its body is read; the limit of twenty
    under way holds when requests come together; a name with control characters is refused.
  - An image whose pixels don't decode is refused as not an image (it was a server error), and an
    upload that fails five times is given up.
  - Two requests can no longer both store one upload; the sweep leaves alone one being stored.
  - A waiting upload is never served from inside a folder either, for buckets two sites share.
  - `/uploads/…`: a plain request asks the storage once, not twice.
  - The testing kit sends a body's length, as browsers do.

- Updated dependencies
  - @otwdesign/sdk@1.9.1
  - @otwdesign/core@1.9.1
  - @otwdesign/next@1.9.1

## 1.9.0

### Minor Changes

- 8db9b47: Uploads straight to storage, for hosts that cap a request's size. A `MediaStorage` can take
  large files from the browser (`directUploads`): the site signs an address, the browser sends the
  bytes there, and the site reads the file back and stores it as any upload. `cms.media.disk`
  reads the disk's files, for a storage plugin to copy them. Sites on the disk are unchanged.

### Patch Changes

- Updated dependencies [8db9b47]
  - @otwdesign/sdk@1.9.0
  - @otwdesign/core@1.9.0
  - @otwdesign/next@1.9.0

## 1.8.0

### Patch Changes

- Updated dependencies [aa64b5e]
  - @otwdesign/sdk@1.8.0
  - @otwdesign/core@1.8.0
  - @otwdesign/next@1.8.0

## 1.7.1

### Patch Changes

- ce4f572: The `proxy.ts` that `cms generate` writes for plugins' proxies quotes every import the same way,
  as Prettier would, so a site that checks its formatting passes with it.
- @otwdesign/core@1.7.1
  - @otwdesign/next@1.7.1
  - @otwdesign/sdk@1.7.1

## 1.7.0

### Patch Changes

- Updated dependencies [8f31621]
  - @otwdesign/sdk@1.7.0
  - @otwdesign/core@1.7.0
  - @otwdesign/next@1.7.0

## 1.6.0

### Minor Changes

- 5887261: A plugin can have a proxy: the default export of its package's `./proxy` entry sees every request
  before the site does, and may answer it, as a page cache does. `cms generate` writes the site's
  `proxy.ts` for the plugins that have one, with `createProxy()` from `@otwdesign/next/proxy`. A
  site with no such plugin has no proxy, as before.

### Patch Changes

- Updated dependencies [5887261]
  - @otwdesign/sdk@1.6.0
  - @otwdesign/next@1.6.0
  - @otwdesign/core@1.6.0

## 1.5.0

### Minor Changes

- 98503d1: **Plugins › Add Plugin**, as WordPress's Add Plugins, with npm as the directory: plugins tagged
  `otw-cms-plugin` are listed and searched, and any plugin is installed by its package name. **Delete**
  on an inactive plugin removes its data and its package. Both rebuild the site through `cms serve`
  or the GitHub update workflow, and take the new `core.install_plugins` capability.

  `cms plugin add <package>` and `cms plugin remove <package>` do the same from the command line.
  A new site's update workflow takes `add_plugin` and `remove_plugin`; replace an older site's
  `.github/workflows/cms-update.yml` to add plugins from the admin there.

### Patch Changes

- Updated dependencies [98503d1]
  - @otwdesign/sdk@1.5.0
  - @otwdesign/core@1.5.0
  - @otwdesign/next@1.5.0

## 1.4.0

### Patch Changes

- Updated dependencies [7aef5e6]
- Updated dependencies [03a08aa]
  - @otwdesign/sdk@1.4.0
  - @otwdesign/core@1.4.0
  - @otwdesign/next@1.4.0

## 1.3.0

### Patch Changes

- Updated dependencies [b9ca928]
- Updated dependencies [c7a82e6]
- Updated dependencies [6f96610]
  - @otwdesign/sdk@1.3.0
  - @otwdesign/core@1.3.0
  - @otwdesign/next@1.3.0

## 1.2.0

### Patch Changes

- 0738169: `cms migrate` and `cms serve` back up PostgreSQL from a `DATABASE_URL` with `uselibpqcompat=true`,
  which `pg_dump` refused ("invalid URI query parameter"), and dump Supabase's pooler in session
  mode, as a dump runs in one session.
- Updated dependencies [0738169]
  - @otwdesign/next@1.2.0
  - @otwdesign/core@1.2.0
  - @otwdesign/sdk@1.2.0

## 1.1.0

### Patch Changes

- 85c513b: `cms serve` backs up Postgres before an update's migrations into the site's own `.data/backups`, as
  `cms migrate` does, rather than into the release's folder, which was deleted with the release.
  Without `pg_dump`, its error now names `cms serve --no-backup` rather than `cms migrate`'s option.
- Updated dependencies [b4b391e]
- Updated dependencies [9ee2102]
- Updated dependencies [e4e5d69]
  - @otwdesign/core@1.1.0
  - @otwdesign/next@1.1.0
  - @otwdesign/sdk@1.1.0

## 1.0.2

### Patch Changes

- @otwdesign/core@1.0.2
  - @otwdesign/next@1.0.2
  - @otwdesign/sdk@1.0.2

## 1.0.1

### Patch Changes

- @otwdesign/core@1.0.1
  - @otwdesign/next@1.0.1
  - @otwdesign/sdk@1.0.1
