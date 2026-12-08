# @otwdesign/core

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

## 1.24.1

### Patch Changes

- 8273b7c: An entry found by its slug, which is how every post's, page's and product's own page starts,
  uses the slugs' index in full. The lookup asked for "no parent" as `parent_id IS NULL`, which
  reads the right rows but leaves the index's middle column open, so the database walked every
  slug the type has: 47 ms for one product among a million, and 40 ms of a 44 ms page. Asked the
  way the index is written, as the check for a free slug already was, it is 0.07 ms and the page
  3.6 ms. The content benchmark (`pnpm bench:content`) now times this lookup.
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

- @otwdesign/sdk@1.24.1

## 1.24.0

### Patch Changes

- Updated dependencies [505a310]
  - @otwdesign/sdk@1.24.0

## 1.23.0

### Minor Changes

- e7b3597: Connected sites: a customer can let a shop front kept on another address see their account,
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

### Patch Changes

- Updated dependencies [e7b3597]
  - @otwdesign/sdk@1.23.0

## 1.22.0

### Minor Changes

- 4b23fab: API keys, for scripts and other servers. **Users › API Keys** makes a key that acts as its
  owner on the routes that take keys, within the scopes it was given: sent as
  `Authorization: Bearer otw_…`, never in an address.

  - A key is shown once, as a downloaded file. The site keeps a hash of it and how it starts.
  - It never does more than its owner may: only scopes whose capability the owner holds can be
    given, and each request asks the owner's role again, so a demotion or a deleted account ends
    their keys at once. A key can also end on a day, work only from listed addresses, and be
    revoked.
  - Each key may make 600 requests a minute; an address that sends wrong keys is slowed after
    twenty, without locking out anyone who has a right one.
  - Making keys needs `core.manage_api_keys`, which only administrators have until a role is
    granted it.

  Plugins opt in route by route:

  ```ts
  cms.auth.scope('shop.orders:read', { label: 'Read orders', capability: 'shop.view_orders' })
  cms.routes.api({
    method: 'GET',
    path: '/orders',
    scope: 'shop.orders:read',
    handler: async (request, context) => {
      const user = await context.user() // the key's owner, or the signed-in user
      …
    },
  })
  ```

  A route without a `scope` takes no keys. `context.key` says which key a request came with.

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

- c5d4afa: Personal data: export and erase. **Users › Personal Data** gives an administrator everything
  the site keeps about one person, found by their email address, as a JSON file; and erases it.
  The person needn't have an account: a shop keeps a guest's orders by the address they gave.
  It needs the new capability `core.manage_personal_data`, which only administrators have until
  a role is granted it.

  Plugins say what they keep and how they erase it, with the new `cms.privacy`:

  ```ts
  cms.privacy.exporter('orders', {
    label: 'Shop',
    export: async ({ email, user }, page) => ({
      groups: await ordersOf(email, user, page),
      done: true,
    }),
  })
  cms.privacy.eraser('orders', {
    label: 'Shop',
    erase: async ({ email }) => ({ removed: await forget(email), retained: 0, done: true }),
  })
  ```

  Each is asked a page at a time, and a part that fails is named in the file or the message
  while the rest go on. Core's own part of an export is the account, the fields plugins give
  users, and the files the person uploaded. Erasing can delete the account too, by the same
  rules as deleting it from Users.

  An admin action can now answer with a file for the browser to save: return
  `{ download: { filename, contentType, body } }`, for an export of your own.

