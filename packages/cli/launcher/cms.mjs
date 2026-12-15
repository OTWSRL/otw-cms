// Starts this site’s own command: `node cms.mjs <command>`. A person types that, and the
// site’s scripts, its Dockerfile and its update workflow say it, so that nothing looks the
// command up by a name: the name `cms` on npm is someone else’s package.
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Where the command is installed, from this file’s folder. It is looked for nowhere else.
// `cms generate` writes this line: for a site whose workspace keeps its packages in the
// root, it names the root’s (../../node_modules/…).
const COMMAND = 'node_modules/@otwdesign/cli/bin/cms.js'

const site = dirname(fileURLToPath(import.meta.url))
const command = join(site, ...COMMAND.split('/'))
if (!existsSync(command)) {
  console.error(
    `cms: this site’s command is not installed: there is no ${command}. Run your package manager’s install first (npm install, pnpm install, yarn install or bun install).`,
  )
  process.exit(1)
}
// The site is this file’s folder, wherever the command was started from.
if (!process.argv.slice(2).some((word) => word === '--root' || word.startsWith('--root='))) {
  process.argv.splice(2, 0, '--root', site)
}
await import(pathToFileURL(command).href)
