import { randomUUID } from 'node:crypto'
import type {
  Block,
  ContentApi,
  ContentType,
  Entry,
  EntryChanges,
  EntryFields,
  EntryList,
  EntryQuery,
  EntryStatus,
} from '@otwdesign/sdk'
import { ContentError, ENTRY_COUNT_CAP } from '@otwdesign/sdk'
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNull,
  is,
  lt,
  ne,
  notInArray,
  or,
  SQL,
  sql,
} from 'drizzle-orm'
import { cleanBlocks } from './blocks'
import type { MetaStore } from './content-meta'
import type { ContentRoutes } from './content-routes'
import { permalinksOf } from './site-content'
import { inSentence, type ContentTypeStore } from './content-types'
import { entryTermsCondition, type createTermService, type WantedTerms } from './terms'
import { entries, media, revisions, users } from './core-schema'
import type { DatabaseContext } from './database'
import type { HookBus } from './hooks'
import type { JobService } from './jobs'
import { firstFreeSlug, slugify, slugStem } from './slugs'

/** `cms.content` without the registrations, which only plugins make, in setup. */
export type ContentService = Omit<ContentApi, 'type' | 'taxonomy' | 'meta' | 'template'>

export interface ContentServiceOptions {
  db: DatabaseContext
  types: ContentTypeStore
  hooks: HookBus
  terms: ReturnType<typeof createTermService>
  meta: MetaStore
  /** Where entries live on the site, once every plugin has set up, and the static homepage. */
  links: { routes(): ContentRoutes | null; frontPage(): string | null }
  /** The job queue, for the job that publishes a scheduled entry on its date. */
  jobs: Pick<JobService, 'enqueue' | 'cancel'>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NIL_UUID = '00000000-0000-0000-0000-000000000000'
const STATUSES: readonly EntryStatus[] = [
  'draft',
  'pending',
  'scheduled',
  'published',
  'private',
  'trash',
]
const WRITABLE: readonly EntryStatus[] = ['draft', 'pending', 'scheduled', 'published', 'private']
/**
 * Published, private and scheduled entries own their slugs, as `wp_unique_post_slug()` has it:
 * only drafts and pending ones go without. A scheduled entry's address is known before its day.
 */
const OWNS_SLUG: readonly EntryStatus[] = ['scheduled', 'published', 'private']
/** The entries an address on the site can lead to. A scheduled one's isn't open yet. */
const LIVE: readonly EntryStatus[] = ['published', 'private']
/** The job that publishes a scheduled entry when its date comes: WordPress's `publish_future_post`. */
export const PUBLISH_JOB = 'core.publish_entry'
const FIELDS: readonly (keyof EntryFields)[] = [
  'status',
  'slug',
  'title',
  'body',
  'excerpt',
  'authorId',
  'parentId',
  'position',
  'thumbnailId',
  'publishedAt',
  'meta',
]
const MAX_TITLE = 500
const MAX_EXCERPT = 10_000
const MAX_BODY_BYTES = 2_000_000
const MAX_POSITION = 2_147_483_647
const DEFAULT_LIMIT = 20
/** A Parent dropdown's entries, at most: far more than a dropdown is good for. */
const MAX_OUTLINE = 5_000
const MAX_LIMIT = 100
/** Two saves can pick the same free slug; the unique index stops the second, which tries again. */
const SLUG_ATTEMPTS = 5
/** How far ahead a publish date schedules the entry: a minute, as `wp_insert_post()` has it. */
export const SCHEDULE_AHEAD_MS = 60_000

/**
 * A changed entry's `updated_at`: now, but always at least a millisecond after the last change,
 * so it orders changes even when the clock steps back, and the edit screen's stale-save check,
 * which compares it to the millisecond, sees every change.
 */
const TOUCHED = sql`greatest(now(), ${entries.updatedAt} + interval '1 millisecond')`

const NEW_ENTRY: EntryFields = {
  status: 'draft',
  slug: '',
  title: '',
  body: [],
  excerpt: '',
  authorId: null,
  parentId: null,
  position: 0,
  thumbnailId: null,
  publishedAt: null,
  meta: {},
}

const SORTS = {
  date: sql`coalesce(${entries.publishedAt}, ${entries.createdAt})`,
  updated: sql`${entries.updatedAt}`,
  title: sql`lower(${entries.title})`,
  position: sql`${entries.position}`,
} as const

function invalid(message: string): never {
  throw new ContentError('invalid_input', message)
}

function notFound(): never {
  throw new ContentError('not_found', 'That entry no longer exists')
}

/**
 * Entries of every content type, in one table as WordPress keeps posts. Writes run in a
 * transaction with their hooks, so what a `content.saved` handler writes is kept or rolled back
 * with the entry.
 */
export function createContentService({
  db,
  types,
  hooks,
  terms,
  meta,
  links,
  jobs,
}: ContentServiceOptions): ContentService {
  /** An entry as callers see it: its type's custom field defaults under what it stores. */
  const present = (row: Entry): Entry => ({ ...row, meta: meta.withDefaults(row.type, row.meta) })
  const presentOrNull = (row: Entry | undefined): Entry | null => (row ? present(row) : null)

  const requireType = (name: string): ContentType => {
    const type = types.get(name)
    if (!type) {
      throw new ContentError(
        'unknown_type',
        `No active plugin registers the content type "${name}"`,
      )
    }
    return type
  }

  /** Locks the entry's row until the transaction ends, so two saves can't interleave. */
  const lock = async (id: string): Promise<Entry> => {
    if (!UUID.test(id)) notFound()
    const [row] = await db.current
      .select()
      .from(entries)
      .where(eq(entries.id, id))
      .for('update')
      .limit(1)
    return row ?? notFound()
  }

  /**
   * "Under this parent, or under none", said the way the slugs' index says it
   * (`cms_entries_slug_key`: the type, the parent or the nil id, the slug). `parent_id IS NULL`
   * reads the same rows and leaves the index's middle column open, so a lookup by slug walks
   * every slug the type has: 47 ms at a million entries, against 0.07 ms.
   */
  const underParent = (parentId: string | null) =>
    sql`coalesce(${entries.parentId}, ${NIL_UUID}::uuid) = coalesce(${parentId}::uuid, ${NIL_UUID}::uuid)`

  /** The first free form of `base` among the entries that own their slugs beside `parentId`. */
  const freeSlug = async (
    type: string,
    parentId: string | null,
    base: string,
    except: readonly string[],
  ): Promise<string> => {
    const rows = await db.current
      .select({ slug: entries.slug })
      .from(entries)
      .where(
        and(
          eq(entries.type, type),
          underParent(parentId),
          inArray(entries.status, OWNS_SLUG),
          notInArray(entries.id, [...except]),
          // Slugs hold only letters, marks, digits and dashes, so nothing in the stem is a wildcard.
          sql`${entries.slug} LIKE ${`${slugStem(base)}%`}`,
        ),
      )
    return firstFreeSlug(base, new Set(rows.map((row) => row.slug)))
  }

  /**
   * The fields to save: `changes` over `base`, custom fields merged key by key. Then the
   * `content.entry` filter, and the same checks again on what it returned: filters are any
   * plugin's.
   */
  const prepare = async (
    type: ContentType,
    base: EntryFields,
    changes: EntryChanges | undefined,
    previous: Entry | null,
  ): Promise<EntryFields> => {
    const fields = cleanFields(merge(base, changes))
    fields.meta = meta.merge(type.name, base.meta, changes?.meta)
    const result = await hooks.applyFilters('content.entry', fields, {
      type: type.name,
      previous: previous && present(previous),
    })
    const checked = cleanFields(result)
    checked.meta = meta.check(type.name, result.meta, base.meta)
    return checked
  }

  /**
   * The author must exist; a featured image must be an image in the library, for a type that has
   * them; the parent must be an entry of the same type, and not a descendant.
   */
  const checkRelations = async (
    type: ContentType,
    id: string,
    fields: EntryFields,
    previous: Entry | null,
  ): Promise<void> => {
    if (fields.authorId !== null && fields.authorId !== previous?.authorId) {
      const [user] = await db.current
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, fields.authorId))
        .limit(1)
      if (!user) invalid('No user has that id')
    }
    if (fields.thumbnailId !== null && fields.thumbnailId !== previous?.thumbnailId) {
      if (!type.supports.includes('thumbnail')) {
        invalid(`${type.labels.plural} don't have featured images`)
      }
      const [image] = await db.current
        .select({ mimeType: media.mimeType })
        .from(media)
        .where(eq(media.id, fields.thumbnailId))
        .limit(1)
      if (!image) invalid('That image is no longer in the media library')
      if (!image.mimeType.startsWith('image/')) invalid('The featured image must be an image')
    }
    if (fields.parentId === null || fields.parentId === previous?.parentId) return
    if (!type.hierarchical) invalid(`${type.labels.plural} don't have parents`)
    if (fields.parentId === id) invalid('An entry cannot be its own parent')
    const [parent] = await db.current
      .select({ type: entries.type, status: entries.status })
      .from(entries)
      .where(eq(entries.id, fields.parentId))
      .limit(1)
    if (!parent) invalid('The parent entry no longer exists')
    if (parent.type !== type.name)
      invalid(`The parent must be another ${inSentence(type.labels.singular)}`)
    if (parent.status === 'trash') invalid('The parent entry is in the trash')
    if (previous && (await isAncestor(id, fields.parentId))) {
      invalid('The parent cannot be one of the entry’s own descendants')
    }
  }

  /** Whether `ancestor` is `id` or above it. UNION stops at a loop instead of following it. */
  const isAncestor = async (ancestor: string, id: string): Promise<boolean> => {
    const result = await db.current.execute(sql`
      WITH RECURSIVE line (id, parent_id) AS (
        SELECT id, parent_id FROM cms_entries WHERE id = ${id}
        UNION
        SELECT e.id, e.parent_id FROM cms_entries e JOIN line ON e.id = line.parent_id
      )
      SELECT 1 FROM line WHERE id = ${ancestor} LIMIT 1
    `)
    return rowsOf(result).length > 0
  }

  /** Inserts or updates the row, giving an entry that owns its slug one of its own. */
  const write = async (
    type: ContentType,
    id: string,
    fields: EntryFields,
    previous: Entry | null,
  ): Promise<Entry> => {
    const owns = OWNS_SLUG.includes(fields.status)
    const fallback = `${type.name.slice(type.pluginId.length + 1)}-${id.slice(0, 8)}`
    const base = fields.slug || slugify(fields.title) || fallback
    for (let attempt = 1; ; attempt++) {
      const slug = owns ? await freeSlug(type.name, fields.parentId, base, [id]) : fields.slug
      const values = {
        ...fields,
        slug,
        // A scheduled entry always has its date: cleanFields() refuses one without.
        publishedAt: fields.publishedAt ?? (owns ? sql`now()` : null),
      }
      try {
        // A savepoint, so a clash leaves the surrounding transaction usable for the retry.
        return await db.transaction(async (tx) => {
          const [row] = previous
            ? await tx
                .update(entries)
                .set({ ...values, updatedAt: TOUCHED })
                .where(eq(entries.id, id))
                .returning()
            : await tx
                .insert(entries)
                .values({ ...values, id, type: type.name })
                .returning()
          return row!
        })
      } catch (error) {
        if (owns && attempt < SLUG_ATTEMPTS && isUniqueViolation(error)) continue
        throw error
      }
    }
  }

  /**
   * Keeps the job that publishes a scheduled entry in step with it, in the save's transaction:
   * queued for its date when it's scheduled, cancelled when it no longer is, both when its date
   * moved. A save that neither starts nor ends as scheduled asks the queue nothing.
   */
  const reschedule = async (entry: Entry, previous: Entry | null): Promise<void> => {
    const was = previous?.status === 'scheduled'
    const is = entry.status === 'scheduled'
    if (!was && !is) return
    if (was && is && previous.publishedAt?.getTime() === entry.publishedAt?.getTime()) return
    if (was) await jobs.cancel(PUBLISH_JOB, entry.id)
    if (is) {
      await jobs.enqueue(
        PUBLISH_JOB,
        { id: entry.id },
        { at: entry.publishedAt!, unique: entry.id },
      )
    }
  }

  const announce = async (entry: Entry, previous: Entry | null): Promise<void> => {
    if (previous?.status !== entry.status) {
      await hooks.doAction('content.status', {
        entry,
        from: previous?.status ?? null,
        to: entry.status,
      })
    }
    await hooks.doAction('content.saved', { entry, previous })
  }

  /**
   * A page of one type's entries in tree order, as WordPress lists pages: every entry of the type
   * takes its place under its parent (an entry whose parent is gone starts a branch), siblings by
   * position, title and id; then the query's filters pick the rows. Two queries: the order and
   * depths, then the entries.
   */
  const listTree = async (
    type: string,
    where: SQL,
    limit: number,
    offset: number,
  ): Promise<EntryList> => {
    const result = await db.current.execute(sql`
      WITH RECURSIVE ranked AS (
        SELECT id, parent_id,
          row_number() OVER (PARTITION BY parent_id ORDER BY position, lower(title), id) AS rank
        FROM cms_entries WHERE type = ${type}
      ), tree AS (
        SELECT id, ARRAY[rank] AS path, ARRAY[id] AS line FROM ranked
          WHERE parent_id IS NULL OR parent_id NOT IN (SELECT id FROM ranked)
        UNION ALL
        SELECT r.id, t.path || r.rank, t.line || r.id FROM ranked r
          JOIN tree t ON r.parent_id = t.id WHERE NOT r.id = ANY (t.line)
      )
      SELECT tree.id, cardinality(tree.path) - 1 AS depth, count(*) OVER () AS total
      FROM tree JOIN cms_entries ON cms_entries.id = tree.id
      WHERE ${where}
      ORDER BY tree.path
      LIMIT ${limit} OFFSET ${offset}
    `)
    const page = rowsOf(result) as { id: string; depth: number | string; total: number | string }[]
    if (page.length === 0) {
      const [count] = await db.current
        .select({ total: sql<number>`count(*)`.mapWith(Number) })
        .from(entries)
        .where(where)
      return { entries: [], total: count?.total ?? 0, depths: [] }
    }
    const rows = await db.current
      .select()
      .from(entries)
      .where(
        inArray(
          entries.id,
          page.map((row) => row.id),
        ),
      )
    const byId = new Map(rows.map((row) => [row.id, row]))
    const shown = page.filter((row) => byId.has(row.id))
    return {
      entries: shown.map((row) => present(byId.get(row.id)!)),
      total: Number(page[0]!.total),
      depths: shown.map((row) => Number(row.depth)),
    }
  }

  /**
   * Gives a deleted entry's children its parent, as `wp_delete_post()` does, renaming any whose
   * slug is taken at that level.
   */
  const moveChildrenUp = async (entry: Entry): Promise<void> => {
    const children = await db.current
      .select()
      .from(entries)
      .where(eq(entries.parentId, entry.id))
      .orderBy(asc(entries.createdAt), asc(entries.id))
      .for('update')
    for (const child of children) {
      const slug = OWNS_SLUG.includes(child.status)
        ? await freeSlug(child.type, entry.parentId, child.slug, [child.id, entry.id])
        : child.slug
      await db.current
        .update(entries)
        .set({ parentId: entry.parentId, slug, updatedAt: TOUCHED })
        .where(eq(entries.id, child.id))
    }
  }

  /**
   * Keeps a revision of what an author wrote, when a save changed it (not for a status alone),
   * and lets go of the oldest beyond the type's number, in the save's transaction.
   */
  const saveRevision = async (
    type: ContentType,
    row: Entry,
    previous: Entry | null,
    by: string | null | undefined,
  ): Promise<void> => {
    if (type.revisions === 0) return
    const written = (entry: Entry) =>
      JSON.stringify([entry.title, entry.body, entry.excerpt, entry.meta])
    if (previous && written(previous) === written(row)) return
    if (by !== undefined && by !== null && (typeof by !== 'string' || !UUID.test(by))) {
      invalid('Who saved it must be given by user id')
    }
    await db.current.insert(revisions).values({
      entryId: row.id,
      authorId: by ?? null,
      title: row.title,
      body: row.body,
      excerpt: row.excerpt,
      meta: row.meta,
      // Distinct times for saves in one transaction, which now() would give the same.
      createdAt: sql`clock_timestamp()`,
    })
    await db.current.execute(sql`
      DELETE FROM cms_revisions WHERE entry_id = ${row.id} AND id NOT IN (
        SELECT id FROM cms_revisions WHERE entry_id = ${row.id}
        ORDER BY created_at DESC, id DESC LIMIT ${type.revisions}
      )
    `)
  }

  const service: ContentService = {
    ...terms.service,
    types: () => types.list(),
    getType: (name) => types.get(name),
    metaFields: (type) => meta.list(type),
    permalinks: (list) => permalinksOf(db, links.routes(), links.frontPage(), list),
    termUrl: (term) => links.routes()?.termUrl(term) ?? null,
    archiveUrl: (type) => links.routes()?.archiveUrl(type) ?? null,
    previewUrl: (entry) => `/?preview=${entry.id}`,

    async revisions(entryId, { limit = DEFAULT_LIMIT, offset = 0 } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        invalid(`The limit must be 1 to ${MAX_LIMIT}`)
      }
      if (!Number.isSafeInteger(offset) || offset < 0) invalid('The offset must be 0 or more')
      if (!UUID.test(entryId)) return { revisions: [], total: 0 }
      const rows = await db.current
        .select({
          ...getTableColumns(revisions),
          total: sql<number>`count(*) over ()`.mapWith(Number),
        })
        .from(revisions)
        .where(eq(revisions.entryId, entryId))
        .orderBy(desc(revisions.createdAt), desc(revisions.id))
        .limit(limit)
        .offset(offset)
      return {
        revisions: rows.map(({ total: _total, ...revision }) => revision),
        total: rows[0]?.total ?? 0,
      }
    },

    async getRevision(id) {
      if (!UUID.test(id)) return null
      const [row] = await db.current.select().from(revisions).where(eq(revisions.id, id)).limit(1)
      return row ?? null
    },

    restoreRevision: (id, options) =>
      db.transaction(async () => {
        const revision = await service.getRevision(id)
        if (!revision) throw new ContentError('not_found', 'That revision no longer exists')
        const entry = await service.get(revision.entryId)
        if (!entry) notFound()
        // The custom fields the type has now, as the revision had them; unset ones go.
        const meta: Record<string, unknown> = {}
        for (const field of service.metaFields(entry.type)) {
          meta[field.key] = (revision.meta as Record<string, unknown>)[field.key] ?? null
        }
        return service.update(
          entry.id,
          { title: revision.title, body: revision.body, excerpt: revision.excerpt, meta },
          options,
        )
      }),

    create: (typeName, input, options) =>
      db.transaction(async () => {
        const type = requireType(typeName)
        const id = randomUUID()
        const fields = await prepare(type, NEW_ENTRY, input, null)
        await checkRelations(type, id, fields, null)
        const row = await write(type, id, fields, null)
        await reschedule(row, null)
        await saveRevision(type, row, null, options?.by)
        const entry = present(row)
        await terms.applyDefaultTerms(entry)
        await announce(entry, null)
        return entry
      }),

    update: (id, changes, options) =>
      db.transaction(async () => {
        const previous = await lock(id)
        if (previous.status === 'trash') invalid('Restore the entry from the trash to change it')
        const type = requireType(previous.type)
        const fields = await prepare(type, fieldsOf(previous), changes, previous)
        await checkRelations(type, previous.id, fields, previous)
        const row = await write(type, previous.id, fields, previous)
        await reschedule(row, previous)
        await saveRevision(type, row, previous, options?.by)
        const entry = present(row)
        await terms.applyDefaultTerms(entry)
        await announce(entry, present(previous))
        return entry
      }),

    async get(id) {
      if (!UUID.test(id)) return null
      const [row] = await db.current.select().from(entries).where(eq(entries.id, id)).limit(1)
      return presentOrNull(row)
    },

    async getBySlug(type, slug, { parentId = null } = {}) {
      if (parentId !== null && !UUID.test(parentId)) return null
      const [row] = await db.current
        .select()
        .from(entries)
        .where(
          and(
            eq(entries.type, type),
            underParent(parentId),
            eq(entries.slug, slug),
            inArray(entries.status, LIVE),
          ),
        )
        .limit(1)
      return presentOrNull(row)
    },

    async outline(type, { exclude, limit = MAX_OUTLINE } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_OUTLINE) {
        invalid(`The limit must be 1 to ${MAX_OUTLINE}`)
      }
      const skip = exclude !== undefined && UUID.test(exclude) ? exclude : null
      // listTree's order, without the trash, and never descending into the excluded entry.
      const result = await db.current.execute(sql`
        WITH RECURSIVE ranked AS (
          SELECT id, parent_id, title,
            row_number() OVER (PARTITION BY parent_id ORDER BY position, lower(title), id) AS rank
          FROM cms_entries WHERE type = ${type} AND status <> 'trash'
        ), tree AS (
          SELECT id, title, ARRAY[rank] AS path, ARRAY[id] AS line FROM ranked
            WHERE (parent_id IS NULL OR parent_id NOT IN (SELECT id FROM ranked))
              AND id IS DISTINCT FROM ${skip}::uuid
          UNION ALL
          SELECT r.id, r.title, t.path || r.rank, t.line || r.id FROM ranked r
            JOIN tree t ON r.parent_id = t.id
            WHERE NOT r.id = ANY (t.line) AND r.id IS DISTINCT FROM ${skip}::uuid
        )
        SELECT id, title, cardinality(path) - 1 AS depth FROM tree ORDER BY path LIMIT ${limit}
      `)
      return (rowsOf(result) as { id: string; title: string; depth: number | string }[]).map(
        (row) => ({ id: row.id, title: row.title, depth: Number(row.depth) }),
      )
    },

    async list(query) {
      const {
        where,
        count,
        kept,
        narrowed,
        sort,
        direction,
        ascending,
        join,
        limit,
        offset,
        orderBy,
        tree,
      } = listQuery(query, await terms.branches(query.terms))
      if (where === null)
        return tree ? { entries: [], total: 0, depths: [] } : { entries: [], total: 0 }
      if (tree) return listTree(tree, where, limit, offset)
      if (narrowed) {
        // Words, terms or custom fields: the matches are read first, through their own index,
        // then counted and sorted in one pass, as they always were. With an index that gives
        // every entry in date order the database may instead walk it looking for the matches,
        // and it misjudges how soon it will find them: on a big site that took a second to find
        // the ten entries a rare word is in. The fence (OFFSET 0) makes the matches come before
        // any order. Only their ids and what they sort by are carried through the count and
        // the sort; the page's own entries are read whole at the end.
        const way = ascending ? sql`ASC` : sql`DESC`
        const page = sql`(
          SELECT id, sort_key, count(*) OVER () AS total
            FROM (
              SELECT cms_entries.id, ${sort} AS sort_key
                FROM cms_entries ${join ? sql`LEFT JOIN ${join.table} ON ${join.on}` : sql``}
               WHERE ${where} OFFSET 0
            ) AS found
           ORDER BY sort_key ${way}, id ${way}
           LIMIT ${limit} OFFSET ${offset}
        ) AS page`
        const rows = await db.current
          .select({
            ...getTableColumns(entries),
            total: sql<number>`page.total`.mapWith(Number),
          })
          .from(entries)
          .innerJoin(page, sql`page.id = ${entries.id}`)
          .orderBy(direction(sql`page.sort_key`), direction(sql`page.id`))
        const capped = (total: number) =>
          count === 'capped' ? Math.min(total, ENTRY_COUNT_CAP + 1) : total
        if (rows.length === 0 && offset > 0 && count !== 'none') {
          const [alone] = await db.current
            .select({ total: totalOf(where, count, null) })
            .from(sql`(SELECT 1) AS one`)
          return { entries: [], total: capped(alone?.total ?? 0) }
        }
        return {
          entries: rows.map(({ total: _total, ...entry }) => present(entry)),
          total: count === 'none' ? rows.length : capped(rows[0]?.total ?? 0),
        }
      }
      // The total rides on the page's rows as a subquery of its own, worked out once. A window
      // count made the database find every match before it could return the first twenty.
      const total = totalOf(where, count, kept)
      const page = db.current
        .select({ ...getTableColumns(entries), total })
        .from(entries)
        .$dynamic()
      // A plugin's order comes from its own table: one row an entry at most, so none is doubled.
      const rows = await (join ? page.leftJoin(join.table, join.on) : page)
        .where(where)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset)
      if (count === 'none') {
        return {
          entries: rows.map(({ total: _total, ...entry }) => present(entry)),
          total: rows.length,
        }
      }
      if (rows.length === 0 && offset > 0) {
        // Past the last page there is no row for the total to ride on.
        const [alone] = await db.current.select({ total }).from(sql`(SELECT 1) AS one`)
        return { entries: [], total: alone?.total ?? 0 }
      }
      return {
        entries: rows.map(({ total: _total, ...entry }) => present(entry)),
        total: rows[0]?.total ?? 0,
      } satisfies EntryList
    },

    async count(type, { authorId } = {}) {
      const counts = Object.fromEntries(STATUSES.map((status) => [status, 0])) as Record<
        EntryStatus,
        number
      >
      if (authorId !== undefined && !UUID.test(authorId)) return counts
      // From the totals a trigger keeps (migration 0011), not by counting entries.
      const result = await db.current.execute(sql`
        SELECT status, sum(entries)::int AS count FROM cms_entry_counts
         WHERE type = ${type}
           ${authorId === undefined ? sql`` : sql`AND author_id = ${authorId}::uuid`}
         GROUP BY status
      `)
      for (const row of rowsOf(result) as { status: EntryStatus; count: number }[]) {
        if (row.status in counts) counts[row.status] = Number(row.count)
      }
      return counts
    },

    async months(type, { status = WRITABLE } = {}) {
      checkStatuses(status)
      if (status.length === 0) return []
      // In UTC, as the list's date filter takes it, until the site has a time zone setting. From
      // the months a trigger keeps (migration 0011), not by reading every entry's date.
      const result = await db.current.execute(sql`
        SELECT extract(year FROM month)::int AS year, extract(month FROM month)::int AS month
          FROM cms_entry_months
         WHERE type = ${type} AND entries > 0
           AND status IN (${sql.join(
             status.map((name) => sql`${name}`),
             sql`, `,
           )})
         GROUP BY cms_entry_months.month
         ORDER BY cms_entry_months.month DESC
      `)
      return (rowsOf(result) as { year: number; month: number }[]).map((row) => ({
        year: Number(row.year),
        month: Number(row.month),
      }))
    },

    trash: (id) =>
      db.transaction(async () => {
        const previous = await lock(id)
        if (previous.status === 'trash') return present(previous)
        const [row] = await db.current
          .update(entries)
          .set({
            status: 'trash',
            trashedFrom: previous.status,
            trashedAt: sql`now()`,
            updatedAt: TOUCHED,
          })
          .where(eq(entries.id, previous.id))
          .returning()
        if (previous.status === 'scheduled') await jobs.cancel(PUBLISH_JOB, previous.id)
        const entry = present(row!)
        await announce(entry, present(previous))
        await hooks.doAction('content.trashed', { entry })
        return entry
      }),

    restore: (id) =>
      db.transaction(async () => {
        const previous = await lock(id)
        if (previous.status !== 'trash') return present(previous)
        const [row] = await db.current
          .update(entries)
          .set({ status: 'draft', trashedFrom: null, trashedAt: null, updatedAt: TOUCHED })
          .where(eq(entries.id, previous.id))
          .returning()
        const entry = present(row!)
        await announce(entry, present(previous))
        await hooks.doAction('content.restored', { entry })
        return entry
      }),

    delete: (id) =>
      db.transaction(async () => {
        const entry = await lock(id)
        await moveChildrenUp(entry)
        await db.current.delete(entries).where(eq(entries.id, entry.id))
        if (entry.status === 'scheduled') await jobs.cancel(PUBLISH_JOB, entry.id)
        await hooks.doAction('content.deleted', { entry: present(entry) })
      }),
  }
  return service
}

