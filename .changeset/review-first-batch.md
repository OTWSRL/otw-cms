---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
'@otwdesign/next': minor
'@otwdesign/cli': minor
'create-otw-cms': minor
---

Security, from the review of 1.25.0: the first fixes. Each asks something of a site that
exists, so read the three headings.

**The command is `otw-cms`. Never `npx cms`.** `npx cms` and `bunx cms` look the command up by
its name, and the package named `cms` on npm is someone else's. Where the site's own command
isn't installed they download that package and run it, or run it from their cache, with the
site's database address and secret in its environment. That was any server installed without
development dependencies (`NODE_ENV=production`, `npm ci --omit=dev`), because that is where
sites listed `@otwdesign/cli`; and any folder that isn't an installed site.

- **Type `npx otw-cms …`** (`npx otw-cms update`, `npx otw-cms migrate`). `@otwdesign/cli` now
  has that name beside `cms`, and the package `otw-cms` on npm is the project's own: in a
  folder where no site is installed it says so and runs nothing. The handbook, the admin's
  screens and the command's own messages say `npx otw-cms`.
- **A file that runs by itself starts the command's file**:
  `node node_modules/@otwdesign/cli/bin/cms.js …`, in a new site's scripts, Dockerfile and
  update workflow. A name in `node_modules/.bin` belongs to whichever package put it there
  last; the file is the CLI's own. (Node still finds what that file imports by name, in the
  site's folder and then in the folders above: finish an install that was cut short before
  running anything.)
- New sites list `@otwdesign/cli` under `dependencies`.
- **A site you have is put right by the program, in two steps.**
  1. Update as you always did. The new `cms generate`, which the update runs, then lists every
     place the site still starts `cms` by its name, by file and line: `package.json`, the
     Dockerfile, the README, the workflows. It says so again at every `dev` and `build` until
     none is left.
  2. Run `npx otw-cms update` once more. With nothing newer to install it still moves
     `@otwdesign/cli` to `dependencies`, installs, and rewrites the four scripts where they are
     still the ones the site was made with. Under `cms serve`, an update from the admin does
     the same and says so in the update's log.
  3. Change the lines it lists and can't change for you: the Dockerfile's
     `ENTRYPOINT ["node", "node_modules/@otwdesign/cli/bin/cms.js", "migrate"]`, the three
     lines of `.github/workflows/cms-update.yml`, your README; and what isn't in the site's
     folder: `ExecStart` in a systemd unit, a deploy script on a server.
  4. Under `cms serve`: the update from the admin replaces the site, not `cms serve` itself.
     Install in the site's folder and start `cms serve` again, once, so its own half of these
     fixes runs.
  5. If a bare `npx cms` or `bunx cms` ever ran where the site's command wasn't installed, on a
     server or on your own machine, the other package ran. Remove it: `rm -rf "$(npm config get
cache)/_npx"` (`npm cache clean` leaves it), `npm uninstall --global cms` if it was
     installed for the machine, `bun pm cache rm` for bunx. Then change the database password
     and `CMS_SECRET` that were in that environment.

**What acts refuses a framed click.** Frame headers alone could not keep a visitor's click from
being led onto a button inside another site's frame: a site's own `proxy.ts` writes its headers
after the CMS's, and a page reached by a client-side link never asked for a document. So the
door that acts refuses.

- A request that changes something and that the browser marks as sent from inside a frame (a
  form posted in an `<iframe>`: `Sec-Fetch-Dest`) is answered 403 before any handler runs: every
  action of core's (sign-in and sign-out, the account, the consent screen, the whole admin) and
  every plugin's route and form.
- **Plugin authors:** a route or a site form that is meant to work inside a frame (a widget on
  other sites, a payment provider's challenge that posts back) says so with `embeddable: true`
  (`cms.routes.api()`, `cms.routes.action()`). An admin action can't.
- **If your site frames its own pages**, a form inside that frame no longer posts unless its
  route says `embeddable: true`.
- The frame headers stay, as the outer layer. Every answer carries
  `X-Frame-Options: SAMEORIGIN` and no policy of the CMS's, so an upload's sandbox and a
  policy of your own are no longer replaced (they were in 1.25.0). The account's pages keep
  `DENY` and `frame-ancestors 'none'` under every spelling of their address (`/%61ccount` missed
  it), and the admin `SAMEORIGIN` and `'self'`. A site's own `X-Frame-Options: DENY` is kept;
  any other value of a site's is replaced by the CMS's. A route's own `X-Frame-Options` is
  replaced too: a route that wants nobody to frame it says `frame-ancestors 'none'` in its
  policy.
- **`CMS_FRAMES=any` is no longer read** (it was new in 1.25.0); a site that sets it is told
  when it is built. To let another site show some of your pages, give those pages
  `Content-Security-Policy: frame-ancestors https://that.site` in `next.config`'s `headers()`.
  **What this leaves:** a page you free for a site can lead, by its client-side links, to
  other pages shown inside that site's frame, the account included. They can be shown there;
  no click on them does anything. Free pages only for a site you trust.

**Behind a proxy, name the header it writes.** With `CMS_TRUST_PROXY` set and no
`CMS_ADDRESS_HEADER`, the site used to work out which of `X-Forwarded-For` and `X-Real-IP` its
proxy wrote. It can't: a proxy writes one and passes the other on as the visitor wrote it,
Next.js fills `X-Forwarded-For` in itself, a tunnel in front writes neither. Each rule that
tried (1.24.0, 1.24.1, 1.25.0) ended by believing a header a visitor wrote, or nobody: in 1.25.0
every visitor behind a proxy that writes only `X-Real-IP` shared one count.

- **No header is believed unless `CMS_ADDRESS_HEADER` names it.** Without it every visitor is
  counted as the proxy: they share each rate limit (a plugin's routes and forms, wrong API
  keys, connected sites), so one visitor can use up everyone's, and the request log shows the
  proxy on every line. **If you set `CMS_TRUST_PROXY`, set `CMS_ADDRESS_HEADER` too**:
  `x-forwarded-for` where your proxy writes that (most do; its last address is read),
  `x-real-ip` where it writes that, or your platform's own. Name a header your proxy sets on
  every request: one it only passes on is the visitor's to write.
- **An API key that is only good from some addresses** is asked about the visitor's address
  and never the proxy's: while no header is named, or on a request that came without the named
  one, such a key is refused. (Taken for the visitor's, the proxy's address would have let
  every visitor use a key that is good "only from the server".)
- The site says what is wrong with these settings when its server starts, before any request:
  no header named, a header named without `CMS_TRUST_PROXY`, a `CMS_TRUST_PROXY` that isn't
  `1` or `true`, a name that isn't one. And once a minute at most when the named header isn't
  on a request.
- **With a proxy in front of `cms serve`**, one on the same machine included: set
  `CMS_ADDRESS_HEADER` in the environment of `cms serve`. `cms serve` passes on to the site
  only an address it knows to be the visitor's, and says once what stands in the way. Its
  releases need nothing set.
- On Vercel nothing needs setting.
- A request log's address is read from the header whole (a visitor's own list of 512 characters
  used to push the proxy's entry out of what was read).
