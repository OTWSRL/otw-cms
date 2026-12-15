# otw-cms

The name of [OTW CMS](https://github.com/OTWSRL/otw-cms)'s command.

In an OTW CMS site the command is the site's own: `@otwdesign/cli`, in its dependencies, which
has `otw-cms` among its commands. Run it in the site's folder:

```sh
npx otw-cms update --check
```

`npx` and `bunx` look a command up by its name. In a folder where the site's own command isn't
installed they would fetch whatever package npm has under that name. This package is what they
find under `otw-cms`: it belongs to the project, depends on nothing and downloads nothing.

- In a site made before 1.26.0, whose own command is only called `cms`, it starts that site's
  command (`node_modules/@otwdesign/cli/bin/cms.js`) with what you typed, passes a stop signal
  on to it, and ends as it ended. It looks for that file in the folder itself, and in the
  first workspace root above it, where that root's own list (`workspaces` in its package.json,
  `packages` in pnpm-workspace.yaml) names the folder: there a package manager installs for
  its members. In no other folder above.
- Anywhere else it says that no site is installed in the folder, and stops.

The folder decides what is started, and so does a workspace that lists it: run it in a folder
you trust, under folders you trust, as you would any command.

Never start the command as `npx cms`: the package named `cms` on npm is someone else's.

To make a new site: `npm create otw-cms@latest my-site`.
