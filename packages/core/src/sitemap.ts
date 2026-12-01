import type { ContentType, Entry, SitemapEntry, SitemapPage, Taxonomy, Term } from '@otwdesign/sdk'
import { sql, type SQL } from 'drizzle-orm'
import type { DatabaseContext } from './database'

/*
 * The site's sitemap, as search engines read it: an index at /sitemap.xml that names files,
 * and files of addresses under /sitemaps/. Every published entry of a type with pages is in
 * one, with the type archives and the terms of taxonomies with pages.
 *
 * A file holds a slice of a type's entries by id: all of them while there are few, then those
 * whose id starts with one hex digit, two, and so on, so that a file stays near ten thousand
 * addresses however many entries the type has. Ids are random, so the slices are even, and a
 * slice is one range of the table's own key: a file costs what its own entries cost, whether
 * the site has a thousand entries or a million.
 */

/** About how many addresses a file is cut to. */
const PER_FILE = 10_000
/** The most one file may hold, by the sitemap protocol: a slice larger than this is cut off. */
const MAX_PER_FILE = 50_000
/** How long a count is believed: it only decides how finely a type's entries are sliced. */
const COUNT_MS = 10 * 60 * 1000
const HEX = '0123456789abcdef'
/** The most hex digits a slice is named by: 4,096 files a type, under an index's 50,000. */
const MAX_DIGITS = 3
const BUCKET = /^(?:all|[0-9a-f]{1,3})$/

const rowsOf = <T>(result: unknown): T[] => (result as { rows?: T[] }).rows ?? []

/** The ids a slice holds, as a condition: `all`, or those that start with its hex digits. */
function slice(column: SQL, bucket: string): SQL {
  if (bucket === 'all') return sql`true`
  const pad = (prefix: string, fill: string) => {
    const hex = prefix.padEnd(32, fill)
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  return sql`${column} BETWEEN ${pad(bucket, '0')}::uuid AND ${pad(bucket, 'f')}::uuid`
}

/** The slices a count is cut into: `all`, or every run of hex digits of one length. */
export function bucketsFor(count: number): string[] {
  let digits = 0
  while (digits < MAX_DIGITS && count / 16 ** digits > PER_FILE) digits++
  if (digits === 0) return ['all']
  let buckets = ['']
  for (let n = 0; n < digits; n++) {
    buckets = buckets.flatMap((prefix) => [...HEX].map((digit) => prefix + digit))
  }
  return buckets
}

/** A path as a sitemap may carry it: on this site, and nothing a browser reads as elsewhere. */
const sitePath = (path: unknown): path is string =>
  typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && !/[\s\\]/.test(path)

/** What plugins' filters gave back, as a file may carry it: paths on the site, real dates. */
function checked(list: unknown): SitemapPage[] {
  return (Array.isArray(list) ? list : [])
    .filter((each: SitemapPage | null) => each && sitePath(each.path))
    .slice(0, MAX_PER_FILE)
    .map((each: SitemapPage) => ({
      path: each.path,
      lastModified:
        each.lastModified instanceof Date && !Number.isNaN(each.lastModified.getTime())
          ? each.lastModified
          : null,
    }))
}

export interface SitemapDeps {
  db: DatabaseContext
  types(): ContentType[]
  taxonomies(): Taxonomy[]
  permalinks(entries: readonly Entry[]): Promise<Map<string, string | null>>
  archiveUrl(type: ContentType['name']): string | null
  termUrl(term: Term): string | null
  /** Plugins' pages beside the home page and the archives: the `sitemap.pages` filter. */
  pages(pages: SitemapPage[]): Promise<SitemapPage[]>
  /** Plugins' say over which of a type's entries are listed: the `sitemap.entries` filter. */
  filter(entries: SitemapEntry[], context: { type: string }): Promise<SitemapEntry[]>
  now?: () => number
}

export function createSitemap(deps: SitemapDeps) {
  const now = deps.now ?? Date.now
  const counts = new Map<string, { count: number; at: number }>()
  const counted = async (key: string, query: SQL): Promise<number> => {
    const kept = counts.get(key)
    if (kept && now() - kept.at < COUNT_MS) return kept.count
    const [row] = rowsOf<{ n: number }>(await deps.db.current.execute(query))
    const count = Number(row?.n ?? 0)
    counts.set(key, { count, at: now() })
    return count
  }
  /** The types whose published entries have pages. */
  const listed = () => deps.types().filter((type) => type.public)
  const withPages = () => deps.taxonomies().filter((taxonomy) => taxonomy.public)

  return {
    /** The files the index names, as paths under `/sitemaps/`. */
    async files(): Promise<string[]> {
      const files = ['pages.xml']
      for (const type of listed()) {
        const count = await counted(
          `content:${type.name}`,
          sql`SELECT count(*)::int AS n FROM cms_entries
               WHERE type = ${type.name} AND status = 'published'`,
        )
        if (count === 0) continue
        for (const bucket of bucketsFor(count)) files.push(`content/${type.name}/${bucket}.xml`)
      }
      for (const taxonomy of withPages()) {
        const count = await counted(
          `terms:${taxonomy.name}`,
          sql`SELECT count(*)::int AS n FROM cms_terms WHERE taxonomy = ${taxonomy.name}`,
        )
        if (count === 0) continue
        for (const bucket of bucketsFor(count)) files.push(`terms/${taxonomy.name}/${bucket}.xml`)
      }
      return files
    },

    /** The addresses in one file, by its path's parts; `null` for a file there isn't. */
    async file(parts: readonly string[]): Promise<SitemapPage[] | null> {
      if (parts.length === 1 && parts[0] === 'pages.xml') {
        const archives = deps
          .types()
          .filter((type) => type.public && type.hasArchive)
          .flatMap((type) => deps.archiveUrl(type.name) ?? [])
        const pages = [...new Set(['/', ...archives])].map((path) => ({ path, lastModified: null }))
        return checked(await deps.pages(pages))
      }
      if (parts.length !== 3 || !parts[2]!.endsWith('.xml')) return null
      const [kind, name] = parts as [string, string, string]
      const bucket = parts[2]!.slice(0, -'.xml'.length)
      if (!BUCKET.test(bucket)) return null

      if (kind === 'content') {
        const type = listed().find((each) => each.name === name)
        if (!type) return null
        const found = rowsOf<{
          id: string
          slug: string
          parent_id: string | null
          updated_at: Date | string
        }>(
          await deps.db.current.execute(sql`
            SELECT id, slug, parent_id, updated_at FROM cms_entries
             WHERE type = ${type.name} AND status = 'published' AND ${slice(sql`id`, bucket)}
             ORDER BY id LIMIT ${MAX_PER_FILE}
          `),
        )
        // What an entry's address is made from, and no more.
        const entries = found.map(
          (row) =>
            ({
              id: row.id,
              type: type.name,
              status: 'published',
              slug: row.slug,
              parentId: row.parent_id,
            }) as Entry,
        )
        const paths = await deps.permalinks(entries)
        const candidates = found.flatMap((row): SitemapEntry[] => {
          const path = paths.get(row.id)
          // The static homepage is in the pages' file already.
          return path && path !== '/'
            ? [{ id: row.id, path, lastModified: new Date(row.updated_at) }]
            : []
        })
        return checked(await deps.filter(candidates, { type: type.name }))
      }

      if (kind === 'terms') {
        const taxonomy = withPages().find((each) => each.name === name)
        if (!taxonomy) return null
        const terms = rowsOf<{ id: string; slug: string; updated_at: Date | string }>(
          await deps.db.current.execute(sql`
            SELECT t.id, t.slug, t.updated_at FROM cms_terms t
             WHERE t.taxonomy = ${taxonomy.name} AND ${slice(sql`t.id`, bucket)}
               -- A term nothing published is filed under has a page with nothing on it.
               AND EXISTS (
                 SELECT 1 FROM cms_entry_terms et JOIN cms_entries e ON e.id = et.entry_id
                  WHERE et.term_id = t.id AND e.status = 'published'
               )
             ORDER BY t.id LIMIT ${MAX_PER_FILE}
          `),
        )
        return terms.flatMap((row) => {
          const path = deps.termUrl({ taxonomy: taxonomy.name, slug: row.slug } as Term)
          return path ? [{ path, lastModified: new Date(row.updated_at) }] : []
        })
      }
      return null
    },
  }
}

export type Sitemap = ReturnType<typeof createSitemap>

const xml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]!,
  )