function fieldsOf(entry: Entry): EntryFields {
  return Object.fromEntries(FIELDS.map((key) => [key, entry[key]])) as unknown as EntryFields
}

/** `changes` over `base`. Unknown fields are refused rather than dropped, so typos show. */
function merge(base: EntryFields, changes: EntryChanges | undefined): EntryFields {
  if (changes === undefined) return base
  if (typeof changes !== 'object' || changes === null)
    invalid('Pass the entry’s fields as an object')
  const merged: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(changes)) {
    if (!(FIELDS as readonly string[]).includes(key)) invalid(`Unknown entry field "${key}"`)
    // Custom fields merge key by key, through the meta store.
    if (value !== undefined && key !== 'meta') merged[key] = value
  }
  return merged as unknown as EntryFields
}

/** Checks and tidies every field. Callers may be plain JavaScript, and filters any plugin's. */
export function cleanFields(fields: EntryFields): EntryFields {
  if (!WRITABLE.includes(fields.status)) {
    invalid(
      (fields.status as EntryStatus) === 'trash'
        ? 'Move entries to the trash with trash()'
        : `Unknown status "${String(fields.status)}"`,
    )
  }
  const publishedAt = cleanDate(fields.publishedAt)
  return {
    status: settledStatus(fields.status, publishedAt),
    slug: cleanSlug(fields.slug),
    title: cleanTitle(fields.title),
    body: cleanBody(fields.body),
    excerpt: cleanExcerpt(fields.excerpt),
    authorId: cleanId(fields.authorId, 'The author'),
    parentId: cleanId(fields.parentId, 'The parent'),
    position: cleanPosition(fields.position),
    thumbnailId: cleanId(fields.thumbnailId, 'The featured image'),
    publishedAt,
    meta: fields.meta,
  }
}

