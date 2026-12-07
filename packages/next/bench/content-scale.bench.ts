// How core's content queries hold up as a site grows: the admin's list and edit screens, search,
// a public archive and a save, through the kernel's own code, against a PostgreSQL server.
//
//   docker run -d --name cms-bench -e POSTGRES_PASSWORD=bench -p 55432:5432 postgres:17
//   BENCH_DATABASE_URL=postgres://postgres:bench@127.0.0.1:55432/postgres \
//   BENCH_ENTRIES=1000000 pnpm bench:content
//
// For the embedded database, name a folder for it: BENCH_DATABASE_URL=pglite:/tmp/cms-bench-data
// (its memory use is printed at the end, as that is its ceiling).
//
// It fills the database up to BENCH_ENTRIES posts (in 2,000 categories, by 40 authors) the first
// time, which takes a few minutes for a million, then times each case: the median of five runs
// after one to warm up. BENCH_OUT names a JSON file for the numbers. Use a database made for it:
// the posts it adds have slugs that start with `bench-`.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKernel, createMemoryLogger, type Kernel } from '@otwdesign/core'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { drizzle as drizzleEmbedded } from 'drizzle-orm/pglite'
import pg from 'pg'
import { expect, it } from 'vitest'

const URL = process.env.BENCH_DATABASE_URL
const ENTRIES = Number(process.env.BENCH_ENTRIES ?? 1_000_000)
const TERMS = 2_000
const AUTHORS = 40
const BATCH = 50_000
const RUNS = 5
const PASSWORD = 'a strong bench password'

interface Result {
  case: string
  medianMs: number
  slowestMs: number
}

const round = (ms: number) => Math.round(ms * 10) / 10

async function timed(results: Result[], name: string, run: () => Promise<unknown>) {
  await run()
  const times: number[] = []
  for (let i = 0; i < RUNS; i++) {
    const started = performance.now()
    await run()
    times.push(performance.now() - started)
  }
  times.sort((a, b) => a - b)
  const result = {
    case: name,
    medianMs: round(times[Math.floor(RUNS / 2)]!),
    slowestMs: round(times.at(-1)!),
  }
  results.push(result)
  console.log(
    `${name.padEnd(58)} ${String(result.medianMs).padStart(9)} ms   (slowest ${result.slowestMs})`,
  )
}

