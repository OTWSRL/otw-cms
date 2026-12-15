# @otwdesign/cli

The command of an OTW CMS site, `otw-cms` (also called `cms`):

- `generate` writes the site module and the CMS's route files from `cms.config.json`.
- `migrate` backs up the database, then runs pending migrations.
- `update` updates the CMS and its plugins to the newest compatible versions.
- `serve` runs the site from built releases, with updates from the admin.

A site made with `npm create otw-cms` has it among its dependencies. In the site's folder, after
installing:

```sh
npx otw-cms --help
```

A file that runs the command without anyone typing it (a script in `package.json`, a Dockerfile,
a systemd unit) starts it through the site's own launcher, a file `cms generate` keeps in the
site's root: `node cms.mjs …`. It finds the site's install (its own `node_modules`, or the
workspace's the site is in) and looks nothing up by a name.

Never start it as `npx cms` or `bunx cms`: the package named `cms` on npm is someone else's, and
both run that one wherever the site's own command isn't installed. `otw-cms` on npm is the
project's own, and outside a site it only says that nothing is installed there.

Part of [OTW CMS](https://github.com/OTWSRL/otw-cms), a WordPress-style CMS for Next.js and
PostgreSQL. Licensed under the Apache License 2.0.