function cleanSlug(slug: unknown): string {
  if (typeof slug !== 'string') invalid('The slug must be text')
  return slug === '' ? '' : slugify(slug)
}

/** One line: control characters, line breaks included, become spaces. */
function cleanTitle(title: unknown): string {
  if (typeof title !== 'string') invalid('The title must be text')
  const clean = title.replace(/\p{Cc}+/gu, ' ').trim()
  if (clean.length > MAX_TITLE) invalid(`Titles are limited to ${MAX_TITLE} characters`)
  return clean
}

/** Keeps line breaks and tabs; other control characters go. */
function cleanExcerpt(excerpt: unknown): string {
  if (typeof excerpt !== 'string') invalid('The excerpt must be text')
  const clean = excerpt.replace(/(?![\n\t])\p{Cc}/gu, '').trim()
  if (clean.length > MAX_EXCERPT) invalid(`Excerpts are limited to ${MAX_EXCERPT} characters`)
  return clean
}

/** Blocks the editor's schema allows, that survive JSON and Postgres's text: no NUL characters. */
function cleanBody(body: unknown): Block[] {
  if (!Array.isArray(body)) invalid('The body must be a list of blocks')
  let json: string
  try {
    json = JSON.stringify(body)
  } catch {
    invalid('The body must be plain data')
  }
  if (Buffer.byteLength(json) > MAX_BODY_BYTES) invalid('The body is too large')
  if (json.includes('\\u0000')) invalid('The body cannot contain NUL characters')
  return cleanBlocks(JSON.parse(json))
}