async function seed(kernel: Kernel) {
  const one = async <T>(query: ReturnType<typeof sql>) =>
    ((await kernel.db.execute(query)) as unknown as { rows: T[] }).rows[0]!
  const { total } = await one<{ total: number }>(
    sql`SELECT count(*)::int AS total FROM cms_entries WHERE slug LIKE 'bench-%'`,
  )
  if (total >= ENTRIES) return
  console.log(`Filling to ${ENTRIES} posts (there are ${total})…`)

  const authors: string[] = []
  for (const user of await kernel.auth.listUsers({ roles: ['author'] })) authors.push(user.id)
  for (let i = authors.length; i < AUTHORS; i++) {
    const user = await kernel.auth.createUser({
      email: `bench-author-${i}@example.com`,
      name: `Author ${i}`,
      role: 'author',
      password: PASSWORD,
    })
    authors.push(user.id)
  }

  // 50 parent categories, each with 39 children.
  await kernel.db.execute(sql`
    INSERT INTO cms_terms (taxonomy, name, slug)
    SELECT 'core.category', 'Bench group ' || g, 'bench-group-' || g
      FROM generate_series(1, 50) AS g
    ON CONFLICT DO NOTHING
  `)
  await kernel.db.execute(sql`
    INSERT INTO cms_terms (taxonomy, name, slug, parent_id)
    SELECT 'core.category', 'Bench ' || p.g || '.' || c, 'bench-' || p.g || '-' || c, p.id
      FROM (SELECT id, substring(slug from 13)::int AS g FROM cms_terms
             WHERE taxonomy = 'core.category' AND slug LIKE 'bench-group-%') AS p,
           generate_series(1, ${TERMS / 50 - 1}) AS c
    ON CONFLICT DO NOTHING
  `)

  const colours = ['red', 'blue', 'green', 'black', 'white', 'silver', 'gold', 'amber']
  const things = ['chair', 'lamp', 'desk', 'shelf', 'kettle', 'bottle', 'jacket', 'bag', 'boot']
  for (let from = total + 1; from <= ENTRIES; from += BATCH) {
    const to = Math.min(ENTRIES, from + BATCH - 1)
    await kernel.db.execute(sql`
      INSERT INTO cms_entries
        (type, status, trashed_from, trashed_at, slug, title, excerpt, body, author_id,
         published_at, created_at, updated_at)
      SELECT 'core.post',
             s.status,
             CASE WHEN s.status = 'trash' THEN 'draft' END,
             CASE WHEN s.status = 'trash' THEN now() END,
             'bench-' || g,
             initcap((string_to_array(${colours.join(',')}, ','))[1 + g % ${colours.length}]) || ' '
               || (string_to_array(${things.join(',')}, ','))[1 + (g / 8) % ${things.length}] || ' ' || g
               || CASE WHEN g % 100000 = 0 THEN ' zeppelin' ELSE '' END,
             'A short description of item ' || g || '.',
             jsonb_build_array(jsonb_build_object('type', 'paragraph', 'content',
               jsonb_build_array(jsonb_build_object('type', 'text', 'text',
                 repeat('Item ' || g || ' is made to last and ships in two days. ', 6))))),
             (string_to_array(${authors.join(',')}, ',')::uuid[])[1 + g % ${authors.length}],
             CASE WHEN s.status IN ('published', 'private') THEN now() - make_interval(mins => g) END,
             now() - make_interval(mins => g),
             now() - make_interval(mins => g)
        FROM generate_series(${from}::int, ${to}::int) AS g,
             LATERAL (SELECT CASE WHEN g % 50 = 0 THEN 'trash' WHEN g % 10 = 0 THEN 'draft'
                                  WHEN g % 33 = 0 THEN 'pending' WHEN g % 47 = 0 THEN 'private'
                                  ELSE 'published' END AS status) AS s
    `)
    // Two categories each.
    await kernel.db.execute(sql`
      WITH terms AS (
        SELECT id, row_number() OVER (ORDER BY slug) - 1 AS n FROM cms_terms
         WHERE taxonomy = 'core.category' AND slug LIKE 'bench-%' AND parent_id IS NOT NULL
      ), wanted AS (
        SELECT e.id AS entry_id, substring(e.slug from 7)::int AS g FROM cms_entries e
         WHERE e.slug IN (SELECT 'bench-' || g FROM generate_series(${from}::int, ${to}::int) AS g)
           AND e.type = 'core.post'
      )
      INSERT INTO cms_entry_terms (entry_id, term_id)
      SELECT w.entry_id, t.id FROM wanted w
        JOIN terms t ON t.n = w.g % (SELECT count(*) FROM terms)
                     OR t.n = (w.g * 7 + 3) % (SELECT count(*) FROM terms)
      ON CONFLICT DO NOTHING
    `)
    console.log(`  ${to} posts`)
  }
  await kernel.db.execute(sql`ANALYZE`)
}

