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
  folder that has no install of its own, and that no workspace above lists as a member, it
  says that no site is installed there and runs nothing. The handbook, the admin's screens
  and the command's own messages say `npx otw-cms`.
- **A file that runs by itself starts `node cms.mjs …`**: a new site's scripts, Dockerfile
  and update workflow. `cms.mjs` is a small file in the site's root, kept by `cms generate`,
  that starts the site's own command by its file, never by a name. It works for typing too.
- **Where the command is looked for.** In the site's own `node_modules`; and, where the site
  is a member of a workspace (npm, Yarn and Bun keep a member's packages in the workspace's
  root), in the first workspace root above it, if that root's own list (`workspaces` in its
  package.json, `packages` in pnpm-workspace.yaml) names the site's folder. In no other folder
  above. `cms.mjs`, the `otw-cms` package and the update's reading of installed versions go
  by this one rule. Whoever can write a folder above your site can write such a list too, as
  they could a `node_modules` for Node itself: keep a site out of folders others write.
- New sites list `@otwdesign/cli` under `dependencies`. A site made with pnpm records the
  pnpm that made it (`packageManager`), so its Docker image installs with the same one.
- **What a name still is.** In an installed site a package manager gives a command's name to
  the package that declared it last, a dependency of a dependency included: a package you add
  can take `otw-cms`, as one can take `next`. `cms generate`, which every `dev`, `build` and
  update runs, looks at `otw-cms` and `cms` as a runner finds them from the site's folder (its
  own `node_modules/.bin`, then its workspace's), follows each to the file it starts, and
  says so, with the package's name, when that file isn't the site's own command. With npm,
  installing again from the lockfile (`npm ci`) gives the name back; with pnpm, Yarn and Bun
  it stays with a package the site depends on for as long as that package is there.
  `node cms.mjs` is never taken that way. (What the command itself imports, Node still finds
  by name, in the site's folder and then in the folders above: finish an install that was cut
  short before running anything.)
- **A site you have is put right by the program, in steps.**
  1. Update as you always did. The new `cms generate`, which the update runs, then lists every
     line it finds that still starts `cms` by its name, by file and line. It reads the scripts
     of `package.json` and every file of text in the site's folder and four folders down
     (Dockerfiles, compose files, workflows, deploy settings, shell scripts, unit files,
     READMEs, whatever they are called), for three spellings: `cms` with one of its parts
     after it (`cms migrate`), a runner before it (`npx cms`, `pnpm exec cms`), and a path
     through `node_modules/.bin`. It does not read the site's code and content (`src`, `app`,
     `pages`, `components`, `content`, `public`, test folders), what is installed or built,
     lockfiles or `.env` files, and it does not follow a name kept in a variable. It says what
     it read and what it left, and says the list again at every `dev` and `build` until none
     is left. **The last line of that first update is the old command's own, and still names
     `cms migrate`: type `npx otw-cms migrate`.** Under a `cms serve` from before 1.26.0 the
     list is in the build's log and not on the screen: run `npx otw-cms update --check` on
     the server to see it.
  2. Run `npx otw-cms update` once more. With nothing newer to install it still rewrites the
     four scripts where they are still the ones the site was made with, and, while anything
     of the site still starts the command by its name, moves `@otwdesign/cli` to
     `dependencies` and installs. If the install fails, or the command is stopped while it
     installs (Ctrl-C, a time limit), `package.json`, `cms.config.json` and the lockfile are
     put back as they were, and the same command does it again. A site that has a `cms.mjs`
     of its own, which isn't the launcher, keeps its scripts and is told to rename that file.
     (Inside a workspace, run it in the site's folder.) Under `cms serve`, an update from the
     admin does the same, and its last message on Dashboard › Updates says what it changed
     and how many lines are left.
  3. Change the lines it lists and can't change for you (`node cms.mjs migrate` in the
     Dockerfile's `ENTRYPOINT`, the three lines of `.github/workflows/cms-update.yml`, your
     README), and what isn't in the site's folder: `ExecStart` in a systemd unit, a deploy
     script on a server, a host's build settings.
  4. Under `cms serve`: the update from the admin replaces the site, not `cms serve` itself.
     Install in the site's folder and start `cms serve` again, once, so its own half of these
     fixes runs. Until you have, every screen of the admin says so to those who run updates,
     and so does the site's log when it starts.
  5. If a bare `npx cms` or `bunx cms` ever ran where the site's command wasn't installed, on a
     server or on your own machine, the other package ran. Remove it: `rm -rf "$(npm config get
cache)/_npx"` (`npm cache clean` leaves it), `bun pm cache rm` for bunx, and wherever it
     was installed for the whole machine `npm uninstall --global cms`, `pnpm remove --global
cms`, `yarn global remove cms` or `bun remove --global cms`. Then change the database
     password and `CMS_SECRET` that were in that environment.