function cleanId(id: unknown, what: string): string | null {
  if (id === null) return null
  if (typeof id !== 'string' || !UUID.test(id)) invalid(`${what} must be given by id`)
  return id.toLowerCase()
}

function cleanPosition(position: unknown): number {
  if (!Number.isSafeInteger(position) || Math.abs(position as number) > MAX_POSITION) {
    invalid('The position must be a whole number')
  }
  return position as number
}

/** Any time: one in the past backdates the entry, one ahead schedules it. */
function cleanDate(date: unknown): Date | null {
  if (date === null) return null
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) invalid('Invalid publish date')
  return date
}

/**
 * The status the entry is saved with, as `wp_insert_post()` decides it: published with a date a
 * minute or more ahead is scheduled, and scheduled with a date that has come is published. A
 * private entry is never scheduled, as in WordPress.
 */
function settledStatus(
  status: EntryFields['status'],
  publishedAt: Date | null,
): EntryFields['status'] {
  if (status !== 'published' && status !== 'scheduled') return status
  if (status === 'scheduled' && publishedAt === null) {
    invalid('A scheduled entry needs the date it is published on')
  }
  const ahead = publishedAt !== null && publishedAt.getTime() - Date.now() >= SCHEDULE_AHEAD_MS
  return ahead ? 'scheduled' : 'published'
}

