import type {
  ErasureResult,
  Logger,
  Person,
  PersonalDataEraser,
  PersonalDataExporter,
  PersonalDataGroup,
  User,
} from '@otwdesign/sdk'

/*
 * What the site keeps about a person: every plugin says what it keeps and how it erases it,
 * and an administrator exports or erases one person's data by their email address, as
 * WordPress's Export and Erase Personal Data do. A person needn't have an account: a shop
 * keeps a guest's orders by the address they gave.
 */

const NAME = /^[a-z][a-z0-9_-]{0,49}$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** A part that still isn't done after this many pages is stopped: it would never end. */
export const MAX_PAGES = 1000
/** The longest a value is exported at: a detail of a person, never a document. */
const MAX_VALUE = 10_000
const MAX_MESSAGES = 20

interface Registered<T> {
  id: string
  pluginId: string
  part: T
}

function register<T extends { label: string }>(
  parts: Map<string, Registered<T>>,
  kind: string,
  run: 'export' | 'erase',
  pluginId: string,
  name: string,
  part: T,
): void {
  const fail = (problem: string): never => {
    throw new Error(`Personal data ${kind} "${name}" from "${pluginId}" ${problem}`)
  }
  if (typeof name !== 'string' || !NAME.test(name)) {
    fail('needs a name of lower-case letters, digits, "_" and "-", such as "orders"')
  }
  const id = `${pluginId}.${name}`
  if (parts.has(id)) fail('is already registered')
  if (!part || typeof part.label !== 'string' || part.label.trim() === '') fail('needs a label')
  if (typeof (part as Record<string, unknown>)[run] !== 'function') fail(`needs ${run}()`)
  parts.set(id, { id, pluginId, part })
}

/** The exporters and erasers plugins register in `setup()`. */
export class PrivacyStore {
  readonly #exporters = new Map<string, Registered<PersonalDataExporter>>()
  readonly #erasers = new Map<string, Registered<PersonalDataEraser>>()
  readonly #assertOpen: (what: string) => void

  constructor(assertOpen: (what: string) => void) {
    this.#assertOpen = assertOpen
  }

