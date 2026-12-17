import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { generate, MARKER, managedFiles, parseConfig } from '../src/generate.ts'

describe('parseConfig', () => {
  it('accepts scoped and unscoped package names', () => {
    expect(parseConfig({ plugins: ['@otwdesign/plugin-commerce', 'cms-plugin-lms'] })).toEqual({
      plugins: ['@otwdesign/plugin-commerce', 'cms-plugin-lms'],
    })
  })

  it.each([
    [{}, 'must contain a "plugins" array'],
    [null, 'must contain a "plugins" array'],
    [{ plugins: 'commerce' }, 'must contain a "plugins" array'],
    [{ plugins: [42] }, 'Invalid plugin package name: 42'],
    [{ plugins: ['Upper'] }, 'Invalid plugin package name'],
    [{ plugins: ["x'; process.exit(1); '"] }, 'Invalid plugin package name'],
    [{ plugins: ['../../etc'] }, 'Invalid plugin package name'],
    [{ plugins: ['a', 'a'] }, 'listed twice'],
  ])('rejects %j', (raw, message) => {
    expect(() => parseConfig(raw)).toThrow(message)
  })

  it('takes a brand, for selling the CMS under another name', () => {
    const brand = { name: 'Acme Sites', url: 'https://acme.example', logo: '/brand/logo.svg' }
    expect(parseConfig({ plugins: [], brand: { ...brand, name: '  Acme Sites ' } })).toEqual({
      plugins: [],
      brand,
    })
    const hosted = { name: 'Acme', logo: 'https://cdn.acme.example/logo.png' }
    expect(parseConfig({ plugins: [], brand: hosted }).brand).toEqual(hosted)
  })

  it.each([
    ['Acme', '"brand" must be an object'],
    [null, '"brand" must be an object'],
    [['Acme'], '"brand" must be an object'],
    [{}, '"brand.name" must be text of 1 to 60 characters'],
    [{ name: '   ' }, '"brand.name"'],
    [{ name: 'x'.repeat(61) }, '"brand.name"'],
    [{ name: 'Acme\nSites' }, '"brand.name"'],
    [{ name: 'Acme', link: 'https://acme.example' }, '"brand" has no field "link"'],
    [{ name: 'Acme', url: 'javascript:alert(1)' }, '"brand.url" must be an http or https URL'],
    [{ name: 'Acme', url: 'acme.example' }, '"brand.url"'],
    [{ name: 'Acme', logo: 'http://acme.example/logo.png' }, '"brand.logo" must be a path'],
    [{ name: 'Acme', logo: '//elsewhere.example/logo.png' }, '"brand.logo"'],
    [{ name: 'Acme', logo: '/\\elsewhere.example/logo.png' }, '"brand.logo"'],
    [{ name: 'Acme', logo: 'data:image/svg+xml,<svg onload=alert(1)>' }, '"brand.logo"'],
    [{ name: 'Acme', logo: 'logo.svg' }, '"brand.logo"'],
  ])('rejects the brand %j', (brand, message) => {
    expect(() => parseConfig({ plugins: [], brand })).toThrow(message)
  })
})

describe('parseConfig routes', () => {
  it('takes new paths for plugin pages, by qualified name', () => {
    const routes = { 'commerce.product': '/p/:slug', 'lms.course': '/learn/:slug' }
    expect(parseConfig({ plugins: [], routes })).toEqual({ plugins: [], routes })
  })

  it.each([
    ['/p/:slug', '"routes" must be an object'],
    [null, '"routes" must be an object'],
    [{ product: '/p/:slug' }, 'routes: "product" must name a plugin\'s page'],
    [{ 'Commerce.product': '/p' }, "must name a plugin's page"],
    [{ 'commerce.product': 'p/:slug' }, '"commerce.product" must be a path such as /shop/:slug'],
    [{ 'commerce.product': 42 }, 'must be a path'],
    [{ 'commerce.product': '/p/<script>' }, 'must be a path'],
    [{ 'commerce.product': `/${'a'.repeat(200)}` }, 'must be a path'],
  ])('rejects the routes %j', (routes, message) => {
    expect(() => parseConfig({ plugins: [], routes })).toThrow(message)
  })
})

