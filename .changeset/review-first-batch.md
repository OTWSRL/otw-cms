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
  root, kept by `cms generate`. It starts the command installed in the site's own
  `node_modules` whenever that is there, and looks for it by no name. Only a site that has
  none (a workspace member, below) is started from the one folder above that its own line
  names; with neither it says which path it looked at and starts nothing. A new site's
  scripts, Dockerfile and update workflow start it, and the handbook, the admin's screens and
  the command's own messages say it.
- **In a workspace that keeps its packages in its root** (npm, Yarn 1), a member has no
  command of its own: it is in the root's `node_modules`. Run it once by its path from the
  site's folder, `node ../../node_modules/@otwdesign/cli/bin/cms.js generate`, with as many
  `../` as lead there: `cms generate` writes into `cms.mjs` the path of the command that is
  running it, and the file starts that one while the member has none of its own. Commit the
  file; the path is the same on every clone of the repository laid out the same way. It reads
  no workspace's list of members and chooses between no folders. Once the member has its own
  install (pnpm links one in; so does a newer Bun), that one is started, and the next
  `cms generate` puts the line back to it. Yarn 2 and later work with
  `nodeLinker: node-modules` only: at Yarn's default (Plug'n'Play) no `node_modules` holds
  the command, and `dev` and `build` fail as they did in 1.25.0.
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
     and still names `cms migrate`: type `node cms.mjs migrate`.** A member of a workspace
     that keeps its packages in its root (npm, Yarn 1) has no command of its own to run by
     that path, and 1.25.0's, run from the root, refuses the member: install the new
     version for the member from the workspace's root first
     (`npm install @otwdesign/next@^1.26.0 @otwdesign/cli@^1.26.0 -w <member>`; with Yarn 1,
     write `^1.26.0` for every `@otwdesign/` package the member's `package.json` lists, then
     `yarn install` in the root, not `yarn workspace <member> add`, which leaves the packages
     it doesn't name at the version before), then in the member's folder run
     `node ../../node_modules/@otwdesign/cli/bin/cms.js generate`, with as many `../` as
     lead to the root, which writes `cms.mjs`, and go on from step 2.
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
     folders), what is installed or built, lockfiles, environment files (`.env`, `.env.local`,
     `prod.env`), files over 512 kB, or more than the first 200 files of one folder; it says
     what it left unread, shows at most 40 lines and counts the rest, and prints a `grep` line
     that searches everything. It shows each line by its file and line number, not by what
     it says: a line that holds the word often holds a database's address and password too,
     and its output may end in a CI's log. Open each to judge it. Change the
     lines that start the command (`node cms.mjs migrate` in the Dockerfile's `ENTRYPOINT`,
     the three lines of `.github/workflows/cms-update.yml`), and what isn't in the site's
     folder: `ExecStart` in a systemd unit, a deploy script on a server, a host's build
     settings. Nothing is decided by that list, and nothing is said of it at `dev` or `build`.
  4. Under `cms serve`: the update from the admin replaces the site, not `cms serve` itself.
     Install in the site's folder and start `cms serve` again, once, so its own half of these
     fixes runs. Until you have, every screen of the admin says so to those who run updates.
  5. If a bare `npx cms` or `bunx cms` ever ran where the site's command wasn't installed, on a
     server or on your own machine, the other package ran. Remove it: `rm -rf "$(npm config get
cache)/_npx"` (`npm cache clean` leaves it), `bun pm cache rm` for bunx, and wherever it
     was installed for the whole machine `npm uninstall --global cms`, `pnpm remove --global
cms`, `yarn global remove cms` or `bun remove --global cms`. Then change the database
     password and `CMS_SECRET` that were in that environment.