it.skipIf(!URL)(
  'content at scale',
  async () => {
    const embedded = URL!.startsWith('pglite:')
      ? new (await import('@electric-sql/pglite')).PGlite(URL!.slice('pglite:'.length))
      : null
    const pool = embedded ? null : new pg.Pool({ connectionString: URL, max: 10 })
    const uploads = mkdtempSync(join(tmpdir(), 'cms-bench-'))
    const results: Result[] = []
    try {
      const kernel = await createKernel({
        db: embedded ? drizzleEmbedded(embedded) : drizzle(pool!),
        plugins: [],
        logger: createMemoryLogger(),
        passwordHashing: 'fast',
        uploads: { dir: uploads },
      })
      await seed(kernel)
      const { content } = kernel
      const counts = await content.count('core.post')
      const all = Object.values(counts).reduce((sum, n) => sum + n, 0)
      console.log(`\n${all} posts: ${JSON.stringify(counts)}\n`)
      const [author] = await kernel.auth.listUsers({ roles: ['author'] })
      const { terms } = await content.listTerms({ taxonomy: 'core.category', limit: 1000 })
      const term = terms.find((each) => each.parentId !== null)!
      const parent = (await content.getTerm(term.parentId!))!
      const base = { type: 'core.post' as const, limit: 20 }
      const half = Math.floor(all / 2 / 20) * 20

      await timed(results, 'admin list: All, page 1', () =>
        content.list({ ...base, orderBy: 'date' }),
      )
      await timed(results, 'admin list: All, page 1, with what the screen loads', async () => {
        const [list] = await Promise.all([
          content.list({ ...base, orderBy: 'date', count: 'capped' }),
          content.count('core.post'),
          content.count('core.post', { authorId: author!.id }),
          content.months('core.post'),
        ])
        await Promise.all([
          kernel.auth.getUsers(list.entries.map((entry) => entry.authorId!).filter(Boolean)),
          content.permalinks(list.entries),
          content.entryTerms(list.entries.map((entry) => entry.id)),
          content.listTerms({
            taxonomy: 'core.category',
            orderBy: 'tree',
            limit: 1000,
            counts: false,
          }),
        ])
      })
      await timed(results, 'admin list: Published, page 1', () =>
        content.list({ ...base, status: 'published', orderBy: 'date' }),
      )
      await timed(results, 'admin list: All, halfway through', () =>
        content.list({ ...base, orderBy: 'date', offset: half }),
      )
      await timed(results, 'admin list: All, by title', () =>
        content.list({ ...base, orderBy: 'title', order: 'asc' }),
      )
      await timed(results, 'admin list: one author’s', () =>
        content.list({ ...base, orderBy: 'date', authorId: author!.id }),
      )
      await timed(results, 'admin list: one category', () =>
        content.list({ ...base, orderBy: 'date', terms: { 'core.category': [term.id] } }),
      )
      await timed(results, 'admin list: a parent category (its children too)', () =>
        content.list({ ...base, orderBy: 'date', terms: { 'core.category': [parent.id] } }),
      )
      await timed(results, 'admin search: a word in an eighth of the titles', () =>
        content.list({ ...base, orderBy: 'date', search: 'red', count: 'capped' }),
      )
      await timed(results, 'the same search, counted to the end', () =>
        content.list({ ...base, orderBy: 'date', search: 'red' }),
      )
      await timed(results, 'admin search: a rare word', () =>
        content.list({ ...base, orderBy: 'date', search: 'zeppelin' }),
      )
      await timed(results, 'counts by status', () => content.count('core.post'))
      await timed(results, 'months with entries', () => content.months('core.post'))
      await timed(results, 'categories for a checklist or filter (up to 1,000)', () =>
        content.listTerms({
          taxonomy: 'core.category',
          orderBy: 'tree',
          limit: 1000,
          counts: false,
        }),
      )
      await timed(results, 'categories with their counts (20, as the Categories screen)', () =>
        content.listTerms({ taxonomy: 'core.category', orderBy: 'tree', limit: 20 }),
      )
      // A post's own page starts with this: the entry its address names.
      const { entries: someone } = await content.list({ ...base, status: 'published', limit: 1 })
      await timed(results, 'a post found by its slug, as its page does', async () => {
        expect(await content.getBySlug('core.post', someone[0]!.slug)).not.toBeNull()
      })
      await timed(results, 'public archive: page 1', () =>
        content.list({ type: 'core.post', status: 'published', limit: 10 }),
      )
      await timed(results, 'public archive: page 1,000, the last one', () =>
        content.list({
          type: 'core.post',
          status: 'published',
          limit: 10,
          offset: 9_990,
          count: 'capped',
        }),
      )
      await timed(results, 'public category archive: page 1', () =>
        content.list({
          type: 'core.post',
          status: 'published',
          limit: 10,
          terms: { 'core.category': [term.id] },
        }),
      )
      let made = 0
      const stamp = Date.now()
      await timed(results, 'save: a new published post', () =>
        content.create('core.post', {
          title: `Fresh ${stamp} ${++made}`,
          status: 'published',
          authorId: author!.id,
        }),
      )
      // Its slug would be `bench`, which every seeded slug starts with.
      await timed(results, 'save: a new post whose slug many start with', () =>
        content.create('core.post', { title: 'Bench', status: 'published', authorId: author!.id }),
      )
      const { entries: mine } = await content.list({ ...base, search: `Fresh ${stamp}` })
      let renamed = 0
      await timed(results, 'save: a published post’s new title', () =>
        content.update(mine[0]!.id, { title: `Fresh ${stamp} renamed ${++renamed}` }),
      )
      expect(results.length).toBeGreaterThan(0)
    } finally {
      if (process.env.BENCH_OUT) {
        writeFileSync(process.env.BENCH_OUT, JSON.stringify({ entries: ENTRIES, results }, null, 1))
      }
      if (embedded) {
        const megabytes = Math.round(process.memoryUsage().rss / 1024 / 1024)
        console.log(`\nMemory in use by this process: ${megabytes} MB`)
        if (process.env.BENCH_OUT) {
          writeFileSync(
            process.env.BENCH_OUT,
            JSON.stringify({ entries: ENTRIES, memoryMb: megabytes, results }, null, 1),
          )
        }
        await embedded.close()
      }
      await pool?.end()
      rmSync(uploads, { recursive: true, force: true })
    }
  },
  3_600_000,
)
