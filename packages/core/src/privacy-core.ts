import type {
  CapabilityName,
  MetaCapabilityName,
  PersonalDataExporter,
  PersonalDataGroup,
  User,
} from '@otwdesign/sdk'
import { ActionError } from '@otwdesign/sdk'
import { sql } from 'drizzle-orm'
import type { InternalAction } from './admin'
import { AuthError, type AuthService } from './auth'
import type { DatabaseContext } from './database'
import type { MediaService } from './media'
import type { PrivacyService } from './privacy'
import type { UsersService } from './users'

/** How many of a person's uploads an export reads at a time. */
const FILES_PER_PAGE = 100

const shown = (value: unknown): string =>
  value == null
    ? ''
    : typeof value === 'string'
      ? value
      : typeof value === 'boolean'
        ? value
          ? 'Yes'
          : 'No'
        : Array.isArray(value)
          ? value.map(shown).join(', ')
          : typeof value === 'object'
            ? JSON.stringify(value)
            : String(value)

/**
 * What core itself keeps about a person: their account, the fields plugins give users, and
 * the files they uploaded. Someone without an account has none of it.
 */
export function accountExporter(deps: {
  db: DatabaseContext
  users: UsersService
  media: MediaService
  roleLabel(role: string): string
}): PersonalDataExporter {
  return {
    label: 'Account',
    async export({ user }, page) {
      if (!user) return { groups: [], done: true }
      const groups: PersonalDataGroup[] = []
      if (page === 1) {
        const result = (await deps.db.current.execute(sql`
          SELECT created_at, email_verified_at FROM cms_users WHERE id = ${user.id}::uuid
        `)) as { rows?: { created_at: Date | string; email_verified_at: Date | string | null }[] }
        const row = result.rows?.[0]
        const date = (value: Date | string | null | undefined) =>
          value ? new Date(value).toISOString() : ''
        groups.push({
          label: 'Account',
          items: [
            {
              fields: [
                { name: 'Email address', value: user.email },
                { name: 'Name', value: user.name },
                { name: 'Role', value: deps.roleLabel(user.role) },
                { name: 'Registered', value: date(row?.created_at) },
                {
                  name: 'Email address confirmed',
                  value: date(row?.email_verified_at) || 'No',
                },
              ],
            },
          ],
        })
        const fields = deps.users.fields(user.role)
        if (fields.length > 0) {
          const meta: Record<string, unknown> = await deps.users.getMeta(user.id)
          groups.push({
            label: 'Profile fields',
            items: [
              {
                fields: fields.map((field) => ({
                  name: field.definition.label,
                  value: shown(meta[field.key]),
                })),
              },
            ],
          })
        }
      }
      const { items, total } = await deps.media.list({
        authorId: user.id,
        limit: FILES_PER_PAGE,
        offset: (page - 1) * FILES_PER_PAGE,
      })
      if (items.length > 0) {
        groups.push({
          label: 'Uploaded files',
          items: items.map((item) => ({
            label: item.title || item.filename,
            fields: [
              { name: 'Address', value: item.url },
              { name: 'Type', value: item.mimeType },
            ],
          })),
        })
      }
      return { groups, done: page * FILES_PER_PAGE >= total }
    },
  }
}

export const PERSONAL_DATA_PATH = '/admin/users/personal-data'

function field(form: FormData, name: string): string {
  const value = form.get(name)
  return typeof value === 'string' ? value : ''
}

const plural = (count: number, one: string, many: string) =>
  `${count.toLocaleString('en')} ${count === 1 ? one : many}`

/** Tools › Export and Erase Personal Data, as one screen's two forms. */
export function privacyActions(deps: {
  privacy: PrivacyService
  auth: AuthService
  can(user: User, capability: CapabilityName | MetaCapabilityName, ...args: unknown[]): boolean
  now?: () => Date
}): InternalAction[] {
  const { privacy, auth, can } = deps
  const person = async (form: FormData) => {
    const found = await privacy.personOf(field(form, 'email'))
    if (!found) throw new ActionError('Enter the person’s email address.')
    return found
  }

  return [
    {
      name: 'personal-data-export',
      capability: 'core.manage_personal_data',
      async handler({ form }) {
        const exported = await privacy.exportFor(await person(form))
        const day = (deps.now?.() ?? new Date()).toISOString().slice(0, 10)
        return {
          download: {
            // Without the address: a downloads folder is no place for whose file it is.
            filename: `personal-data-${day}.json`,
            contentType: 'application/json; charset=utf-8',
            body: `${JSON.stringify(exported, null, 2)}\n`,
          },
        }
      },
    },
    {
      name: 'personal-data-erase',
      capability: 'core.manage_personal_data',
      async handler({ form, user }) {
        const by = user!
        const whose = await person(form)
        if (field(form, 'confirm') !== 'yes') {
          throw new ActionError('Tick the box to confirm: erasing can’t be undone.')
        }
        // Asked before anything is erased: half an erasure helps nobody.
        const alsoAccount = field(form, 'account') === 'delete' && whose.user !== null
        if (alsoAccount) {
          if (whose.user!.id === by.id) throw new ActionError('You can’t delete your own account.')
          if (!can(by, 'core.delete_user', whose.user)) {
            throw new ActionError(`You can’t delete ${whose.email}’s account. Nothing was erased.`)
          }
        }
        const report = await privacy.eraseFor(whose)
        const removed = report.parts.reduce((sum, part) => sum + part.removed, 0)
        const retained = report.parts.reduce((sum, part) => sum + part.retained, 0)
        const said = [`Erased ${plural(removed, 'item', 'items')} about ${whose.email}.`]
        if (retained > 0) {
          const why = [...new Set(report.parts.flatMap((part) => part.messages))].slice(0, 5)
          said.push(`${plural(retained, 'item was', 'items were')} kept.`, ...why)
        }
        if (report.failed.length > 0) {
          said.push(
            `These could not be erased, and may still hold their data: ${report.failed
              .map((part) => part.label)
              .join(', ')}. See the server log.`,
          )
        }
        if (alsoAccount) {
          try {
            await auth.acting(by).deleteUsers([whose.user!.id])
            said.push('Their account was deleted.')
          } catch (error) {
            if (!(error instanceof AuthError)) throw error
            said.push(`Their account was not deleted: ${error.message}`)
          }
        } else if (whose.user) {
          said.push('Their account is still there: delete it from Users.')
        }
        return { redirect: PERSONAL_DATA_PATH, notice: said.join(' ') }
      },
    },
  ]
}
