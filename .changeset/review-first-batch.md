---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
'@otwdesign/next': minor
'@otwdesign/cli': minor
'create-otw-cms': minor
---

Security, from the review of 1.25.0: the first fixes. Each asks something of a site that
exists, so read the three headings.

**The command is started as `node cms.mjs`. Never `npx cms`.** `npx cms` and `bunx cms` look
the command up by its name, and the package named `cms` on npm is someone else's. Where the
site's own command isn't installed they download that package and run it, or run it from
their cache, with the site's database address and secret in its environment. That was any
server installed without development dependencies (`NODE_ENV=production`,
`npm ci --omit=dev`), because that is where sites listed `@otwdesign/cli`; and any folder that
isn't an installed site. No name is safe to type: a package manager gives a command's name to
whichever package declared it last, and `npx` looks for it in the folders above a site.

- **One way to start it, for people and for files: `node cms.mjs …`**, in the site's folder
  (`node cms.mjs update`, `node cms.mjs migrate`). `cms.mjs` is a small file in the site's
  root, kept by `cms generate`. It names one path, the command's place in the site's own
  `node_modules`, and looks nowhere else: not in a folder above, and not by any name. Where
  that file isn't there it says so and starts nothing. A new site's scripts, Dockerfile and
  update workflow start it, and the handbook, the admin's screens and the command's own
  messages say it.
- **In a workspace that keeps its packages in its root** (npm, Yarn, Bun), a member's command
  is in the root's `node_modules`. Run it once by its path from the site's folder,
  `node ../../node_modules/@otwdesign/cli/bin/cms.js generate`, with as many `../` as lead
  there: `cms generate` writes into `cms.mjs` the path of the command that is running it, and
  the file works from then on, for everyone who has the repository. It reads no workspace's
  list of members and chooses between no folders. (pnpm links the command into the member's
  own `node_modules`: nothing to do.)
- New sites list `@otwdesign/cli` under `dependencies`. A site made with pnpm, or with Yarn 2
  or later, records the version that made it (`packageManager`), so its Docker image installs
  with the same one; a Yarn 1 site's image installs with `--frozen-lockfile`, the flag Yarn 1
  obeys.
- **A site you have is put right by the program, in steps.**
  1. Update as you always did, by the command's path to be sure whose it is:
     `node node_modules/@otwdesign/cli/bin/cms.js update`. The new `cms generate`, which the
     update runs, writes `cms.mjs`, and says so while scripts of `package.json` are still the
     ones the site was made with: it reads that one file, by the letter, and nothing else, at
     every `dev` and `build`. **The last line of that first update is the old command's own,
     and still names `cms migrate`: type `node cms.mjs migrate`.**
  2. Run `node cms.mjs update` once more. With nothing newer to install it still rewrites the
     four scripts (`dev`, `build`, `build:deploy`, `typecheck`) where they are still the
     scaffolder's text to the letter, and with them, once, moves `@otwdesign/cli` to
     `dependencies` and installs. A script you wrote yourself is yours, and so is moving the
     package back. A site that has a `cms.mjs` of its own, which isn't the launcher, keeps its
     scripts and is told to rename that file. (Inside a workspace, run it in the site's
     folder.) Under `cms serve`, an update from the admin does the same; what it changed is
     its last message on Dashboard › Updates, and a line in the log of `cms serve`.
  3. Read the other files yourself. No program can tell every line that starts a command
     from one that only names it: three readers were tried, and each missed lines that real
     shells and Docker start and listed lines that start nothing. So `node cms.mjs update
--check` shows the lines of the site's files that hold the word `cms` by itself, for you to
     judge (the update of step 2 shows them too): the scripts of `package.json`, and every
     file of text in the site's folder and six folders down, whatever it is called. Not the
     site's code and content (`src`, `app`, `pages`, `components`, `content`, `public`, test
     folders), what is installed or built, lockfiles, `.env` files, files over 512 kB, or more
     than the first 200 files of one folder; it says what it left unread, shows at most 40
     lines and counts the rest, and prints a `grep` line that searches everything. Change the
     lines that start the command (`node cms.mjs migrate` in the Dockerfile's `ENTRYPOINT`,
     the three lines of `.github/workflows/cms-update.yml`), and what isn't in the site's
     folder: `ExecStart` in a systemd unit, a deploy script on a server, a host's build
     settings. Nothing is decided by that list, and nothing is said of it at `dev` or `build`.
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
- **An update or a plugin whose install fails, or is stopped, is finished and not undone.**
  `cms update` and `cms plugin add` write `package.json` and then install. If the install
  fails or the command is stopped (Ctrl-C, a time limit, a closed terminal), the files stay
  as written and the command says the install did not finish. The next `node cms.mjs update`
  or `plugin` command finishes it first, before it looks at anything else. (The files used to
  be left changed with nothing said; putting them back can't put back what was already
  installed.) A plugin is listed in `cms.config.json` only once its package is installed, and
  is taken off the list before its package goes: a plugin that is listed and missing is
  looked for by Node in every folder above the site.
