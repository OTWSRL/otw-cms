// Starts this site’s own command: `node cms.mjs <command>`. A person types that, and the
// site’s scripts, its Dockerfile and its update workflow say it, so that nothing looks the
// command up by a name: the name `cms` on npm is someone else’s package.
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Where the command is installed when this site has none of its own: `cms generate` writes
// this line, for a site whose workspace keeps its packages in its root (../../node_modules/…).
// The site’s own install comes first whenever it is there.
const COMMAND = 'node_modules/@otwdesign/cli/bin/cms.js'

const site = dirname(fileURLToPath(import.meta.url))
const own = join(site, 'node_modules', '@otwdesign', 'cli', 'bin', 'cms.js')
const command = existsSync(own) ? own : join(site, ...COMMAND.split('/'))
if (!existsSync(command)) {
  console.error(
    `cms: this site’s command is not installed: there is no ${command}. Run your package manager’s install first (npm install, pnpm install, yarn install or bun install; Yarn 2 and later need nodeLinker: node-modules). In a workspace that keeps its packages in its root, run the command once by its path from this folder: node ../../node_modules/@otwdesign/cli/bin/cms.js generate, with as many ../ as lead there.`,
  )
  process.exit(1)
}
// The site is this file’s folder, wherever the command was started from.
if (!process.argv.slice(2).some((word) => word === '--root' || word.startsWith('--root='))) {
  process.argv.splice(2, 0, '--root', site)
}
await import(pathToFileURL(command).href)