/** The `WHERE`, page and order a query asks for; `where` is `null` when nothing can match. */
function checkStatuses(statuses: readonly EntryStatus[]): void {
  const unknown = statuses.filter((status) => !STATUSES.includes(status))
  if (unknown.length > 0) invalid(`Unknown status "${String(unknown[0])}"`)
}

/**
 * An entry's words, title, excerpt and the body's text: a column the database keeps from them
 * (migration core/0010_entry_search), indexed, and left out of the schema so entries never carry
 * it.
 */
const SEARCH_VECTOR = sql`"cms_entries"."search_vector"`
const MAX_SEARCH_LENGTH = 200

/**
 * Every word of the search must start a word of the title, the excerpt or the body's text:
 * `photo` finds "photography". Postgres splits the search as it split the entries, so
 * `example.com` and `ed@example` match as they were written, and the index finds them without
 * reading every entry, where WordPress's LIKE reads them all. A search with no words finds
 * nothing.
 */
function searchCondition(search: string): SQL | undefined {
  if (typeof search !== 'string') invalid('Search for text')
  const text = search.trim().slice(0, MAX_SEARCH_LENGTH)
  if (text === '') return undefined
  // Each word of the search, quoted, as a prefix: 'photo':* & 'ed@example':*.
  return sql`${SEARCH_VECTOR} @@ to_tsquery('simple', (SELECT string_agg(quote_literal(lexeme) || ':*', ' & ') FROM unnest(to_tsvector('simple', ${text}))))`
}