- **An update or a plugin whose install fails, or is stopped, is not undone: it is said.**
  `cms update` and `cms plugin add` write `package.json` and then install. Where the run
  stops before its last step (an install that fails, a write refused, Ctrl-C, a time limit,
  a closed terminal), it says then what is left of it, from its own plan: the steps as you
  do them in the site's folder (your package manager's install, `node cms.mjs generate`; for
  a plugin, its line in `cms.config.json` or the package manager's own removal; with
  `--commit`, the branch to commit on) and its own last words (for an update, stopping the
  site and `node cms.mjs migrate`, which backs up first). A run stopped before its first
  write says nothing was changed. Nothing is kept for a later run to read: a note of what a
  run meant to do failed five rounds of review, finished on its word or named back as
  advice. A run killed outright (`kill -9`, a lost machine) says nothing, as a package
  manager doesn't; `update --check` says where `package.json` asks for a version that isn't
  installed, and the site's build runs `node cms.mjs generate` itself. Don't stash the
  changed files to start again: `package.json` and the lockfile may hold the update.
  Every read of `package.json`
  and `cms.config.json` is bounded (a plugin's own `package.json` too, in the site and in
  every folder above it), and they are written through no link, nor into a pipe;and they are written through no link; one with another
  name elsewhere (a hard link) is replaced, never written into. A lookup of the registry
  that gets no answer in a minute is given up, and one in flight ends when `cms serve`
  stops. (The files used to be left changed with nothing said;
  putting them back can't put back what was already installed.) A plugin is listed in
  `cms.config.json` only once its package is installed, and is taken off the list before its
  package goes: a plugin that is listed and missing is looked for by Node in every folder
  above the site.
- `cms generate` replaces a file it keeps and never writes into the one that is there (a
  second name that file has elsewhere keeps what it held), and leaves a link, a folder or
  anything else of that name alone. It writes and removes nothing in a folder that leads
  outside the site (a link), and says so.
- `update --check`'s list of the lines that hold the word `cms`, and the search it prints for
  you to run, show file and line only: a line may hold a password.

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
  ends after two weeks, or when an administrator logs the account out everywhere, on
  Users). A cookie left by a session that has
  ended is nobody's, and doesn't keep its browser from signing in again. A script that posts
  as a signed-in visitor with a session's cookie and an `Origin` must send the header as
  well, or use an API key. A site is taken to be reached over https where the request, a
  proxy the site trusts or the Site address in Settings says so: a Site address left on
  `http://` after the site moved behind TLS no longer switches this off. Nothing tells you of
  such a Site address: a request's own word can't be what says it, since the framework
  builds a request's address from any caller's `X-Forwarded-Proto`. Change it under
  Settings › General when the site moves behind TLS. A site behind TLS that trusts no proxy
  and keeps an `http://` Site address refuses every form as cross-origin, its Settings form
  included, as 1.25.0 did: tell it of the proxy (`CMS_TRUST_PROXY`), or set `SITE_URL`, to
  reach Settings. The Site address decides more than the links sent elsewhere: it is one of the
  words for https here, and for the session cookie's `Secure`. On a plain-http site that
  isn't localhost no browser sends the header, nothing can be told, and the frame headers are
  all that holds: serve a site over https.
