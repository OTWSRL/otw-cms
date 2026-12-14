#!/usr/bin/env node
// What `npx otw-cms …` (or `bunx otw-cms …`) ends at in a folder whose own otw-cms isn't
// installed: this package, and nobody else's. An OTW CMS site has the command itself, as
// @otwdesign/cli in its node_modules, and a runner starts that one without ever coming here.
//
// It depends on nothing, downloads nothing and looks in one place: the folder it was run in.
// - A site made before 1.26.0 has the command under its other name only. Its file is there, so
//   this starts that file with what it was given, and the site's own command does the rest.
// - Anywhere else it says what the command is and where it runs, and stops.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const FILE = join('node_modules', '@otwdesign', 'cli', 'bin', 'cms.js')
const own = join(process.cwd(), FILE)

if (existsSync(own)) {
  // An array of arguments and no shell: nothing typed is read as anything but an argument.
  const ran = spawnSync(process.execPath, [own, ...process.argv.slice(2)], { stdio: 'inherit' })
  if (ran.error) {
    console.error(`otw-cms: could not start ${FILE}: ${ran.error.message}`)
    process.exit(1)
  }
  process.exit(ran.status ?? 1)
}

console.error(`otw-cms: no OTW CMS site is installed in this folder.

The otw-cms command belongs to a site: it is @otwdesign/cli, in the site's node_modules.
Run it in the site's folder, after installing the site's dependencies (npm install,
pnpm install, yarn install or bun install).

To make a new site: npm create otw-cms@latest my-site

Nothing was run and nothing was changed.`)
process.exit(1)