- `cms generate` replaces a file it keeps and never writes into the one that is there (a
  second name that file has elsewhere keeps what it held), and leaves a link, a folder or
  anything else of that name alone.

**A form posted inside a frame is refused.** Frame headers alone could not keep a visitor's
click from being led onto a button inside another site's frame: a site's own `proxy.ts` writes
its headers after the CMS's, and a page reached by a client-side link never asked for a
document. So the door that acts refuses what it can tell, by the browser's own word.

- A request that changes something and that the browser marks as sent from inside a frame (a
  form posted in an `<iframe>`: `Sec-Fetch-Dest`) is answered 403 before any handler runs. That
  is every form of core's (signing in and out, the account, the consent screen, the forms of
  the admin) and every plugin's form.
- **Where the browser's word doesn't arrive.** Browsers send `Sec-Fetch-Dest` to a site they
  reach over https, and to localhost: every browser since 2023, and with a post it is
  `document` (a form) or `empty` (a script). So on an https site, a browser's post that
  carries the cookie of a session and says neither is refused too, with a message that names
  the header: no header at all, one a proxy emptied, or any other word. **If a proxy or CDN
  in front of your site removes or empties `Sec-Fetch-*` headers, signed-in visitors' forms
  stop working until it passes them on as they are**; a browser from before 2023 (Safari
  before 16.4) can sign in, and while signed in can't post a form or sign out (its session
  ends after two weeks, or by “Log Out Everywhere” from another browser or an administrator). A cookie left by a session that has
  ended is nobody's, and doesn't keep its browser from signing in again. A script that posts
  as a signed-in visitor with a session's cookie and an `Origin` must send the header as
  well, or use an API key. A site is taken to be reached over https where the request, a
  proxy the site trusts or the Site address in Settings says so: a Site address left on
  `http://` after the site moved behind TLS no longer switches this off, and the log says to
  change it. On a plain-http site that isn't localhost no browser sends the header, nothing
  can be told, and the frame headers are all that holds: serve a site over https.