describe('managedFiles', () => {
  const config = { plugins: ['@otwdesign/plugin-commerce', '@otwdesign/plugin-commerce-stripe'] }

  it('registers the installed plugins in config order', () => {
    const [site] = managedFiles(config, { srcDir: 'src' })
    expect(site).toEqual({
      path: 'src/cms/site.generated.ts',
      content: `${MARKER}
import { defineSite } from '@otwdesign/next'
import plugin0 from "@otwdesign/plugin-commerce"
import plugin1 from "@otwdesign/plugin-commerce-stripe"

export const site = defineSite({
  plugins: [plugin0, plugin1],
  packages: ["@otwdesign/plugin-commerce", "@otwdesign/plugin-commerce-stripe"],
})
`,
    })
    expect(managedFiles({ plugins: [] }, { srcDir: 'src' })[0]!.content).toContain(
      '  plugins: [],\n  packages: [],',
    )
  })

  it('gives the site its route overrides, when it has any', () => {
    const [site] = managedFiles(
      { plugins: [], routes: { 'commerce.product': '/p/:slug' } },
      { srcDir: 'src' },
    )
    expect(site!.content).toContain(
      '  packages: [],\n  routes: {"commerce.product":"/p/:slug"},\n})',
    )
  })

  it('gives the site its brand, when it has one', () => {
    const brand = { name: 'Acme "Sites"', url: 'https://acme.example' }
    const [site] = managedFiles({ plugins: [], brand }, { srcDir: 'src' })
    expect(site!.content).toContain(
      '  packages: [],\n  brand: {"name":"Acme \\"Sites\\"","url":"https://acme.example"},\n})',
    )
  })

  it("loads the site's own templates from the site's module when a page needs them", () => {
    const [site, admin] = managedFiles({ plugins: [] }, { srcDir: 'src' }, [], true)
    // Not imported at the top: they render with the kernel, which scripts and tests outside
    // Next.js can't load, and they import the site module to boot it.
    expect(site!.content).not.toContain('import templates')
    expect(site!.content).toContain(
      "  packages: [],\n  templates: () => import('./templates'),\n})",
    )
    expect(admin!.content).not.toContain('templates')
  })

  it("gives the admin the plugins' admin entries, in a site module of its own", () => {
    const [, admin] = managedFiles(config, { srcDir: 'src' }, ['@otwdesign/plugin-commerce-stripe'])
    expect(admin).toEqual({
      path: 'src/cms/admin.generated.ts',
      content: `${MARKER}
// The admin's site module: the plugins and their admin entries. Only the admin and the API import it.
import { defineSite } from '@otwdesign/next'
import plugin0 from "@otwdesign/plugin-commerce"
import plugin1 from "@otwdesign/plugin-commerce-stripe"
import admin1 from "@otwdesign/plugin-commerce-stripe/admin"

export const site = defineSite({
  plugins: [plugin0, plugin1],
  admin: [admin1],
  packages: ["@otwdesign/plugin-commerce", "@otwdesign/plugin-commerce-stripe"],
})
`,
    })
    expect(managedFiles(config, { srcDir: 'src' })[1]!.content).toContain('  admin: [],')
  })

  it("mounts the admin and the API on the admin's site module, the storefront on the site's", () => {
    const files = managedFiles(config, { srcDir: 'src' })
    expect(files.map((managed) => managed.path)).toEqual([
      'src/cms/site.generated.ts',
      'src/cms/admin.generated.ts',
      'src/app/(cms)/layout.tsx',
      'src/app/(cms)/admin/layout.tsx',
      'src/app/(cms)/admin/[[...segments]]/page.tsx',
      'src/app/(cms)/admin/forbidden.tsx',
      'src/app/(cms)/admin/not-found.tsx',
      'src/app/(cms)/api/p/[...path]/route.ts',
      'src/app/(cms)/uploads/[...path]/route.ts',
      'src/app/(cms)/sitemap.xml/route.ts',
      'src/app/(cms)/sitemaps/[...path]/route.ts',
      'src/app/(cms)/robots.txt/route.ts',
      'src/instrumentation.ts',
      'src/app/(site)/page.tsx',
      'src/app/(site)/[...slug]/page.tsx',
      // What the site's scripts start the command through: in its root, whatever its layout.
      'cms.mjs',
    ])
    const admin = files.find((managed) => managed.path.endsWith('[[...segments]]/page.tsx'))!
    expect(admin.content).toBe(`${MARKER}
import '../../../../cms/admin.generated'
export {
  AdminPage as default,
  generateAdminMetadata as generateMetadata,
} from '@otwdesign/next/admin'
export const dynamic = 'force-dynamic'
`)
    const imports = (path: string) => files.find((managed) => managed.path === path)!.content
    expect(imports('src/app/(cms)/layout.tsx')).toContain("import '../../cms/admin.generated'")
    // The admin's frame, kept as a click changes the screen under it.
    expect(imports('src/app/(cms)/admin/layout.tsx')).toBe(`${MARKER}
import '../../../cms/admin.generated'
export { AdminLayout as default } from '@otwdesign/next/admin'
export const dynamic = 'force-dynamic'
`)
    expect(imports('src/app/(cms)/api/p/[...path]/route.ts')).toContain(
      "import '../../../../../cms/admin.generated'",
    )
    // Uploads come from the storage plugins set up in the site's module; no admin code.
    expect(imports('src/app/(cms)/uploads/[...path]/route.ts')).toBe(`${MARKER}
import '../../../../cms/site.generated'
export { GET, HEAD } from '@otwdesign/next/uploads'
export const dynamic = 'force-dynamic'
`)
    expect(imports('src/app/(site)/page.tsx')).toContain("import '../../cms/site.generated'")
    expect(imports('src/app/(site)/[...slug]/page.tsx')).toContain(
      "import '../../../cms/site.generated'",
    )
    for (const managed of files) expect(managed.content.startsWith(`${MARKER}\n`)).toBe(true)
  })

  it('works without a src directory', () => {
    const files = managedFiles(config, { srcDir: '' })
    expect(files[0]!.path).toBe('cms/site.generated.ts')
    expect(files[1]!.path).toBe('cms/admin.generated.ts')
    expect(files[2]).toMatchObject({ path: 'app/(cms)/layout.tsx' })
    expect(files[2]!.content).toContain("import '../../cms/admin.generated'")
  })
})

