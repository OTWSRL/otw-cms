---
'@otwdesign/core': minor
'@otwdesign/next': minor
'@otwdesign/cli': minor
'create-otw-cms': minor
---

Security, from the review of 1.25.0: the first fixes. Each asks something of a site that
exists, so read the three headings.

**Start the `cms` command by its file.** `npx cms` and `bunx cms` look the command up by its
name, and the package named `cms` on npm is someone else's. Where the site's own command isn't
installed they download that package and run it, or run it from their cache, with the site's
database address and secret in its environment. That was any server installed without
development dependencies (`NODE_ENV=production`, `npm ci --omit=dev`), because that is where
sites listed `@otwdesign/cli`; and any folder that isn't an installed site.

- The command is now written as `node node_modules/@otwdesign/cli/bin/cms.js …`, from the
  site's folder: in the handbook, in a new site's README, scripts, Dockerfile and update
  workflow. A path means this site's command or "no such file", never another package.
- New sites list `@otwdesign/cli` under `dependencies`.
- **In a site you have:**
  1. Move the package: `npm install --save-prod @otwdesign/cli`, `pnpm add --save-prod
@otwdesign/cli`, `yarn add @otwdesign/cli` or `bun add @otwdesign/cli`. (`cms update` does
     it for you from the next update on, and says so; the update that brings this release is
     run by the `cms` you have, which doesn't.)
  2. Change every `npx cms` and `bunx cms` you wrote down to the path: a systemd unit's
     `ExecStart`, a deploy script, the site's `Dockerfile` (`ENTRYPOINT`), its
     `.github/workflows/cms-update.yml` (three lines) and its README.
  3. If a bare `npx cms` or `bunx cms` ever ran where the site's command wasn't installed, the
     other package ran. Remove it from npx's cache (`rm -rf ~/.npm/_npx`; `npm cache clean`
     leaves it), and if that was a server, change the database password and `CMS_SECRET`.

**Who may show the site in a frame.** 1.25.0 set `Content-Security-Policy: frame-ancestors` for
every address. A rule in Next.js's configuration replaces a header of the same name set
anywhere else, so the sandbox that uploads and plugins' images are served with was gone, and
any policy a site or a plugin's route set for itself.

- Every answer now carries `X-Frame-Options: SAMEORIGIN` and no policy of the CMS's: yours, an
  upload's and a route's own stay as they are. It comes after your own headers, so
  `X-Frame-Options` is always the CMS's; header names are lower-cased so that holds whatever
  letter case yours are in.
- **`CMS_FRAMES=any` is no longer read** (it was new in 1.25.0). With one page free to be
  framed, its links lead to every other page inside the same frame, the account's included, and
  no list of addresses holds that back. A site says so when the variable is set. To let another
  site show some of your pages, give those pages
  `Content-Security-Policy: frame-ancestors https://that.site` in `next.config`'s `headers()`:
  browsers follow it in place of `X-Frame-Options`. Free only pages for a site you trust.
- The account's pages keep `frame-ancestors 'none'` under every spelling of their address
  (`/%61ccount` missed it), and the admin `'self'`.
- An upload can't be shown in another site's frame, as since 1.25.0; an `<img>` is not a frame.

**Behind a proxy, name the header it writes.** With `CMS_TRUST_PROXY` set and no
`CMS_ADDRESS_HEADER`, the site used to work out which of `X-Forwarded-For` and `X-Real-IP` its
proxy wrote. It can't: a proxy writes one and passes the other on as the visitor wrote it,
Next.js fills `X-Forwarded-For` in itself, a tunnel in front writes neither. Each rule that
tried (1.24.0, 1.24.1, 1.25.0) ended by believing a header a visitor wrote, or nobody: in 1.25.0
every visitor behind a proxy that writes only `X-Real-IP` shared one count.

- **No header is believed unless `CMS_ADDRESS_HEADER` names it.** Without it every visitor is
  counted as the proxy, and they share each limit (wrong API keys, connected sites, plugins'
  limits); the site says so at every start and at the first limit. **If you set
  `CMS_TRUST_PROXY`, set `CMS_ADDRESS_HEADER` too**: `x-real-ip`, `x-forwarded-for` (its last
  address is read) or your platform's own.
- The same for a proxy in front of `cms serve`, one on the same machine included: set
  `CMS_ADDRESS_HEADER` in the environment of `cms serve`. Its releases need nothing.
- On Vercel nothing needs setting.
- A request log's address is read from the header whole (a visitor's own list of 512 characters
  used to push the proxy's entry out of what was read), and nothing longer than an address is
  taken for one.
