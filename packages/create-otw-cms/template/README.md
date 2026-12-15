# {{name}}

An OTW CMS site: Next.js with WordPress-style plugins, roles and admin.

```sh
{{run}} dev      # http://localhost:3000; the admin is at /admin
```

The first visit to `/admin` creates the administrator account. Without `DATABASE_URL` the site
uses an embedded database in `.data/`; see `.env.example` for the other settings.

## What's yours and what's the CMS's

- **Yours:** `cms.config.json` (installed plugins, `routes` to move plugin pages, and a `brand`
  to rename the CMS in the admin), `next.config.ts`, `src/app/(site)/layout.tsx` and `src/app/globals.css` (the
  storefront's look), `.env`, and any routes you add. For your own home page, write
  `src/app/(site)/page.tsx` without the `@generated` line.
- **The CMS's:** the files whose first line says `@generated`. `cms generate` writes them
  before every `dev` and `build`, so updates can change them. Delete that line to keep a file
  as your own; it is never overwritten again.

## Plugins

Install the package, add its name to `cms.config.json`, and restart. Switch plugins on and off
under Plugins in the admin.

## Hosting

- **Your own server:** `{{cms}} serve` (instead of `{{run}} build` and `{{run}} start`). It
  builds the site into a release, serves it on `PORT` (3000), and lets administrators update from
  Dashboard › Updates: it builds the update beside the running site, migrates the database (after
  a backup), switches over, and keeps the previous release for rollback. Keep it running with
  systemd or pm2. Database migrations run when a release starts.
- **Docker:** the Dockerfile builds an image; update by building a new one.
- **Several instances, or serverless (Vercel and similar):** set `DATABASE_URL` (Postgres) and
  `CMS_MIGRATIONS=deploy`, and build with `{{run}} build:deploy`, which migrates before building,
  so the database is ready before the new version takes traffic (on Vercel, set it as the build
  command). It skips the backup: use your database host's. **On Vercel, also set
  `CMS_TRUST_PROXY=1` and `CMS_ADDRESS_HEADER=x-real-ip`**: without them every visitor is
  counted as one for each rate limit, and every API key with an "Only from" list is refused.
- **Background jobs** (scheduled posts, emptying the Trash, what plugins queue) run by themselves
  on a server that keeps running. On Vercel nothing runs between requests, so `vercel.json` has
  its cron call `/api/p/core/cron`: set `CRON_SECRET` in the project's environment variables for
  it to work. It is scheduled once a day, the most a Hobby project may; on Pro, change the
  schedule to `* * * * *` so jobs run within a minute of their time. On another serverless
  host, have its scheduler request that address with `Authorization: Bearer <CRON_SECRET>`.

## Updating

The site's command is `@otwdesign/cli`, in its dependencies. Start it through the site's own
file, `cms.mjs`, in the site's folder, after installing:

```sh
{{cms}} plugin add @acme/forum   # add a plugin; `plugin remove` takes one off
{{cms}} update --check           # what's new, and which plugins support it
{{cms}} update                   # update core and plugins, install and regenerate
{{cms}} migrate                  # back up the database, then migrate (stop the site first)
{{run}} build                        # then restart
```

**Never start it as `npx cms` or `bunx cms`.** The package named `cms` on npm is someone
else's: where this site's own command isn't installed, both run that package, with the site's
database address and secret.

`cms.mjs` starts the command installed in this site's own `node_modules` whenever it is there,
and looks for it by no name. The scripts in `package.json`, the Dockerfile and the update
workflow start the command through it too. If the site becomes a member of a workspace that
keeps its packages in its root (npm, Yarn 1), run
`node ../../node_modules/@otwdesign/cli/bin/cms.js generate` once from the site's folder, with as
many `../` as lead to that root: it writes the path into `cms.mjs`, which starts that one while
the site has none of its own. Yarn 2 and later need `nodeLinker: node-modules`.

`{{cms}} update forum` updates one plugin (`core` for the CMS itself), and `--plugins-only`
leaves the CMS alone. Plugins from a private or paid registry update with the registry and token
in your `.npmrc`, as npm installs them.

Under `cms serve`, Dashboard › Updates does all of this from the admin, and can install patch
releases on its own.

On hosts that build from git, set `CMS_GITHUB_REPO` and `CMS_GITHUB_TOKEN` (see `.env.example`):
Dashboard › Updates then starts `.github/workflows/cms-update.yml`, which opens a pull request
with the update; it also runs weekly. Give it an `NPM_TOKEN` secret for private plugins. Or, by
hand, `{{cms}} update --commit` puts the update on a new branch: push
it and open a pull request. Migrations run in the deploy step as above, or from the admin's
"Database update required" notice.