describe('generate', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'cms-cli-'))
    await mkdir(join(root, 'src', 'app'), { recursive: true })
    await writeFile(join(root, 'cms.config.json'), JSON.stringify({ plugins: ['@acme/lms'] }))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const statuses = async () =>
    Object.fromEntries((await generate({ root })).files.map((f) => [f.path, f.status]))

  it('writes every file, then leaves them alone until something changes', async () => {
    expect(Object.values(await statuses())).toEqual(Array(16).fill('written'))
    const site = join(root, 'src/cms/site.generated.ts')
    expect(await readFile(site, 'utf8')).toContain('import plugin0 from "@acme/lms"')
    const written = (await stat(site)).mtimeMs

    expect(Object.values(await statuses())).toEqual(Array(16).fill('unchanged'))
    expect((await stat(site)).mtimeMs).toBe(written)

    await writeFile(join(root, 'cms.config.json'), JSON.stringify({ plugins: [] }))
    expect((await statuses())['src/cms/site.generated.ts']).toBe('written')
  })

  it('mounts the sitemap and robots.txt on the site’s module, with no admin code', async () => {
    const files = managedFiles({ plugins: [] }, { srcDir: 'src' })
    const content = (path: string) => files.find((managed) => managed.path === path)!.content
    expect(content('src/app/(cms)/sitemap.xml/route.ts')).toBe(`${MARKER}
import '../../../cms/site.generated'
export { sitemapIndex as GET } from '@otwdesign/next/sitemap'
export const dynamic = 'force-dynamic'
`)
    expect(content('src/app/(cms)/sitemaps/[...path]/route.ts')).toBe(`${MARKER}
import '../../../../cms/site.generated'
export { sitemapFile as GET } from '@otwdesign/next/sitemap'
export const dynamic = 'force-dynamic'
`)
    expect(content('src/app/(cms)/robots.txt/route.ts')).toBe(`${MARKER}
import '../../../cms/site.generated'
export { robots as GET } from '@otwdesign/next/sitemap'
export const dynamic = 'force-dynamic'
`)
  })

  const SITEMAP = 'src/app/(cms)/sitemap.xml/route.ts'
  const SITEMAP_FILES = 'src/app/(cms)/sitemaps/[...path]/route.ts'
  const ROBOTS = 'src/app/(cms)/robots.txt/route.ts'

  it.each([
    ['src/app/sitemap.ts', [SITEMAP, SITEMAP_FILES], ROBOTS],
    ['src/app/sitemap.js', [SITEMAP, SITEMAP_FILES], ROBOTS],
    ['src/app/sitemap.xml', [SITEMAP, SITEMAP_FILES], ROBOTS],
    ['public/sitemap.xml', [SITEMAP, SITEMAP_FILES], ROBOTS],
    ['src/app/robots.ts', [ROBOTS], SITEMAP],
    ['src/app/robots.txt', [ROBOTS], SITEMAP],
    ['public/robots.txt', [ROBOTS], SITEMAP],
  ])('leaves %s to a site that has its own', async (own, left, other) => {
    await mkdir(join(root, dirname(own)), { recursive: true })
    await writeFile(join(root, own), '')
    const found = await statuses()
    for (const path of left) {
      expect(found[path]).toBe('own')
      await expect(stat(join(root, path))).rejects.toThrow()
    }
    expect(found[other]).toBe('written')
  })

  it('removes its sitemap once the site writes its own, and puts it back when that goes', async () => {
    await generate({ root })
    await writeFile(join(root, 'src/app/sitemap.ts'), 'export default () => []\n')
    const found = await statuses()
    expect([found[SITEMAP], found[SITEMAP_FILES], found[ROBOTS]]).toEqual([
      'removed',
      'removed',
      'unchanged',
    ])
    await expect(stat(join(root, SITEMAP))).rejects.toThrow()
    await expect(stat(join(root, SITEMAP_FILES))).rejects.toThrow()
    expect((await statuses())[SITEMAP]).toBe('own')
    await rm(join(root, 'src/app/sitemap.ts'))
    expect((await statuses())[SITEMAP]).toBe('written')
  })

  it('keeps a sitemap route the site made its own, in place', async () => {
    await generate({ root })
    await writeFile(join(root, SITEMAP), 'export const GET = () => new Response("mine")\n')
    expect((await statuses())[SITEMAP]).toBe('kept')
    expect(await readFile(join(root, SITEMAP), 'utf8')).toContain('mine')
  })

  it('finds the site’s own templates, beside the site module', async () => {
    await generate({ root })
    const site = join(root, 'src/cms/site.generated.ts')
    expect(await readFile(site, 'utf8')).not.toContain('templates')
    await writeFile(join(root, 'src/cms/templates.tsx'), 'export default {}\n')
    expect((await statuses())['src/cms/site.generated.ts']).toBe('written')
    expect(await readFile(site, 'utf8')).toContain("templates: () => import('./templates')")
  })

  /** Installs a package with these exports in `node_modules` under `dir`. */
  async function install(dir: string, name: string, exports: unknown) {
    const at = join(dir, 'node_modules', ...name.split('/'))
    await mkdir(at, { recursive: true })
    await writeFile(join(at, 'package.json'), JSON.stringify({ name, exports }))
  }

  it("finds each plugin's admin entry in its package's exports", async () => {
    const plugins = ['@acme/lms', '@acme/quiz', '@acme/not-installed']
    await writeFile(join(root, 'cms.config.json'), JSON.stringify({ plugins }))
    await install(root, '@acme/lms', { '.': './src/index.ts', './admin': './src/admin.tsx' })
    await install(root, '@acme/quiz', { '.': './src/index.ts' })
    await generate({ root })
    const admin = await readFile(join(root, 'src/cms/admin.generated.ts'), 'utf8')
    expect(admin).toContain('import admin0 from "@acme/lms/admin"')
    expect(admin).toContain('  admin: [admin0],')
    expect(admin).not.toContain('@acme/quiz/admin')
  })

  it('writes a proxy only for a site with a plugin that has one, and removes it with the plugin', async () => {
    const plugins = ['@acme/lms', '@acme/page-cache', '@acme/geo']
    await writeFile(join(root, 'cms.config.json'), JSON.stringify({ plugins }))
    await install(root, '@acme/lms', { '.': './src/index.ts', './admin': './src/admin.tsx' })
    // No plugin with a proxy: the site has none, so no request pays for one.
    expect(await statuses()).not.toHaveProperty('src/proxy.ts')
    await expect(stat(join(root, 'src/proxy.ts'))).rejects.toThrow('ENOENT')

    await install(root, '@acme/page-cache', { '.': './src/index.ts', './proxy': './src/proxy.ts' })
    await install(root, '@acme/geo', { '.': './src/index.ts', './proxy': './src/proxy.ts' })
    expect((await statuses())['src/proxy.ts']).toBe('written')
    expect(await readFile(join(root, 'src/proxy.ts'), 'utf8')).toBe(
      [
        MARKER,
        "import { createProxy } from '@otwdesign/next/proxy'",
        "import proxy0 from '@acme/page-cache/proxy'",
        "import proxy1 from '@acme/geo/proxy'",
        '',
        'export const proxy = createProxy([proxy0, proxy1])',
        '',
        "// Next.js's own files never reach a plugin's proxy.",
        "export const config = { matcher: ['/((?!_next/static|_next/image).*)'] }",
        '',
      ].join('\n'),
    )

    // The plugins go: so does the proxy written for them.
    await writeFile(join(root, 'cms.config.json'), JSON.stringify({ plugins: ['@acme/lms'] }))
    expect((await statuses())['src/proxy.ts']).toBe('removed')
    await expect(stat(join(root, 'src/proxy.ts'))).rejects.toThrow('ENOENT')
  })

  it('keeps a proxy the site wrote itself, with or without plugins that have one', async () => {
    const own = 'export function proxy() {}\n'
    await writeFile(join(root, 'src/proxy.ts'), own)
    expect(await statuses()).not.toHaveProperty('src/proxy.ts')
    await writeFile(
      join(root, 'cms.config.json'),
      JSON.stringify({ plugins: ['@acme/page-cache'] }),
    )
    await install(root, '@acme/page-cache', { '.': './src/index.ts', './proxy': './src/proxy.ts' })
    expect((await statuses())['src/proxy.ts']).toBe('own')
    expect(await readFile(join(root, 'src/proxy.ts'), 'utf8')).toBe(own)
  })

  it('finds packages a workspace installs in a parent folder', async () => {
    const site = join(root, 'apps', 'web')
    await mkdir(join(site, 'src', 'app'), { recursive: true })
    await writeFile(join(site, 'cms.config.json'), JSON.stringify({ plugins: ['@acme/lms'] }))
    await install(root, '@acme/lms', { '.': './src/index.ts', './admin': './src/admin.tsx' })
    await generate({ root: site })
    expect(await readFile(join(site, 'src/cms/admin.generated.ts'), 'utf8')).toContain(
      '  admin: [admin0],',
    )
  })

  it('reads a plugin’s package.json only as a file of at most a megabyte, here and above', async () => {
    // Read whole and through links in every folder above the site: a FIFO there held every dev
    // and build, a link to /dev/zero filled the memory (round ten's o4, finding 5). A file over
    // the bound stands for the device here, which is not read in a test.
    const site = join(root, 'apps', 'web')
    await mkdir(join(site, 'src', 'app'), { recursive: true })
    await writeFile(join(site, 'cms.config.json'), JSON.stringify({ plugins: ['@acme/lms'] }))
    const at = join(root, 'node_modules', '@acme', 'lms')
    await mkdir(at, { recursive: true })
    await writeFile(
      join(at, 'package.json'),
      `${JSON.stringify({ name: '@acme/lms', exports: { './admin': './a.tsx' } })}${' '.repeat(1024 * 1024)}`,
    )
    await expect(generate({ root: site })).rejects.toThrow(/more than the \d+ read here/)
    await rm(join(at, 'package.json'))
    execFileSync('mkfifo', [join(at, 'package.json')])
    await expect(generate({ root: site })).rejects.toThrow(/not a file/)
  })

  it('overwrites edits to a managed file, but keeps a file without the marker', async () => {
    await generate({ root })
    const layout = join(root, 'src/app/(cms)/layout.tsx')
    const page = join(root, 'src/app/(site)/[...slug]/page.tsx')
    await writeFile(layout, `${MARKER}\nexport default function Broken() {}\n`)
    await writeFile(page, 'export default function Home() { return "mine" }\n')

    const result = await statuses()
    expect(result['src/app/(cms)/layout.tsx']).toBe('written')
    expect(await readFile(layout, 'utf8')).toContain('AdminRootLayout as default')
    expect(result['src/app/(site)/[...slug]/page.tsx']).toBe('kept')
    expect(await readFile(page, 'utf8')).toContain('"mine"')
  })

  it('loads the CMS’s instrumentation, unless the site has its own', async () => {
    const [instrumentation] = managedFiles({ plugins: [] }, { srcDir: 'src' }).filter((managed) =>
      managed.path.endsWith('instrumentation.ts'),
    )
    expect(instrumentation).toEqual({
      path: 'src/instrumentation.ts',
      content: `${MARKER}\nexport { register } from '@otwdesign/next/instrumentation'\n`,
      replaceable: true,
    })
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src/instrumentation.ts'), 'export function register() {}\n')
    expect((await statuses())['src/instrumentation.ts']).toBe('own')
  })

  it('lets the site have its own home page, as it has its other pages', async () => {
    const home = join(root, 'src/app/(site)/page.tsx')
    await mkdir(join(root, 'src/app/(site)'), { recursive: true })
    await writeFile(home, 'export default function Home() { return "hello" }\n')

    const result = await statuses()
    // Not 'kept': that warns the site to compare its copy after updates.
    expect(result['src/app/(site)/page.tsx']).toBe('own')
    expect(result['src/app/(site)/[...slug]/page.tsx']).toBe('written')
    expect(await readFile(home, 'utf8')).toContain('"hello"')
  })

  it('removes the optional catch-all earlier versions wrote, which claimed the home page too', async () => {
    const old = join(root, 'src/app/(site)/[[...slug]]/page.tsx')
    await mkdir(join(old, '..'), { recursive: true })
    await writeFile(old, `${MARKER}\nexport { SitePage as default } from '@otwdesign/next/site'\n`)

    const result = await statuses()
    expect(result['src/app/(site)/[[...slug]]/page.tsx']).toBe('removed')
    await expect(stat(join(old, '..'))).rejects.toThrow('ENOENT')
    expect(result['src/app/(site)/page.tsx']).toBe('written')
    expect(result['src/app/(site)/[...slug]/page.tsx']).toBe('written')
  })

  it('keeps an old catch-all the site made its own, and doesn’t write routes that clash with it', async () => {
    const old = join(root, 'src/app/(site)/[[...slug]]/page.tsx')
    await mkdir(join(old, '..'), { recursive: true })
    await writeFile(old, 'export default function Mine() { return "mine" }\n')

    const result = await statuses()
    expect(result['src/app/(site)/[[...slug]]/page.tsx']).toBe('kept')
    expect(result).not.toHaveProperty(['src/app/(site)/page.tsx'])
    await expect(stat(join(root, 'src/app/(site)/page.tsx'))).rejects.toThrow('ENOENT')
    await expect(stat(join(root, 'src/app/(site)/[...slug]'))).rejects.toThrow('ENOENT')
    expect(await readFile(old, 'utf8')).toContain('"mine"')
  })

  it('writes and removes nothing through a folder that leads outside the site', async () => {
    // A repository's link in a route folder's place: generate wrote the managed files into
    // the folder it led to, while saying it writes through no link (round eight's m4,
    // finding 8).
    const outside = await mkdtemp(join(tmpdir(), 'cms-outside-'))
    try {
      await symlink(outside, join(root, 'src', 'app', '(cms)'))
      const site = join(outside, 'retired')
      await mkdir(join(site, '[[...slug]]'), { recursive: true })
      await writeFile(join(site, '[[...slug]]', 'page.tsx'), `${MARKER}\nold\n`)
      await symlink(site, join(root, 'src', 'app', '(site)'))
      const result = await statuses()
      expect(result['src/app/(cms)/layout.tsx']).toBe('outside')
      expect(result['src/app/(site)/[[...slug]]/page.tsx']).toBe('outside')
      expect(result['src/app/(site)/page.tsx']).toBe('outside')
      expect(result['src/cms/site.generated.ts']).toBe('written')
      expect((await readdir(outside)).sort()).toEqual(['retired'])
      expect(await readFile(join(site, '[[...slug]]', 'page.tsx'), 'utf8')).toBe(`${MARKER}\nold\n`)
      // A link inside the site that stays inside it is the site's own.
      await rm(join(root, 'src', 'app', '(cms)'))
      await mkdir(join(root, 'shared'))
      await symlink(join(root, 'shared'), join(root, 'src', 'app', '(cms)'))
      expect((await statuses())['src/app/(cms)/layout.tsx']).toBe('written')
      // So is one that leads nowhere: not written through.
      await rm(join(root, 'src', 'app', '(cms)'))
      await symlink(join(outside, 'nowhere'), join(root, 'src', 'app', '(cms)'))
      expect((await statuses())['src/app/(cms)/layout.tsx']).toBe('outside')
      expect((await readdir(outside)).sort()).toEqual(['retired'])
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('removes no proxy it wrote once through a folder that leads outside the site', async () => {
    // generate's twin guard for its proxy, which no test held (round nine's n4, finding 8: GO6).
    const outside = await mkdtemp(join(tmpdir(), 'cms-outside-'))
    try {
      await rm(join(root, 'src'), { recursive: true })
      await mkdir(join(outside, 'app'), { recursive: true })
      await writeFile(join(outside, 'proxy.ts'), `${MARKER}\nold proxy\n`)
      await symlink(outside, join(root, 'src'))
      const result = await statuses()
      expect(result['src/proxy.ts']).toBe('outside')
      expect(await readFile(join(outside, 'proxy.ts'), 'utf8')).toBe(`${MARKER}\nold proxy\n`)
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('leaves a pipe in a retired file’s place alone, unread', async () => {
    // Read, it would hold every dev and build until something wrote to it.
    const { execFileSync } = await import('node:child_process')
    const old = join(root, 'src/app/(site)/[[...slug]]/page.tsx')
    await mkdir(join(old, '..'), { recursive: true })
    execFileSync('mkfifo', [old])
    const result = await statuses()
    expect(result['src/app/(site)/[[...slug]]/page.tsx']).toBe('kept')
  })

  it('treats a managed file or the launcher over a megabyte as the site’s own, and never reads it', async () => {
    // Read whole at every dev and build, a 400 MB file there took as much memory (round
    // nine's n4, finding 7). The size is what the lstat already made says.
    const big = `${MARKER}\n${'x'.repeat(2 * 1024 * 1024)}\n`
    const layout = join(root, 'src/app/(cms)/layout.tsx')
    await mkdir(join(layout, '..'), { recursive: true })
    await writeFile(layout, big)
    await writeFile(join(root, 'cms.mjs'), big)
    const result = await statuses()
    expect(result['src/app/(cms)/layout.tsx']).toBe('kept')
    expect(result['cms.mjs']).toBe('kept')
    expect((await stat(layout)).size).toBe(Buffer.byteLength(big))
  })

  it('fails on invalid JSON without writing anything', async () => {
    await writeFile(join(root, 'cms.config.json'), '{ plugins: ')
    await expect(generate({ root })).rejects.toThrow(SyntaxError)
    await expect(stat(join(root, 'src/cms'))).rejects.toThrow('ENOENT')
  })
})