- **What it can't tell:**
  - A script's request (`fetch()`, `XMLHttpRequest`, `sendBeacon`) is not marked by any
    browser, framed or not. A button that acts by script is not refused. Core's account,
    consent and sign-in pages act by forms only; the admin's media uploader, its media picker
    and direct uploads act by script, and no other site can frame the admin unless your own
    headers let it.
  - A site's own service worker that sends a page's post on with `fetch()` (offline support,
    a plugin's or your own) turns the form into a script's request, which no browser marks:
    inside a frame such a form is not refused. A worker should let navigations pass as they
    are (no `respondWith()` for them), or not handle posts.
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
  (`cms.routes.api()`, `cms.routes.action()`). It is `true` or it is nothing: any other value
  is not taken. An admin action can't, whatever it says. `embeddable` is about forms: it does
  not make a script's request any more or less reachable. A route a browser posts to by
  itself with another word (a reporting endpoint: `report`) sets it too. A test whose Site
  address is `https://`, or that posts to an `https://` address, sends
  `Sec-Fetch-Dest: document` with each post that acts as a signed-in visitor, as a browser
  does: `@otwdesign/testing`'s `request()` sends none, and the post is refused without it.
- **If your site frames its own pages**, a form inside that frame no longer posts unless its
  route says `embeddable: true`.
- The frame headers stay, as the outer layer. Every answer of the site's own carries
  `X-Frame-Options: SAMEORIGIN` and no policy of the CMS's, so an upload's sandbox and a
  policy of your own are no longer replaced (they were in 1.25.0). (What the framework
  answers by itself carries none and shows nothing of the site's: a redirect for a trailing
  slash, and its error page for an address it can't read, such as `/%`.) The account's pages keep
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
  counted as the proxy: they share each rate limit that counts by address (a plugin's routes
  and forms, wrong API keys, connected sites; sign-in counts by the email address instead),
  so one visitor can use up everyone's, and the request log shows the proxy on every line. **If you set `CMS_TRUST_PROXY`, set `CMS_ADDRESS_HEADER`
  too**: `x-forwarded-for` where your proxy writes that (most do; its last address is read),
  `x-real-ip` where it writes that, or your host's own. **Name a header your proxy sets on
  every request.** One it only passes on is the visitor's to write: each request is then
  whoever it says it is, for a limit and for a key's list alike.
- **A proxy's word is taken from its own connections only.** `CMS_TRUST_PROXY=1` trusts a
  proxy on this machine: nginx or Caddy beside the site, Vercel's own front (which reaches a
  function from this machine's loopback). A proxy anywhere else, another container, a load
  balancer, a CDN, is trusted by its addresses: list them, or its ranges, instead of `1`, as
  your network's settings or its provider's published list give them
  (`CMS_TRUST_PROXY=172.18.0.5`, `173.245.48.0/20,2400:cb00::/32`), never as a log names
  them. No private network is trusted whole: a container engine can hand every caller of a
  published port to the site from its gateway on one (Docker Engine on Linux does it over
  IPv6). A request that connects from anywhere else is its own caller for its address and for the
  site's own host (`X-Forwarded-Host`), whatever it writes. (Next.js itself builds a
  request's own address from any caller's `X-Forwarded-Proto`; with no Site address that
  caller's word decides whether its own post is refused and the scheme of what the site
  writes in answer to it: links in its pages, and `robots.txt` and the sitemaps, which are
  cached for ten minutes. Emails take the Site address only. Set it.) A connection nobody noted (a
  reset connection Node still hands over, Bun's server, a site whose instrumentation file
  doesn't call the CMS's `register()`, the first request of a serverless instance) is
  nobody: its visitor is unknown, counted with every other unknown one, and no key with a
  list opens for it. On Bun behind a proxy with no Site address every form is refused as
  from another site, and the log says so with what puts it right: `SITE_URL`, or Node's own
  server. An IPv4 range matches IPv4 callers, an IPv6 range IPv6 ones (Node's own matcher
  took every IPv4 caller into an IPv6 range as wide as `::/96`), and an IPv4 range written
  the IPv6 way is the IPv4 range it names. Not read, and said at start: a range wider than
  an IPv4 `/8` or an IPv6 `/16` (`0.0.0.0/0`, `::ffff:0:0/96`) unless it lies wholly within a
  private network (`10.0.0.0/8`, `fc00::/7` are read); a 6to4, Teredo or NAT64 range that
  carries more of the IPv4 internet than a `/8` (`2002::/16`, `2001::/32`, `64:ff9b::/96`),
  since those carry the internet's callers though none is a public address; and an address
  with an interface (`fe80::1%eth0`). The site and `cms serve` say back at every
  start whose word they take: this machine, and how many ranges, with the first six.
  **Until a CDN in front is listed**, the site doesn't take its word for the site's own
  address either: with no Site address, every form posted through it is refused as from
  another site, the first-run form included. Where a request from elsewhere carries the
  named header where a limit or a key's list is asked, the log says so. Where a post is
  refused and the site has no Site address, the log speaks only of one from the site's own
  address as the forwarding headers it arrived with describe it (as noted when it arrived:
  the framework fills `X-Forwarded-Host` and `-Proto` in on every request): an honest page
  behind a proxy whose word wasn't taken; a stranger's page, a script's post and a site
  with a Site address are said nothing. Each such line is said at once the first time, then
  how many there were since when, by date, as a window of ten minutes ends or with the next
  one. A count names nothing of any one request, and no line says from where: a line that
  named an address could be made to name a stranger's, by strangers who send more than your
  CDN does, and listing it would trust the stranger. Behind NAT64, 6to4 or Teredo, a visitor
  is counted by the IPv4 address its tunnel carries, never as one with every other visitor
  of that tunnel. (An IPv6 visitor is otherwise counted by its `/64`: one given a `/56` or a
  `/48` holds many, and can use as many counts.) A request from this machine that carries nothing of a proxy's, a header
  being named, is this machine's own (a health check, a cron), as under `cms serve`; its
  line says so, and what to do if a proxy on this machine writes nothing.
- `x-forwarded-for` is told apart from the framework's own: Next.js writes that header itself,
  with the connection's address, on a request that came without one, so behind a proxy that
  doesn't write it the header named itself as the visitor. Whether a request arrived with the
  header is now noted before the framework touches it, and only a request that did is
  believed in it. Where nothing notes a request's connection (a runtime that isn't Node's own
  server, such as Bun's; a site whose own instrumentation file doesn't call the CMS's
  `register()`), no header is believed at all, since nothing shows the connection is the
  proxy's: every visitor there is one unknown visitor, and the log says to run the site on
  Node's own server with an instrumentation file that calls the CMS's `register()`.