const HEADERS = {
  'content-type': 'application/xml; charset=utf-8',
  // Read by crawlers a few times a day; never worth holding the database for.
  'cache-control': 'public, max-age=600',
  // The sitemap itself isn't a page to list.
  'x-robots-tag': 'noindex, follow',
}

/** `/sitemap.xml`: the index, naming each file by its address on `origin`. */
export async function sitemapIndex(sitemap: Sitemap, origin: string): Promise<Response> {
  const files = await sitemap.files()
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...files.map((file) => `<sitemap><loc>${xml(`${origin}/sitemaps/${file}`)}</loc></sitemap>`),
    '</sitemapindex>',
  ].join('\n')
  return new Response(body, { headers: HEADERS })
}

/** `/sitemaps/...`: one file's addresses, or a 404 for a file there isn't. */
export async function sitemapFile(
  sitemap: Sitemap,
  origin: string,
  parts: readonly string[],
): Promise<Response> {
  const urls = parts.every((part) => typeof part === 'string') ? await sitemap.file(parts) : null
  if (urls === null) return new Response('Not found', { status: 404 })
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls.map(
      (url) =>
        `<url><loc>${xml(`${origin}${url.path}`)}</loc>${
          url.lastModified ? `<lastmod>${url.lastModified.toISOString()}</lastmod>` : ''
        }</url>`,
    ),
    '</urlset>',
  ].join('\n')
  return new Response(body, { headers: HEADERS })
}

/** `/robots.txt`: where crawlers may not go (the admin, the API), and where the sitemap is. */
export function robots(origin: string): Response {
  const body = [
    'User-agent: *',
    'Disallow: /admin',
    'Disallow: /api/',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ]
  return new Response(body.join('\n'), {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=600',
    },
  })
}