- **What it can't tell:**
  - A script's request (`fetch()`, `XMLHttpRequest`, `sendBeacon`) is not marked by any
    browser, framed or not. A button that acts by script is not refused. Core's account,
    consent and sign-in pages act by forms only; the admin's media uploader, its media picker
    and direct uploads act by script, and no other site can frame the admin unless your own
    headers let it.
  - A form whose own `target` leaves the frame (`target="_top"`, `_parent`, `_blank`) is
    posted as a page of its own, and nothing a server is sent tells it apart. Core's forms
    set no target; check a plugin's or your own before you free its page for a frame.
  - Behind a proxy that takes the browser's word off, a form posted by a guest is not
    refused: the refusal is for a post that acts as someone signed in. A plugin's own cookie
    (a cart, a form's step) is not a session.
  - By default no page of the site can be shown in another site's frame; where you free one
    (below), or your own `proxy.ts` opens one, such a button or form on it can be clicked
    through the frame: by a sibling address of your own domain as the signed-in visitor, by
    any other site as a guest.
- **Plugin authors:** a route or a site form that is meant to work inside a frame (a widget on
  other sites, a payment provider's challenge that posts back) says so with `embeddable: true`
  (`cms.routes.api()`, `cms.routes.action()`). An admin action can't. `embeddable` is about
  forms: it does not make a script's request any more or less reachable. A route a browser
  posts to by itself with another word (a reporting endpoint: `report`) sets it too. Tests
  that post as a signed-in visitor to an `https://` address send `Sec-Fetch-Dest: document`,
  as a browser does.
- **If your site frames its own pages**, a form inside that frame no longer posts unless its
  route says `embeddable: true`.
- The frame headers stay, as the outer layer. Every answer of the site's own carries
  `X-Frame-Options: SAMEORIGIN` and no policy of the CMS's, so an upload's sandbox and a
  policy of your own are no longer replaced (they were in 1.25.0). (A redirect the framework
  answers by itself, for a trailing slash, carries none and shows nothing.) The account's pages keep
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

**Behind a proxy, name the header it writes. An address of the server opens nothing.** With
`CMS_TRUST_PROXY` set and no `CMS_ADDRESS_HEADER`, the site used to work out which of
`X-Forwarded-For` and `X-Real-IP` its proxy wrote. It can't: a proxy writes one and passes the
other on as the visitor wrote it, Next.js fills `X-Forwarded-For` in itself, a tunnel in front
writes neither. Each rule that tried (1.24.0, 1.24.1, 1.25.0) ended by believing a header a
visitor wrote, or nobody: in 1.25.0 every visitor behind a proxy that writes only `X-Real-IP`
shared one count.

- **No header is believed unless `CMS_ADDRESS_HEADER` names it.** Without it every visitor is
  counted as the proxy: they share each rate limit (sign-in, a plugin's routes and forms,
  wrong API keys, connected sites), so one visitor can use up everyone's, and the request log
  shows the proxy on every line. **If you set `CMS_TRUST_PROXY`, set `CMS_ADDRESS_HEADER`
  too**: `x-forwarded-for` where your proxy writes that (most do; its last address is read),
  `x-real-ip` where it writes that, or your host's own. **Name a header your proxy sets on
  every request.** One it only passes on is the visitor's to write: each request is then
  whoever it says it is, for a limit and for a key's list alike.
- `x-forwarded-for` is told apart from the framework's own: Next.js writes that header itself,
  with the connection's address, on a request that came without one, so behind a proxy that
  doesn't write it the header named itself as the visitor. Whether a request arrived with the
  header is now noted before the framework touches it, and only a request that did is
  believed in it. Where nothing notes that (a runtime that isn't Node's own server, such as
  Bun's; a site whose own instrumentation file doesn't call the CMS's `register()`),
  `x-forwarded-for` is not believed at all and the log says why: name a header there that the
  framework doesn't fill in, such as `x-real-ip`.
- **An API key's "Only from" list takes addresses of the internet only.** This server
  (`127.0.0.1`), a private network (`10.…`, `192.168.…`) and every other address no visitor
  from the internet has can't be listed, and no caller is taken to come from one for a
  list, whoever says so: the connection, a proxy's header, `cms serve`. Behind a proxy every
  visitor arrives from such an address, a visitor can write one into a header the proxy
  passes on, and nothing a site is told tells those from a caller that is really there. In
  1.25.0 the proxy's own address, taken for the caller's, let every visitor use a key that
  was good "only from the server". **A key you have that is limited to the server or a
  private network stops working there**: Users › API Keys marks it, and the log says why
  when it is refused. For a script on the server itself, make a key without a list. A list
  of public addresses works as before: behind a proxy it is asked about the address the
  proxy reports in the named header (and is as good as the proxy setting that header on
  every request); with no proxy, about the connection's own.
- **Vercel is set up like any proxy.** `VERCEL=1` used to switch `X-Forwarded-For` on by
  itself. That variable travels in environment files to servers that are not Vercel, where
  the header is a visitor's to write. It is no longer read. **On Vercel, set
  `CMS_TRUST_PROXY=1` and `CMS_ADDRESS_HEADER=x-real-ip`** in the project's environment
  variables. Vercel writes `X-Real-IP` itself on every request, with the visitor's own
  address, whatever the visitor sent (read on a real deployment). Not `x-forwarded-for`
  there: nothing on Vercel notes whether a request arrived with it, so the site never
  believes it. Until you set both, every visitor is counted as one and they share each rate
  limit, sign-in's included, and the site says so when it starts.
- The site says what is wrong with these settings when its server starts: no header named, a
  header named without `CMS_TRUST_PROXY`, a `CMS_TRUST_PROXY` that isn't `1` or `true`, a
  name that isn't one, `VERCEL=1` with no proxy told of. (A site whose own instrumentation
  file doesn't call the CMS's `register()` says it at its first request.) Where a rate limit
  or a key's list is asked: once a minute at most for each reason a key was refused or the
  named header wasn't on a request, and once in ten when a request from this machine or a
  private network carries a proxy's headers at a site that trusts none. That last one looks
  for the common headers only; nothing is decided by it.
- **`cms serve` goes by the same rule.** It names the site a visitor from the connection
  itself, from the internet or a private network, and from the header `CMS_ADDRESS_HEADER`
  names (in the environment of `cms serve`) for a proxy of yours: one beside it on the same
  machine, or elsewhere once `CMS_TRUST_PROXY=1` says so. Visitors behind a proxy nobody told
  it of are counted as that proxy, and its log says so where a request shows it. Where it
  doesn't know the visitor it tells the site "nobody" (an address no visitor has). It never
  sends an empty address, and drops a connection that has none left. Its releases need
  nothing set.
- **After Roll back to a release from before 1.26.0**, that release has none of these rules.
  `cms serve` then names it only visitors that connect from the internet themselves: behind
  a proxy of yours every visitor is counted as one, and no key with a list works, until you
  update again. The roll back's message and the log of `cms serve` say so.
- The addresses "no visitor from the internet has" follow IANA's registries: beside the
  private ranges, `0.0.0.0/8`, `192.0.0.0/24`, `198.18.0.0/15`, `224.0.0.0/3`, `fec0::/10`, and
  an IPv4 address of those written inside an IPv6 one (`::ffff:`, NAT64, 6to4). A link-local
  caller is read without the interface it came by.
- A request log's address is read from the header whole (a visitor's own list of 512 characters
  used to push the proxy's entry out of what was read).

Not verified: Windows; Yarn 2 and later; a real Cloudflare tunnel.