- **An API key's "Only from" list takes addresses of the internet only.** This server
  (`127.0.0.1`), a private network (`10.…`, `192.168.…`) and every other address no visitor
  from the internet has can't be listed, and no caller is taken to come from one for a
  list, whoever says so: the connection, a proxy's header, `cms serve`. Behind a proxy every
  visitor arrives from such an address, a visitor can write one into a header the proxy
  passes on, and nothing a site is told tells those from a caller that is really there. In
  1.25.0 the proxy's own address, taken for the caller's, let every visitor use a key that
  was good "only from the server". **A key you have that is limited to the server or a
  private network stops working there**: Users › API Keys marks each such entry, says a key
  whose entries are all such works from nowhere, and the log says why when it is refused,
  counted, never naming the caller's address: named beside the advice to list a proxy's
  addresses, it let a stranger with a stolen key be listed as the proxy. An
  older entry that takes in public addresses as well (`0.0.0.0/0`, `2000::/3`) is not marked
  and still matches those; a new list can't hold it. For a script on the server itself, make
  a key without a list. A list of public addresses works as before where the site is told
  how to read the visitor: behind a proxy it is asked about the address the proxy reports in
  the named header (and is as good as the proxy setting that header on every request); with
  no proxy, about the connection's own. A site behind a proxy it wasn't told of (Vercel
  until the two settings below) sees every caller as the proxy, and refuses every key with a
  list.
- **Vercel is set up like any proxy.** `VERCEL=1` used to switch `X-Forwarded-For` on by
  itself. That variable travels in environment files to servers that are not Vercel, where
  the header is a visitor's to write. It is no longer read. **On Vercel, set
  `CMS_TRUST_PROXY=1` and `CMS_ADDRESS_HEADER=x-real-ip`** in the project's environment
  variables. Vercel writes `X-Real-IP` itself on every request, with the visitor's own
  address, whatever the visitor sent (read on a real deployment). Not `x-forwarded-for`
  there: the first request an instance answers after it starts is noted by nothing, and on
  it that header is not believed. **Until you set both, every visitor is counted as one for
  each limit that counts by address, and every API key with an "Only from" list is refused
  to its holder**: Vercel connects to the function from this machine's loopback address. The
  site says both when it starts.
