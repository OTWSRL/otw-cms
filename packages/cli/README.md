# @otwdesign/cli

The command of an OTW CMS site:

- `generate` writes the site module and the CMS's route files from `cms.config.json`.
- `migrate` backs up the database, then runs pending migrations.
- `update` updates the CMS and its plugins to the newest compatible versions.
- `serve` runs the site from built releases, with updates from the admin.

A site made with `npm create otw-cms` has it among its dependencies, and starts it through a
file of its own that `cms generate` keeps in the site's root. In the site's folder, after
installing:

```sh
node cms.mjs --help
```

A person types that, and so does every file that runs the command by itself (a script in
`package.json`, a Dockerfile, a systemd unit). `cms.mjs` starts the command installed in the
site's own `node_modules` whenever it is there, and looks for it by no name. A workspace member
that has none (npm and Yarn 1 keep a workspace's packages in its root) runs the command once by
its path from the site's folder, `node ../../node_modules/@otwdesign/cli/bin/cms.js generate`:
it writes that path into `cms.mjs`, which starts that one while the member has none of its own.
Yarn 2 and later need `nodeLinker: node-modules`.

Never start it as `npx cms` or `bunx cms`: the package named `cms` on npm is someone else's, and
both run that one wherever the site's own command isn't installed.

Part of [OTW CMS](https://github.com/OTWSRL/otw-cms), a WordPress-style CMS for Next.js and
PostgreSQL. Licensed under the Apache License 2.0.
