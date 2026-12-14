---
'@otwdesign/core': patch
'@otwdesign/next': patch
'@otwdesign/cli': patch
'create-otw-cms': patch
---

Security, from the review of 1.25.0: the first four fixes. Three of them mend what 1.25.0's own
fixes broke.

**Run the `cms` command as the site's own.** `npx cms` downloads the package named `cms` from
npm when the site's command isn't installed, and that package is someone else's: it then runs
with the site's database address and secret. That happened wherever a site was installed
without its development dependencies (`NODE_ENV=production`, `npm ci --omit=dev`), which is
where `@otwdesign/cli` was listed.

- New sites list `@otwdesign/cli` among their dependencies, and `cms update` moves it there in
  a site that has it under `devDependencies`.
- The template's README, Dockerfile and update workflow, and the handbook, now say
  `npx --no cms …` and `bunx --no-install cms …`: the command runs if the site has it and
  stops if it doesn't. `pnpm cms …` and `yarn cms …` always did.
- **If a unit file, a script or a deploy step of yours says `npx cms`, change it to
  `npx --no cms`.** A site whose server installs every dependency was not exposed.

**A page's own policy is no longer replaced** (broken in 1.25.0). The rule that keeps other
sites from framing a page set `Content-Security-Policy` for every address, and a rule in
Next.js's configuration replaces a header of the same name set anywhere else. So the sandbox
uploads and plugins' images are served with was gone, and so was any policy a site or a
plugin's route set for itself. Every page now gets `X-Frame-Options: SAMEORIGIN` and nothing
else; the API and the uploads, which answer with headers of their own, get nothing laid over
them. The rule for every page comes before a site's own headers, so a site's win for its
pages; the account's and the admin's come last, so nothing loosens them.

**The account's pages are framed by nobody under any spelling.** `/%61ccount` is the account's
page, and missed the account's rule: in a site built with `CMS_FRAMES=any` it was sent with no
frame rule at all. The rule now names every spelling the site reads as the account.

**`CMS_FRAMES` is read when the site is built**, as Next.js reads all of its header rules. A
site now says so at start when the variable has changed since: built with `any` and started
without it, other sites can still frame its pages until it is built again.

**Behind a proxy that writes only `X-Real-IP`, visitors are counted apart again** (broken in
1.25.0, where a site named no `CMS_ADDRESS_HEADER`). Next.js fills in `X-Forwarded-For` itself,
with the proxy's address, on a request that has none. 1.25.0 read that as a second visitor, the
two headers never agreed, and every visitor was counted as one: the first to use up a limit
used it up for all. An `X-Forwarded-For` that only repeats the connection now counts as not
sent. Naming the header (`CMS_ADDRESS_HEADER=x-real-ip`) remains the setting that leaves
nothing to guess.

The address a request log is given is read from the end of `X-Forwarded-For` whatever its
length: a visitor's own list of 512 characters used to push the proxy's entry out of what was
read.
