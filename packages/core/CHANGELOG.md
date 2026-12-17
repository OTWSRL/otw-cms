# @otwdesign/core

## 1.26.0

### Minor Changes

- 41cac67: Security, from the review of 1.25.0: the first fixes. Each asks something of a site that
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

### Patch Changes

- Updated dependencies [41cac67]
  - @otwdesign/sdk@1.26.0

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