  exporter(pluginId: string, name: string, exporter: PersonalDataExporter): void {
    this.#assertOpen(`personal data exporter "${name}"`)
    register(this.#exporters, 'exporter', 'export', pluginId, name, exporter)
  }

  eraser(pluginId: string, name: string, eraser: PersonalDataEraser): void {
    this.#assertOpen(`personal data eraser "${name}"`)
    register(this.#erasers, 'eraser', 'erase', pluginId, name, eraser)
  }

  exporters(): Registered<PersonalDataExporter>[] {
    return [...this.#exporters.values()]
  }

  erasers(): Registered<PersonalDataEraser>[] {
    return [...this.#erasers.values()]
  }
}

/** One plugin's part of an export. */
export interface ExportedPart {
  /** The exporter, such as `shop.orders`. */
  id: string
  label: string
  groups: PersonalDataGroup[]
}

/** Everything the site keeps about a person, as the file an administrator downloads holds it. */
export interface PersonalExport {
  email: string
  /** Whether an account has the address. */
  account: boolean
  exportedAt: string
  parts: ExportedPart[]
  /** The parts that couldn't be read: the export is incomplete without them. */
  failed: { id: string; label: string }[]
}

/** What one eraser did. */
export interface ErasedPart {
  id: string
  label: string
  removed: number
  retained: number
  messages: string[]
}

export interface ErasureReport {
  email: string
  parts: ErasedPart[]
  /** The parts that failed: what they keep may still be there. */
  failed: { id: string; label: string }[]
}

const text = (value: unknown): string =>
  (typeof value === 'string' ? value : value == null ? '' : String(value)).slice(0, MAX_VALUE)

/** A plugin's groups as an export may carry them: labelled, and every value text. */
function cleanGroups(groups: unknown): PersonalDataGroup[] {
  if (!Array.isArray(groups)) return []
  return groups.flatMap((group: PersonalDataGroup | null): PersonalDataGroup[] => {
    if (!group || typeof group.label !== 'string' || !Array.isArray(group.items)) return []
    const items = group.items.flatMap((item) => {
      if (!item || !Array.isArray(item.fields)) return []
      const fields = item.fields.flatMap((field) =>
        field && typeof field.name === 'string'
          ? [{ name: text(field.name), value: text(field.value) }]
          : [],
      )
      if (fields.length === 0) return []
      return [typeof item.label === 'string' ? { label: text(item.label), fields } : { fields }]
    })
    return items.length > 0 ? [{ label: text(group.label), items }] : []
  })
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0

export interface PrivacyServiceOptions {
  store: PrivacyStore
  findByEmail(email: string): Promise<User | null>
  logger: Logger
  now?: () => Date
}

export function createPrivacyService(options: PrivacyServiceOptions) {
  const { store, logger } = options
  const now = options.now ?? (() => new Date())

  /** Whose data: the address as accounts keep theirs, and the account that has it. */
  const personOf = async (email: unknown): Promise<Person | null> => {
    if (typeof email !== 'string') return null
    const clean = email.trim().toLowerCase()
    if (clean.length > 254 || !EMAIL.test(clean)) return null
    return { email: clean, user: await options.findByEmail(clean) }
  }

  return {
    personOf,
    /** Whose parts an export and an erasure are made of, for the screen to say. */
    parts: () => ({
      exporters: store.exporters().map(({ id, part }) => ({ id, label: part.label })),
      erasers: store.erasers().map(({ id, part }) => ({ id, label: part.label })),
    }),

    /** Every part's data about the person. A part that fails is named, and the rest go on. */
    async exportFor(person: Person): Promise<PersonalExport> {
      const parts: ExportedPart[] = []
      const failed: PersonalExport['failed'] = []
      for (const { id, pluginId, part } of store.exporters()) {
        const groups = new Map<string, PersonalDataGroup>()
        try {
          for (let page = 1; ; page++) {
            if (page > MAX_PAGES) throw new Error(`still not done after ${MAX_PAGES} pages`)
            const result = await part.export(person, page)
            for (const group of cleanGroups(result?.groups)) {
              // A group comes a page at a time: the pages are one group in the file.
              const known = groups.get(group.label)
              if (known) known.items.push(...group.items)
              else groups.set(group.label, group)
            }
            if (result?.done !== false) break
          }
          if (groups.size > 0) parts.push({ id, label: part.label, groups: [...groups.values()] })
        } catch (error) {
          logger.error('A personal data exporter failed', { exporter: id, plugin: pluginId, error })
          failed.push({ id, label: part.label })
        }
      }
      return {
        email: person.email,
        account: person.user !== null,
        exportedAt: now().toISOString(),
        parts,
        failed,
      }
    },

    /** Every part erases what it keeps about the person. A part that fails is named. */
    async eraseFor(person: Person): Promise<ErasureReport> {
      const parts: ErasedPart[] = []
      const failed: ErasureReport['failed'] = []
      for (const { id, pluginId, part } of store.erasers()) {
        const done: ErasedPart = { id, label: part.label, removed: 0, retained: 0, messages: [] }
        try {
          for (let page = 1; ; page++) {
            if (page > MAX_PAGES) throw new Error(`still not done after ${MAX_PAGES} pages`)
            const result: ErasureResult | undefined = await part.erase(person, page)
            done.removed += count(result?.removed)
            done.retained += count(result?.retained)
            for (const message of Array.isArray(result?.messages) ? result.messages : []) {
              const said = text(message).slice(0, 500)
              if (said && !done.messages.includes(said) && done.messages.length < MAX_MESSAGES) {
                done.messages.push(said)
              }
            }
            if (result?.done !== false) break
          }
          parts.push(done)
        } catch (error) {
          logger.error('A personal data eraser failed', { eraser: id, plugin: pluginId, error })
          // What it erased before failing is erased all the same.
          if (done.removed > 0 || done.retained > 0) parts.push(done)
          failed.push({ id, label: part.label })
        }
      }
      return { email: person.email, parts, failed }
    },
  }
}

export type PrivacyService = ReturnType<typeof createPrivacyService>