- The site says what is wrong with these settings when its server starts: no header named, a
  header named without `CMS_TRUST_PROXY`, a `CMS_TRUST_PROXY` that isn't `1` or `true`, a
  name that isn't one, an entry of `CMS_TRUST_PROXY` that is no address or range,
  `VERCEL=1` with no proxy told of. (A site whose own instrumentation file doesn't call the
  CMS's `register()` says it at its first request, and counts that request's visitor as
  unknown.) Where a rate limit or a key's list is asked: once a minute at most where the
  named header wasn't on a request; counted, at most once in ten minutes, each reason a key
  was refused, a request from past the proxy carrying the named header, and a request from
  this machine or a private network carrying a proxy's headers at a site that trusts none
  (said where a post is refused for it too: behind such a proxy every form is refused until
  `CMS_TRUST_PROXY` or `SITE_URL` is set). None of these lines names the caller's address:
  one that did, beside advice to list a proxy's addresses, let strangers be listed. A name
  for `CMS_ADDRESS_HEADER` that never carries an address (Host, X-Forwarded-Host, Origin
  and the like) is not read, and said; nor is `Forwarded`, whose address (`for=`) is in a
  grammar of its own the site doesn't read.
  That last one looks for `X-Forwarded-For`, `X-Real-IP`, `Forwarded`, `Via` and the common
  CDN headers only: a proxy that writes none of them (a tunnel, nginx's `proxy_pass` alone) is
  not seen, and every visitor behind it is counted as the proxy with nothing said. Nothing
  is decided by these lines. A request through a unix socket is this machine's.
- **`cms serve` goes by the same rule.** It names the site a visitor from the connection
  itself, from the internet or a private network, and from the header `CMS_ADDRESS_HEADER`
  names for a proxy of yours: one beside it on the same machine, or one anywhere else once
  `CMS_TRUST_PROXY` lists its addresses or ranges; any other connection is its own caller. It reads both settings from its own
  environment and from the site's `.env` files (as `next start` does), and says back at
  every start whose word it takes and from where. Visitors behind a proxy nobody told it of
  are counted as that proxy, and its log says so where a request shows it: the first at
  once, then once in ten minutes for each kind how many there were, never from where. A header named without `CMS_TRUST_PROXY` is believed from this machine
  only, and said back at start too. A forwarder on the same machine that adds no header (nginx's
  `proxy_pass` alone, a TCP proxy or tunnel) makes every visitor this machine's: they are
  counted together with the server's own scripts, and nothing is said. Where it doesn't know
  the visitor it tells the site "nobody" (an address no visitor has). It never sends an empty
  address, and drops a connection that has none left. Its releases need nothing set.
- **After Roll back to a release from before 1.26.0**, that release has none of these rules.
  `cms serve` then names it only visitors that connect from the internet themselves: behind
  a proxy of yours every visitor is counted as one, and a key whose list names particular
  addresses is refused (one whose list takes in every address, such as `::/0`, opens for
  everyone, as it did there), until you update again. **`cms serve` never rolls back to
  such a release**: Dashboard › Updates offers no Roll back to one, and the request is
  refused: going back across 1.26.0 isn't supported, and the way back is a backup of the
  server from before the update. (Started by hand outside `cms serve`, a release loses the
  database folder, the address it listens on and the rules `cms serve` gives it: on the
  embedded database it opened an empty site's set-up form to anyone.) No other job puts one
  live either: an update, a plugin's install or removal, or an automatic update whose
  release has a CMS from before 1.26.0, or moves a package the job didn't plan (the site's
  files behind the release that runs), fails before the switch and names the folder to copy
  the site's files from. An older release still answers
  where the record says so at start; then the log of `cms serve` says so at every start,
  and so does the last word of any job that keeps it live. The older release's own screen
  is told nothing, and shown no failed check, which it would read as "the latest version":
  a note made to ride on it failed four rounds of review. `cms serve`
  never tells you to install an older version of itself, a command it prints included. A release is known by the version of `@otwdesign/next` it has
  installed: a build that kept an older number (a checkout of the CMS between two releases)
  is taken for that older release.
- An update or a Roll back whose state can't be saved right after the switch (a `.cms`
  folder left by a `sudo`, a full disk) leaves that release answering and ends as failed,
  saying that a restart of `cms serve` would start the release before, and how to put it
  right; the next job of any kind records it and says so, with the folder to copy the site's
  files from, a Roll back that fails included. One whose last step, copying the release's files back to
  the site, fails (a file `cms serve` can't write, the lockfile included) leaves that
  release answering and `cms serve` up, and ends as failed, naming the release's folder to
  copy `package.json`, the lockfile and the route files from. A site with a local package
  (`file:`, `link:`) keeps its own lockfile, and the job's last words name the command that
  brings it to what runs (never `@otwdesign/cli`, which is `cms serve` itself). Nothing is
  copied back through a link in the site, or into a folder that leads outside it: such a
  file is named in the job's last words. Each file copied back is a new one put in place,
  never written into (a hard link in the site leads outside it too), and the walk for the
  route files reads only plain files of at most a megabyte, no link and no pipe. Any job that throws, a check included, ends as failed and lets the
  next one start. A check that gets no answer from the registry in a minute gives up, so it
  never holds up an Update or a Roll back for longer; one that failed claims no version is
  the latest, and one whose result couldn't be saved is shown and says so. A release killed
  while it starts is given up on at once.
- **"An address of the internet" is one answer everywhere**: the one the CMS's guarded
  fetch already gives for where a server may connect. IPv4 outside IANA's special-purpose
  ranges, and IPv6 inside global unicast (`2000::/3`) outside them. Everything else is not
  the internet's: private ranges, this machine, link-local, `198.18.0.0/15`, `192.88.99.0/24`,
  the documentation ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`,
  `2001:db8::/32`), IPv6 benchmarking (`2001:2::/48`), `5f00::/16`, NAT64 and 6to4 whatever
  they carry, and every IPv6 outside `2000::/3`. A key's list takes only ranges wholly of the
  internet's, and `cms serve`'s rule for an older release goes by it. A range across
  several such blocks (`224.0.0.0/3`) is taken whole. A link-local caller is read without
  the interface it came by.
- A request log's address is read from the header whole (a visitor's own list of 512 characters
  used to push the proxy's entry out of what was read).

Not verified: Windows; Yarn 2 and later; a real Cloudflare tunnel.