**A form posted inside a frame is refused.** Frame headers alone could not keep a visitor's
click from being led onto a button inside another site's frame: a site's own `proxy.ts` writes
its headers after the CMS's, and a page reached by a client-side link never asked for a
document. So the door that acts refuses what it can tell, by the browser's own word.

- A request that changes something and that the browser marks as sent from inside a frame (a
  form posted in an `<iframe>`: `Sec-Fetch-Dest`) is answered 403 before any handler runs. That
  is every form of core's (signing in and out, the account, the consent screen, the forms of
  the admin) and every plugin's form.
- **Where the browser's word doesn't arrive.** Browsers send `Sec-Fetch-Dest` to a site they
  reach over https, and to localhost: every browser since 2023. So on an https site, a
  browser's post that carries a session's cookie and no `Sec-Fetch-Dest` at all is refused
  too, with a message that names the header. **If a proxy or CDN in front of your site
  removes `Sec-Fetch-*` headers, signed-in visitors' forms stop working until it passes them
  on**; a browser from before 2023 (Safari before 16.4) can sign in and can't post a form
  while signed in. A script that posts as a signed-in visitor with a session's cookie and an
  `Origin` must send the header as well, or use an API key. On a plain-http site that isn't
  localhost no browser sends the header, nothing can be told, and the frame headers are all
  that holds: serve a site over https.
- **What it can't tell:**
  - A script's request (`fetch()`, `XMLHttpRequest`, `sendBeacon`) is not marked by any
    browser, framed or not. A button that acts by script is not refused. Core's account,
    consent and sign-in pages act by forms only; the admin's media uploader, its media picker
    and direct uploads act by script, and no other site can frame the admin unless your own
    headers let it.
  - A form whose own `target` leaves the frame (`target="_top"`, `_parent`, `_blank`) is
    posted as a page of its own, and nothing a server is sent tells it apart. Core's forms
    set no target; check a plugin's or your own before you free its page for a frame.
  - By default no page of the site can be shown in another site's frame; where you free one
    (below), or your own `proxy.ts` opens one, such a button or form on it can be clicked
    through the frame: by a sibling address of your own domain as the signed-in visitor, by
    any other site as a guest.