- e2df1dc: Security: links in the site's emails no longer follow the host a request names. A site with no
  **Site address** (Settings › General, or `SITE_URL`) built the link in a password-reset,
  sign-up or change-of-address email from the address the request came to. On a server that
  answers any host name, a stranger could ask for someone's reset under a host of their own and
  the email the site sent carried the token there. A platform that routes by host name (Vercel,
  or a web server with the site's name set) never passed such a request on.

  A site's address is now filled in for it:

  - a new site takes the address it is set up at;
  - a site without one takes the address its administrator next uses the admin at. Their browser
    sends its session only to the site's real address, so that address is the site's.

  Once filled in, every link uses it, whatever host a request names. A developer's own machine
  (`localhost`) is never taken. **If your site has no Site address, set it now** rather than wait
  for the next visit to the admin: until one of the two happens, the old behaviour holds. Check
  it after updating if the site is reached at more than one address.

### Patch Changes

- Updated dependencies [4b23fab]
- Updated dependencies [be9f860]
- Updated dependencies [c5d4afa]
  - @otwdesign/sdk@1.22.0

## 1.21.0

### Minor Changes

- 638b30e: Users can be deleted. **Users** has a Delete link on each row and a Delete button for the
  ticked ones, and **Edit User** a Delete User link; each opens a screen that names who is about
  to go and, when they own entries or files, asks what becomes of them: kept with no author, or
  attributed to the user whose email address you give. The account goes for good with its
  sessions and profile fields.

  Nobody deletes their own account, a user whose role allows more than theirs, or the last
  administrator; up to a hundred go at once, all or none. It needs `core.manage_users`, and the
  new meta capability `core.delete_user`, which a plugin narrows to keep accounts it can't lose
  yet.

  Plugins hear of it through two new actions, both in the delete's transaction:
  `user.deleting`, with the account still there, and `user.deleted`. Rows of a plugin's that
  refer to the account go, or lose it, by their own `ON DELETE` rule.

### Patch Changes

- Updated dependencies [638b30e]
  - @otwdesign/sdk@1.21.0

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
  - @otwdesign/sdk@1.20.0

## 1.19.0

### Minor Changes

- 85b2d17: Sign-ups and lookups for plugins. `cms.users.register({ email, name }, origin)` signs someone up as the site's own form does (an account with no password, and a link emailed to set one, which proves the address), for a plugin that offers it elsewhere, such as a tick-box at checkout; it answers the same whether or not the address has an account, and `false` when no email went. `cms.users.canRegister()` says whether the site takes sign-ups now, and `cms.users.findByEmail(email)` finds an account by its address.

### Patch Changes

- Updated dependencies [85b2d17]
  - @otwdesign/sdk@1.19.0

## 1.18.0

### Minor Changes

- a9ec6a8: Signatures for plugins. `cms.signing.sign(value)` gives 43 characters, safe in an address, that only this plugin on this site could have made for that value, and `cms.signing.verify(value, signature)` says whether the two belong together: for the link to a guest's order in an email, an unsubscribe link, a form's state across two steps. It hides nothing and has no end of its own, so say in the value what it's for and, where it should stop working, a date. The key is the site's secret together with the plugin's id, so one plugin's signature never passes for another's, or for anything core signs.

### Patch Changes

- Updated dependencies [a9ec6a8]
  - @otwdesign/sdk@1.18.0

## 1.17.0

### Minor Changes

- 550c96f: A menu for the account's pages. A plugin lists one of its pages in it with `account: { label, order }` on the page route (a customer's orders, a student's courses); the account's own page shows the menu once any plugin has, and a plugin's page shows the same one with `context.accountMenu()`, itself marked. A site's account template gets it as `props.menu`. Being in the menu doesn't guard a page: it still calls `context.requireUser()`. New sites' stylesheet styles the menu (`.account-menu`).

### Patch Changes

- Updated dependencies [550c96f]
  - @otwdesign/sdk@1.17.0

## 1.16.0

### Minor Changes

- 696fdda: Plugins' own cookies, written one way. A site form's action returns `cookies: [{ name, value, maxAgeSeconds }]`, and an API route builds a `Set-Cookie` value with `cms.routes.cookie(cookie, request)`. A cookie is for the whole site, `SameSite=Lax`, out of scripts' reach unless it says `httpOnly: false`, and its name starts with the plugin's id. On a site served over https it is kept under `__Host-`, which no other site of the same domain can plant, and read back by its plain name with `context.cookies.site(name)` on a page or in an action, or `cms.routes.readCookie(request, name)` in an API route.
- 696fdda: Rate limits. An API route or a site form's action takes `rateLimit: { limit: 20, windowSeconds: 60 }`: a visitor over it is answered 429 with `Retry-After` (a form: sent back with a message) before the handler runs or the body is read. Each visitor is counted by the address their request comes from: the connection's own, or what the proxy says where the site trusts one (`CMS_TRUST_PROXY`), never a header a visitor can write; an IPv6 address is counted by its /64. Counts live in the database (a new table, `cms_rate_limits`, by a hash, so no address is stored), so they hold across servers and restarts.

  The site's instrumentation now notes which address each request's connection comes from, one value set as a request starts (about a microsecond). `createTestKernel()`'s `request()` takes `address`, and says `TEST_ADDRESS` unless told.

  Run `cms migrate` after updating: there is one new table.

- 696fdda: Forms on a site's pages can post to a plugin: `cms.routes.action({ name, handler })`, posted to `cms.routes.actionUrl(name)`. It works for signed-out visitors and without a script: add to cart, a contact form, a vote. Before the handler runs the CMS checks that the post comes from the site's own pages, that it is a form, and reads no more of it than the action takes (64 kB unless it says, 1 MB at most). The handler returns where to go next, a message the next page reads as `context.flash`, and cookies to set; `ActionError` sends the visitor back with a message.

### Patch Changes

- 696fdda: The forms a visitor can post without signing in (sign in, register, a lost password, the first-run setup) are read no further than 64 kB. Until now such a form was read whole whatever its size.
- Updated dependencies [696fdda]
- Updated dependencies [696fdda]
- Updated dependencies [696fdda]
  - @otwdesign/sdk@1.16.0

## 1.15.0

### Minor Changes

- fa4d36e: A content type and a taxonomy can say where their pages live: `paths: { single: '/product/:slug', archive: '/shop' }` on a type, `path: '/product-category/:slug'` on a taxonomy. Left out, the addresses come from the names as before, and a site's `routes` in cms.config.json still win.
- fa4d36e: A site has a time zone (Settings › General, `site.timezone`, `SITE_TIMEZONE`), and the SDK reads the clock there: `zonedInput(date, timeZone)` gives what a `datetime-local` input takes, `parseZoned(text, timeZone)` the moment it names, across changes of clocks.

  Money helpers: `moneyInput()` gives an amount as a person types it, `currencySign()` the currency's sign and its side, and `parseMoney()` now reads a locale's own digits (Arabic-Indic, Persian, Bengali) as well as 0 to 9.

  Admin UI: `TabPanels` (tabs down the side of a box, every panel in the form, no script), `MoneyField` (an amount with its currency's sign) and `DateTimeField` (a date and time by the site's clock, which it names), and a style for a field with a problem (`aria-invalid`, `.field-error`).

- 6d9bf27: Money as whole numbers of a currency's smallest unit, formatted and read exactly.

  `formatMoney(minor, currency, locale)`, `parseMoney(text, currency, locale)` and
  `minorUnits(currency)` from `@otwdesign/sdk`, pure functions for the server and the browser.
  Formatting is exact for any whole number, a `bigint` included. Parsing reads the locale's own
  separators, checks that thousands are grouped as the locale groups them, and returns `null` for
  anything that isn't an amount or has more decimals than the currency: it never rounds one away.

- fa4d36e: `cms.routes.changed(...tags)`: a plugin that keeps what its pages show in tables of its own says when it changes, and a page cache forgets the pages that named those tags with `tag()`. It is heard after the change is committed (the `pages.changed` action), and never for a change that was undone.
- fa4d36e: A content template can read for itself and say more about its page. `load` reads what the page shows from the plugin's own tables, once for a request, and hands it to the rest as `data`; `metadata` adds to the page's head (structured data, a picture for sharing, a title of its own) over the entry's own title and address; `tags` names what else the page shows, for `cms.routes.changed()`. An archive's or a term's template with `list: false` lists for itself, and the CMS reads no entries for the page. Templates also receive the address's `searchParams`, and an archive its own `path`. A site's own template for the same page replaces the component only and gets the same `data`.

### Patch Changes

- Updated dependencies [fa4d36e]
- Updated dependencies [fa4d36e]
- Updated dependencies [6d9bf27]
- Updated dependencies [fa4d36e]
- Updated dependencies [fa4d36e]
  - @otwdesign/sdk@1.15.0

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

## 1.12.0

### Minor Changes

- `cms.traces.onRequest()`: a plugin can be told when each recorded request ends, with a summary of
  it, to log every request.

  Until now a plugin saw only the requests it kept, the ones someone who may inspect them made, and
  those stay in the server's memory for ten minutes. A plugin that keeps a log of every request needs
  the others too. The summary (`RequestSummary`) is one line: the trace id, method, path, status,
  when it started, how long it took, how many queries it ran and how long they took, and the heap.
  It has no spans, so making it costs about a microsecond a request; with no listener, a request
  ending costs what it did.

  The path comes without its query string, which can hold a password-reset token or what someone
  searched for. A listener registers in `setup()`, with `enable()`; what it throws is logged with
  the plugin's name and doesn't reach the request or the other listeners.

  A summary also says who asked: `ip`, and the request headers a listener names with
  `onRequest(listener, { headers: ['user-agent'] })`, at most 512 characters each and never
  `cookie` or `authorization`. The address is the connection's own, as Node's HTTP server reports
  it. Behind a proxy the site trusts (`CMS_TRUST_PROXY`), or on Vercel, it's the proxy's
  `X-Real-IP`, or the last address in `X-Forwarded-For`. A header a visitor can write is never
  taken, and a `traceparent` is still ignored. `@otwdesign/testing`'s `inRequest()` takes who a
  request comes from, for a plugin's tests.

### Patch Changes

- Updated dependencies
  - @otwdesign/sdk@1.12.0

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

- 201744e: A signed value passes only with its signature as it was written. The admin's one-time messages
  and the sign-in provider cookie compared decoded bytes, so one signature also passed with its
  last character swapped for its neighbour, which decodes alike. Nothing could be forged with it:
  it was the same signature, written another way.
- Updated dependencies [db6d69f]
  - @otwdesign/sdk@1.11.0

## 1.10.0

### Minor Changes

- 35e9bba: Sign-in providers: a plugin can add a way to sign in at another service, such as "Continue with
  Google", with `cms.auth.signInProvider()`.

  - Core shows the provider's button on the admin's sign-in page and on the account page
    (`providers` in the account template's props), and owns the two addresses a sign-in leaves by
    and comes back to. The state that ties the way back to the browser that left, the account an
    identity signs in to, and the session are core's; the provider only builds the address to send
    the person to, and reads who came back.
  - A person is found by the provider's own id for them (`cms_identities`), never by address once
    they're linked. An address joins the account that already has it only when the provider is the
    authority for the address; someone without an account gets one when the provider names a role
    for new people, on an address the provider verified.
  - A sign-in step (two-step sign-in) still asks for its code afterwards.
  - `cms.auth.linkIdentity()` and `unlinkIdentity()` let a plugin link a signed-in person's id at
    its provider by hand. Deleting a plugin's data removes its identities.
  - With no provider, the sign-in pages are as they were and run no extra query.

### Patch Changes

- Updated dependencies [35e9bba]
  - @otwdesign/sdk@1.10.0

## 1.9.2

### Patch Changes

- The admin's links no longer ask the server about their pages before they're clicked. Next.js
  fetches every link in view ahead of a click, and the admin's screens are made per request, so
  each of those was a wasted request: 14 to 24 on every screen, and again after every save. A new
  site's header links do the same; in an existing site, add `prefetch={false}` to the `<Link>`s in
  `src/app/(site)/layout.tsx`.
- Updated dependencies
  - @otwdesign/sdk@1.9.2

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

## 1.9.0

### Minor Changes

- 8db9b47: Uploads straight to storage, for hosts that cap a request's size. A `MediaStorage` can take
  large files from the browser (`directUploads`): the site signs an address, the browser sends the
  bytes there, and the site reads the file back and stores it as any upload. `cms.media.disk`
  reads the disk's files, for a storage plugin to copy them. Sites on the disk are unchanged.

### Patch Changes

- Updated dependencies [8db9b47]
  - @otwdesign/sdk@1.9.0

## 1.8.0

### Minor Changes

- aa64b5e: Settings pages gain what a plugin needed its own screen for:

  - **`roles` settings**: a checkbox for each of the site's roles, plugins' included.
  - **`pairs` settings**: rows of a name and a value, added and removed in the admin, such as a
    request's headers.
  - **`multiline`** on a text setting: a box of several lines.
  - **`showWhen`** on a setting or a section: it shows only while another setting has a value, such
    as a provider's own fields once that provider is chosen. It follows the form as it's changed,
    before saving, with a style rule and no script; a hidden field keeps its value.
  - **`link`** on a section: a button under its fields, to a screen that goes with them.

  `FormField` takes `row`, for attributes on its table row.

### Patch Changes

- Updated dependencies [aa64b5e]
  - @otwdesign/sdk@1.8.0

## 1.7.1

### Patch Changes

- @otwdesign/sdk@1.7.1

## 1.7.0

### Minor Changes

- 8f31621: A plugin can add a step between a correct password and being signed in, as two-factor plugins
  do, with `cms.auth.signInStep()`. Core holds the sign-in for ten minutes, shows the screen that
  asks for the code (in the admin's sign-in frame, and as the account pages' new `verify` view),
  counts wrong codes (five in fifteen minutes end it), and can remember a browser; the plugin says
  which ways a person has, sends codes and checks them. A password set from an emailed link goes
  through the step too. Without such a plugin, signing in is as before, with no added query.

  Also new: `cms.auth.checkPassword()`, and the `admin.profile` and `admin.user` slots, for a
  plugin's sections on the Profile and Edit User screens.

  A site with its own account template shows the new `verify` view only once that template
  handles it: `props.signIn`, `actions.verify` and `actions.sendCode`.

### Patch Changes

- Updated dependencies [8f31621]
  - @otwdesign/sdk@1.7.0

## 1.6.0

### Patch Changes

- Updated dependencies [5887261]
  - @otwdesign/sdk@1.6.0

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

## 1.4.0

### Minor Changes

- 7aef5e6: `cms.cache`, as WordPress's object cache and transients: `get`, `set`, `delete`, `remember` and
  `flush`, each plugin in keys of its own. Values live in the server's memory, in the database with
  `durable` (they then survive a restart and are the same on every server), or in a store one plugin
  provides with `cms.cache.store()`, such as Redis. Migration `core/0015_cache` adds the durable
  values' table.
- 03a08aa: **Delete Data** on the Plugins screen, as WordPress's Delete runs a plugin's `uninstall.php`: an
  inactive plugin's data is deleted after a page that says what will go. A plugin's new
  `uninstall({ db })` removes what it made, such as its tables; core then forgets its migrations, and
  deletes its saved settings, jobs and cached values, all in one transaction.

### Patch Changes

- Updated dependencies [7aef5e6]
- Updated dependencies [03a08aa]
  - @otwdesign/sdk@1.4.0

## 1.3.0

### Minor Changes

- b9ca928: Background jobs, as WordPress's Action Scheduler: `cms.jobs.define()` and `enqueue()` run work
  now, at a time, once per unique key or on a repeat (`everySeconds`), with retries, timeouts and a
  log. A job is queued in the caller's transaction. The site's own process runs them where it keeps
  running, with one timer and no polling; on serverless hosts a scheduled request to
  `/api/p/core/cron` with `CRON_SECRET` does, and a new site's `vercel.json` has the cron entry.

  **Tools › Scheduled Actions** lists the queue, and runs or cancels a job, for the new
  `core.manage_jobs` capability. Core queues two daily jobs of its own: `core.cleanup` deletes
  sessions and emailed links that ran out, and `core.empty_trash` deletes what has been in the
  Trash 30 days.

  **Scheduled publishing**, WordPress's `future`: an entry published with a date a minute or more
  ahead gets the new status `scheduled`, and the site publishes it on its date (the
  `core.publish_entry` job). The Publish box has the date and a Schedule button; lists have a
  Scheduled view. `EntryStatus` has a new member, so code that handles every status needs a case
  for it. Migrations `core/0012_jobs` and `core/0013_scheduled_entries` add the queue's table and
  widen the entries' status checks and slug index.

  **Events and webhooks.** `cms.events.define()` and `emit()` tell other systems what happened:
  each webhook subscribed to an event in the new **Settings › Webhooks** screen (the
  `core.manage_webhooks` capability) gets a signed POST, queued with the caller's transaction and
  tried five times. Deliveries follow the Standard Webhooks specification. Core emits
  `content.saved`, `content.deleted`, `media.uploaded` and `media.deleted`. Migration
  `core/0014_webhooks` adds the webhooks' table.

### Patch Changes

- 08225ab: A site boots faster: the router sorted every route each time one was added, and now sorts once.
  With core's own routes, a boot went from 4.0 ms to 2.8 ms.
- 6f96610: A text setting whose value reads as JSON (a number such as `90`, `true`, `null`) keeps it: the
  value was saved, then ignored at the next start with "Must be text", so the setting went back to
  its default.
- Updated dependencies [b9ca928]
  - @otwdesign/sdk@1.3.0

## 1.2.0

### Patch Changes

- @otwdesign/sdk@1.2.0

## 1.1.0

### Patch Changes

- b4b391e: Faster lists and archives, and an embedded database that looks after itself. List screens read
  each status's count and the date filter's months from totals a trigger keeps (migration
  core/0011_entry_counts), instead of reading every entry: at 31,500 posts, about 30 ms became
  under 0.5 ms. Category and tag filters find the terms once per query. The embedded database
  analyzes and vacuums itself on autovacuum's rules, which PGlite never ran, so its query plans
  fit the data. Its lock also records when its process started, so a container that restarts
  takes it over instead of failing with "open in another process" until the lock is deleted. A
  1.0 site's lock, which has no start time, is taken over once the process with its id started
  after the lock was written, as when the site upgrades into a new container.
- 9ee2102: A lighter server. A new embedded database is created by a short-lived process of its own, so the
  site's server no longer keeps the 700 MB that takes until it restarts, and the embedded database
  keeps a 16 MB cache instead of PostgreSQL's 128 MB, which `CMS_SHARED_BUFFERS` can raise. sharp
  loads with the first image, and OpenTelemetry's SDK once a plugin turns tracing on. Measured on
  the CMS's test site: a first start used about 340 MB, down from about 950 MB, and a running site
  about 310 MB, down from about 440 MB.
- @otwdesign/sdk@1.1.0

## 1.0.2

### Patch Changes

- @otwdesign/sdk@1.0.2

## 1.0.1

### Patch Changes

- @otwdesign/sdk@1.0.1