function dateBound(value: unknown, what: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) invalid(`${what} must be a date`)
  return value
}

/** What `listQuery()` found the totals a trigger keeps can answer: no other filter is set. */
interface KeptTotal {
  types: readonly string[]
  statuses: readonly EntryStatus[]
  authorId: string | undefined
}

/**
 * A list's total, as a subquery the page's statement works out once: read from the kept totals
 * (migration 0011) when they answer, which costs the same on a site of any size; otherwise
 * counted, to the end or to the cap.
 */
function totalOf(where: SQL, count: 'exact' | 'capped' | 'none', kept: KeptTotal | null) {
  const list = (values: readonly string[]) =>
    sql.join(
      values.map((value) => sql`${value}`),
      sql`, `,
    )
  if (count === 'none') return sql<number>`0`.mapWith(Number)
  if (kept) {
    return sql<number>`(
      SELECT coalesce(sum(entries), 0) FROM cms_entry_counts
       WHERE type IN (${list(kept.types)}) AND status IN (${list(kept.statuses)})
         ${kept.authorId === undefined ? sql`` : sql`AND author_id = ${kept.authorId}::uuid`}
    )`.mapWith(Number)
  }
  if (count === 'capped') {
    return sql<number>`(
      SELECT count(*) FROM (SELECT 1 FROM cms_entries WHERE ${where} LIMIT ${ENTRY_COUNT_CAP + 1}) AS capped
    )`.mapWith(Number)
  }
  return sql<number>`(SELECT count(*) FROM cms_entries WHERE ${where})`.mapWith(Number)
}

