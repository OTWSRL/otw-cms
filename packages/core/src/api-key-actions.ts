import type { CapabilityName, MetaCapabilityName, User } from '@otwdesign/sdk'
import { ActionError } from '@otwdesign/sdk'
import type { InternalAction } from './admin'
import { ApiKeyError, type ApiKeyService } from './api-keys'
import type { UsersService } from './users'

export const API_KEYS_PATH = '/admin/users/api-keys'

function field(form: FormData, name: string): string {
  const value = form.get(name)
  return typeof value === 'string' ? value : ''
}

async function asActionError<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof ApiKeyError) throw new ActionError(error.message)
    throw error
  }
}

/** A file's name from a key's: its letters and digits, so it's a name on any disk. */
const fileName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'key'

/** Users › API Keys: making a key, which is handed over once as a file, and ending one. */
export function apiKeyActions(deps: {
  apiKeys: ApiKeyService
  users: UsersService
  can(user: User, capability: CapabilityName | MetaCapabilityName, ...args: unknown[]): boolean
}): InternalAction[] {
  const { apiKeys, users, can } = deps

  return [
    {
      name: 'api-key-create',
      capability: 'core.manage_api_keys',
      // A name, a few scopes and addresses: never more than a small form.
      maxForm: { bytes: 16 * 1024, message: 'That is more than this form takes.' },
      async handler({ form, user }) {
        const by = user!
        const day = field(form, 'expires')
        if (day !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
          throw new ActionError('Choose the day the key stops working, or leave it empty.')
        }
        const { key, record } = await asActionError(() =>
          apiKeys.create(by, {
            name: field(form, 'name'),
            scopes: form.getAll('scopes').filter((scope) => typeof scope === 'string'),
            // Through the day named, wherever the site's clock is.
            expiresAt: day === '' ? null : new Date(`${day}T23:59:59.999Z`),
            allowedAddresses: field(form, 'addresses').split(/[\s,]+/),
          }),
        )
        const lines = [
          `API key: ${record.name}`,
          '',
          key,
          '',
          'This is the only copy: the site keeps a hash of it, not the key. Keep it somewhere',
          'safe, as you would a password. If it is lost or seen by someone else, revoke it in',
          'Users › API Keys and make another.',
          '',
          'Send it with each request, in a header and never in an address:',
          `  Authorization: Bearer ${key}`,
          '',
          `May do: ${record.scopes.join(', ')}`,
          `Works until: ${record.expiresAt ? record.expiresAt.toISOString().slice(0, 10) : 'it is revoked'}`,
          ...(record.allowedAddresses.length > 0
            ? [`Only from: ${record.allowedAddresses.join(', ')}`]
            : []),
          '',
        ]
        return {
          // As a file, so the key is never in an address, a page or the browser's history.
          download: {
            filename: `api-key-${fileName(record.name)}.txt`,
            contentType: 'text/plain; charset=utf-8',
            body: lines.join('\n'),
          },
        }
      },
    },
    {
      name: 'api-key-revoke',
      capability: 'core.manage_api_keys',
      async handler({ form, user }) {
        const by = user!
        const ownerId = field(form, 'owner') || by.id
        if (ownerId !== by.id) {
          // Someone else's key: theirs to end only for whoever may change their account.
          const owner = await users.get(ownerId)
          if (!owner || !can(by, 'core.edit_user', owner)) {
            throw new ActionError('That key isn’t yours to revoke.')
          }
        }
        if (!(await apiKeys.revoke(ownerId, field(form, 'key')))) {
          throw new ActionError('That key was already revoked, or is gone.')
        }
        return { redirect: API_KEYS_PATH, notice: 'Key revoked. It stopped working at once.' }
      },
    },
  ]
}
