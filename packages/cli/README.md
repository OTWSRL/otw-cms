# @otwdesign/cli

The `cms` command for OTW CMS sites:

- `cms generate` writes the site module and the CMS's route files from `cms.config.json`.
- `cms migrate` backs up the database, then runs pending migrations.
- `cms update` updates the CMS and its plugins to the newest compatible versions.
- `cms serve` runs the site from built releases, with updates from the admin.

A site made with `npm create otw-cms` has it among its dependencies. Start it by its file, from
the site's folder: `node node_modules/@otwdesign/cli/bin/cms.js --help` lists the options. Don't
start it as `npx cms` or `bunx cms`: the package named `cms` on npm is someone else's, and both
run that one wherever the site's own isn't installed.

Part of [OTW CMS](https://github.com/OTWSRL/otw-cms), a WordPress-style CMS for Next.js and
PostgreSQL. Licensed under the Apache License 2.0.