function listQuery(query: EntryQuery, wanted: Map<string, WantedTerms> | undefined | null) {
  const typeNames: readonly string[] = typeof query.type === 'string' ? [query.type] : query.type
  if (!Array.isArray(typeNames) || typeNames.length === 0) invalid('Name at least one content type')
  const statuses: readonly EntryStatus[] =
    query.status === undefined
      ? WRITABLE
      : typeof query.status === 'string'
        ? [query.status]
        : query.status
  checkStatuses(statuses)

  const limit = query.limit ?? DEFAULT_LIMIT
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    invalid(`The limit must be 1 to ${MAX_LIMIT}`)
  }
  const offset = query.offset ?? 0
  if (!Number.isSafeInteger(offset) || offset < 0) invalid('The offset must be 0 or more')

  const orderBy = query.orderBy ?? 'date'
  if (orderBy !== 'tree' && !(orderBy in SORTS)) {
    invalid(`Cannot order entries by "${String(orderBy)}"`)
  }
  if (orderBy === 'tree' && typeNames.length !== 1) invalid('List one content type as a tree')
  // A plugin's own order, condition and search: SQL made with the sql tag, never text.
  const custom = query.sort
  const isSql = (value: unknown): value is SQL => is(value, SQL)
  if (custom !== undefined) {
    if (orderBy === 'tree') invalid('A tree has its own order')
    const { join } = custom
    if (!isSql(custom.by) || (join !== undefined && !(isSql(join.table) && isSql(join.on)))) {
      invalid('sort takes SQL made with the sql tag')
    }
  }
  if (query.where !== undefined && !isSql(query.where))
    invalid('where takes SQL made with the sql tag')
  if (query.searchAlso !== undefined && !isSql(query.searchAlso)) {
    invalid('searchAlso takes SQL made with the sql tag')
  }
  const ascending =
    (query.order ?? (custom || orderBy === 'title' || orderBy === 'position' ? 'asc' : 'desc')) ===
    'asc'
  const direction = ascending ? asc : desc

  const { authorId, parentId, search, after, before } = query
  if (query.ids !== undefined && !Array.isArray(query.ids)) invalid('ids must be a list')
  // The terms asked for, their descendants included; null when a taxonomy names no real term.
  const byTerms = wanted && entryTermsCondition(wanted)
  // The words, and what a plugin finds for them in its own tables as well.
  const words = search === undefined ? undefined : searchCondition(search)
  const found = words && query.searchAlso ? or(words, query.searchAlso) : words
  const ids = query.ids?.filter((id) => typeof id === 'string' && UUID.test(id))
  // Ids that can't exist match nothing, as a filter by a stale link would.
  const impossible =
    statuses.length === 0 ||
    (authorId !== undefined && !UUID.test(authorId)) ||
    (parentId !== undefined && parentId !== null && !UUID.test(parentId)) ||
    ids?.length === 0 ||
    wanted === null
  const where = impossible
    ? null
    : and(
        inArray(entries.type, [...typeNames]),
        // "Everything but the trash" said as that: what the lists' index is built on, so the
        // planner matches it whether or not it knows the statuses when it plans.
        WRITABLE.every((status) => statuses.includes(status)) && !statuses.includes('trash')
          ? ne(entries.status, 'trash')
          : inArray(entries.status, [...statuses]),
        authorId === undefined ? undefined : eq(entries.authorId, authorId),
        parentId === undefined
          ? undefined
          : parentId === null
            ? isNull(entries.parentId)
            : eq(entries.parentId, parentId),
        ids === undefined ? undefined : inArray(entries.id, ids),
        metaCondition(query.meta),
        byTerms ?? undefined,
        found,
        query.where,
        after === undefined ? undefined : gte(SORTS.date, dateBound(after, 'after')),
        before === undefined ? undefined : lt(SORTS.date, dateBound(before, 'before')),
      )!
  const sort = custom ? custom.by : orderBy === 'tree' ? SORTS.date : SORTS[orderBy]
  const count = query.count ?? 'exact'
  if (!['exact', 'capped', 'none'].includes(count)) invalid('Count entries exactly, capped or not')
  // Only types, statuses and an author narrow it: the totals a trigger keeps answer for it.
  const kept =
    parentId === undefined &&
    ids === undefined &&
    query.meta === undefined &&
    query.terms === undefined &&
    search === undefined &&
    query.where === undefined &&
    after === undefined &&
    before === undefined
  return {
    where,
    count,
    kept: kept ? { types: typeNames, statuses, authorId } : null,
    // Narrowed to what an index of its own finds: words, terms, custom fields.
    narrowed:
      search !== undefined ||
      query.terms !== undefined ||
      query.meta !== undefined ||
      query.where !== undefined,
    join: custom?.join,
    sort,
    direction,
    ascending,
    limit,
    offset,
    orderBy: [direction(sort), direction(entries.id)],
    tree: orderBy === 'tree' ? typeNames[0]! : null,
  }
}

/** `meta` @> the values: jsonb containment, which the GIN index answers. */
function metaCondition(values: EntryQuery['meta']): SQL | undefined {
  if (values === undefined) return undefined
  if (typeof values !== 'object' || values === null || Array.isArray(values)) {
    invalid('meta must be an object of custom field values')
  }
  return sql`cms_entries.meta @> ${JSON.stringify(values)}::jsonb`
}

/** A unique index refused the write, however the driver wraps the error. */
export function isUniqueViolation(error: unknown): boolean {
  for (let cause = error; cause instanceof Object; cause = (cause as { cause?: unknown }).cause) {
    if ((cause as { code?: unknown }).code === '23505') return true
  }
  return false
}

/** node-postgres returns `{ rows }`; PGlite does too, but typed loosely. */
function rowsOf(result: unknown): unknown[] {
  return (result as { rows?: unknown[] }).rows ?? []
}