- **Plugin authors:** a route or a site form that is meant to work inside a frame (a widget on
  other sites, a payment provider's challenge that posts back) says so with `embeddable: true`
  (`cms.routes.api()`, `cms.routes.action()`). An admin action can't. `embeddable` is about
  forms: it does not make a script's request any more or less reachable. Tests that post as
  a signed-in visitor to an `https://` address send `Sec-Fetch-Dest: document`, as a browser
  does.
- **If your site frames its own pages**, a form inside that frame no longer posts unless its
  route says `embeddable: true`.
- The frame headers stay, as the outer layer. Every answer carries
  `X-Frame-Options: SAMEORIGIN` and no policy of the CMS's, so an upload's sandbox and a
  policy of your own are no longer replaced (they were in 1.25.0). The account's pages keep
  `DENY` and `frame-ancestors 'none'` under every spelling of their address (`/%61ccount` missed
  it), and the admin `SAMEORIGIN` and `'self'`. A site's own `X-Frame-Options: DENY` is kept;
  any other value of a site's is replaced by the CMS's. A route's own `X-Frame-Options` is
  replaced too: a route that wants nobody to frame it says `frame-ancestors 'none'` in its
  policy. A `proxy.ts` that sets either header replaces the CMS's: leave both alone there.
- **`CMS_FRAMES=any` is no longer read** (it was new in 1.25.0); a site that sets it is told
  when it is built. To let another site show some of your pages, give those pages
  `Content-Security-Policy: frame-ancestors https://that.site` in `next.config`'s `headers()`.
  **What this leaves:** a page you free for a site can lead, by its client-side links, to
  other pages shown inside that site's frame, the account included. A form on any of them is
  refused where the browser's word arrives; a button that acts by script, and a form with a
  target of its own, are not. Free pages only for a site you trust, and none that carry
  such a button or form.

**Behind a proxy, name the header it writes. With none, say so.** With `CMS_TRUST_PROXY` set
and no `CMS_ADDRESS_HEADER`, the site used to work out which of `X-Forwarded-For` and
`X-Real-IP` its proxy wrote. It can't: a proxy writes one and passes the other on as the
visitor wrote it, Next.js fills `X-Forwarded-For` in itself, a tunnel in front writes neither.
Each rule that tried (1.24.0, 1.24.1, 1.25.0) ended by believing a header a visitor wrote, or
nobody: in 1.25.0 every visitor behind a proxy that writes only `X-Real-IP` shared one count.

- **No header is believed unless `CMS_ADDRESS_HEADER` names it.** Without it every visitor is
  counted as the proxy: they share each rate limit (a plugin's routes and forms, wrong API
  keys, connected sites), so one visitor can use up everyone's, and the request log shows the
  proxy on every line. **If you set `CMS_TRUST_PROXY`, set `CMS_ADDRESS_HEADER` too**:
  `x-forwarded-for` where your proxy writes that (most do; its last address is read),
  `x-real-ip` where it writes that, or your platform's own. **Name a header your proxy sets
  on every request.** One it only passes on is the visitor's to write: each request is then
  whoever it says it is, for a limit and for a key's list alike.
- `x-forwarded-for` is told apart from the framework's own: Next.js writes that header itself,
  with the connection's address, on a request that came without one, so behind a proxy that
  doesn't write it the header named itself as the visitor. Whether a request arrived with the
  header is now noted before the framework touches it, and only a request that did is
  believed in it. Where nothing notes that (a runtime that isn't Node's own server, such as
  Bun's; a site whose own instrumentation file doesn't call the CMS's `register()`),
  `x-forwarded-for` is not believed at all and the log says why: name a header there that the
  framework doesn't fill in, such as `x-real-ip`.
- **An API key's "Only from" list is asked about the caller's address, and what that is
  depends on what the site was told.**
  - Behind a proxy the site trusts, it is the address the proxy reports in the named header.
    While no header is named, or on a request that came without it, a key with a list is
    refused. (Taken for the caller's, the proxy's address let every visitor use a key that is
    good "only from the server".) A list of public addresses is as good as your proxy setting
    that header on every request.
  - **This server (`127.0.0.1`) or a private network (`10.…`, `192.168.…`) is never taken
    from a proxy's header**: a visitor writes it where the proxy only passes the header on,
    and would be the server. So a key can be limited to such addresses only where callers
    reach the site directly and the site was told so, with the new **`CMS_DIRECT=1`**. Under
    `cms serve` that goes in the environment of `cms serve`, whose own proxy then names a
    caller on the machine or its network as that caller. Behind any other proxy such a list
    can't be made. **A key you have with such a list stops working unless the site is reached
    directly and says so**; the site's log says why when it refuses one.
  - **`CMS_DIRECT=1` is your word, and nothing can check it.** The site says it back every
    time it starts. A request that arrives from this machine or a private network carrying a
    proxy's headers (`X-Forwarded-For` as it arrived, `X-Real-IP`, `Forwarded`, `Via`, a
    CDN's own) contradicts it: the log says so, and no key's list lets such a request in.
    A forwarder that adds no header can't be seen: **don't set `CMS_DIRECT` behind a
    container's published port, a TCP load balancer or a tunnel**, where every caller arrives
    from the forwarder's address.
  - Without a proxy and without `CMS_DIRECT`, a connection from this machine or a private
    network is let in by no list: a proxy nobody told the site of connects from exactly there.
  - A proxy nobody told the site of that connects from an address of the internet's can't be
    told from a visitor: declare your proxy.
- The site says what is wrong with these settings when its server starts, before any request:
  no header named, a header named without `CMS_TRUST_PROXY`, a `CMS_TRUST_PROXY` or
  `CMS_DIRECT` that isn't `1` or `true`, a name that isn't one, `CMS_DIRECT` beside a proxy,
  a `VERCEL=1` brought from Vercel in an environment file. Where a rate limit or a key's list
  is asked: once a minute at most when the named header isn't on a request, and once in ten
  when a request from this machine or a private network carries a proxy's headers at a site
  that trusts none.
- **`cms serve` asks the same of its own connections.** Told nothing, it takes a connection
  from the internet for its visitor's, one from this machine for a proxy's beside it (believed
  in the header `CMS_ADDRESS_HEADER` names, in the environment of `cms serve`), and **one from
  a private network for nobody's**: a load balancer or a proxy in another container connects
  from there, with every visitor behind it. Say which it is, in the environment of
  `cms serve`: `CMS_TRUST_PROXY=1` and `CMS_ADDRESS_HEADER` for a proxy of yours,
  `CMS_DIRECT=1` where callers on that network reach `cms serve` directly. **A `cms serve`
  reached straight from a private network needs `CMS_DIRECT=1`**: until then its visitors
  share one count and no key's list lets them in, and its log says so. Where `cms serve`
  doesn't know the visitor it tells the site "nobody" (an address no visitor has), which also
  keeps a release from before this version shut. Its releases need nothing set.
- On Vercel nothing needs setting. `VERCEL=1` on a server of your own (an environment file
  brought from Vercel) is not Vercel: a request that arrives there straight from the internet
  is counted by its own connection, whatever `X-Forwarded-For` it carries, and the log says
  to take `VERCEL` out.
- A request log's address is read from the header whole (a visitor's own list of 512 characters
  used to push the proxy's entry out of what was read).

Not verified: Windows; a real Cloudflare tunnel; requests that change something on real
Vercel (its frame headers and its wrong-key limit were read there).
