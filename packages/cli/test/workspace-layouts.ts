/*
 * Folders above a site, and whether the command installed in the top one is the site's.
 *
 * The same table is asked of the three places that look for a site's install: the launcher a
 * site starts its command through (`launcher/cms.mjs`), the `otw-cms` package that a typed
 * `npx otw-cms` ends at, and `installFolder()`, which the notices go by. They must agree, and
 * a folder above that merely carries a workspace's mark must never be taken.
 */

export interface Layout {
  name: string
  /** Files by their path from the top folder. The command is installed in the top folder. */
  files: Record<string, string>
  /** The site's folder, from the top. */
  site: string
  /** Whether the top folder's command is the site's. */
  found: boolean
}

const npm = (workspaces: unknown) => ({ 'package.json': JSON.stringify({ workspaces }) })
const pnpm = (text: string) => ({ 'pnpm-workspace.yaml': text })
const SITE = 'apps/site'

export const LAYOUTS: readonly Layout[] = [
  // A workspace whose own list names the site: its package manager installs for it there.
  {
    name: 'npm, Yarn and Bun list it by a pattern',
    files: npm(['apps/*']),
    site: SITE,
    found: true,
  },
  {
    name: 'the other way npm writes its list',
    files: npm({ packages: ['apps/*'] }),
    site: SITE,
    found: true,
  },
  {
    name: 'it is listed by its own folder',
    files: npm(['packages/*', './apps/site/']),
    site: SITE,
    found: true,
  },
  { name: 'it is listed at any depth', files: npm(['**']), site: SITE, found: true },
  {
    name: 'it is listed by a choice in braces',
    files: npm(['{apps,sites}/*']),
    site: SITE,
    found: true,
  },
  {
    name: 'it is listed two folders down',
    files: npm(['apps/*/*']),
    site: 'apps/group/site',
    found: true,
  },
  { name: 'pnpm lists it', files: pnpm('packages:\n  - apps/*\n'), site: SITE, found: true },
  {
    name: 'pnpm lists it, quoted, with comments and other settings',
    files: pnpm(
      '# ours\npackages:\n  - \'tools/**\' # scripts\n  - "apps/*"\ncatalog:\n  next: 16\n',
    ),
    site: SITE,
    found: true,
  },
  {
    name: 'pnpm lists it on one line',
    files: pnpm('packages: ["tools", "apps/*"]\n'),
    site: SITE,
    found: true,
  },
  // Anything else above is someone else's, or nobody's.
  { name: 'a folder above carries no mark', files: {}, site: SITE, found: false },
  {
    name: 'a folder above is a package and no workspace',
    files: { 'package.json': '{"name":"above"}' },
    site: SITE,
    found: false,
  },
  { name: 'the mark is there and the list is empty', files: npm([]), site: SITE, found: false },
  { name: 'the list names other folders', files: npm(['packages/*']), site: SITE, found: false },
  { name: 'the list stops one folder short', files: npm(['apps']), site: SITE, found: false },
  { name: 'the list goes one folder too deep', files: npm(['apps/*/*']), site: SITE, found: false },
  {
    name: 'the list names a folder that only begins alike',
    files: npm(['apps/sit', 'apps/site2', 'app/site']),
    site: SITE,
    found: false,
  },
  {
    name: 'the site is listed and then taken out',
    files: npm(['apps/*', '!apps/site']),
    site: SITE,
    found: false,
  },
  { name: 'the list is one word and no list', files: npm('apps/*'), site: SITE, found: false },
  {
    name: 'the list holds what is no folder',
    files: npm([true, 7, null, { 'apps/*': 1 }]),
    site: SITE,
    found: false,
  },
  {
    name: 'the package.json above can’t be read',
    files: { 'package.json': '{ "workspaces": ["apps/*"]' },
    site: SITE,
    found: false,
  },
  {
    name: 'pnpm’s file lists other folders',
    files: pnpm('packages:\n  - packages/*\n'),
    site: SITE,
    found: false,
  },
  {
    name: 'pnpm’s file holds settings and no list',
    files: pnpm('onlyBuiltDependencies:\n  - apps/*\n'),
    site: SITE,
    found: false,
  },
  {
    name: 'pnpm’s file takes the site out',
    files: pnpm('packages:\n  - apps/*\n  - "!apps/site"\n'),
    site: SITE,
    found: false,
  },
  {
    // The first workspace above decides: one further up that lists everything is not asked.
    name: 'a nearer workspace does not list it, and one above that lists everything',
    files: { ...npm(['**']), 'apps/package.json': JSON.stringify({ workspaces: ['packages/*'] }) },
    site: SITE,
    found: false,
  },
]
