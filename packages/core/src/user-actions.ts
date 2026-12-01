import type { CapabilityName, MetaCapabilityName, User } from '@otwdesign/sdk'
import { ActionError, ContentError, ForbiddenError } from '@otwdesign/sdk'
import type { InternalAction } from './admin'
import { metaChanges } from './account-actions'
import type { AccountService } from './accounts'
import { AuthError, type AuthService } from './auth'
import type { UsersService } from './users'

export const PROFILE_PATH = '/admin/profile'
const USERS_PATH = '/admin/users'

function field(form: FormData, name: string): string {
  const value = form.get(name)
  return typeof value === 'string' ? value : ''
}

async function asActionError<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof AuthError || error instanceof ContentError) {
      throw new ActionError(error.message)
    }
    throw error
  }
}

export interface UserActionDependencies {
  auth: AuthService
  accounts: AccountService
  users: UsersService
  /** A capability check, meta capabilities and their arguments included. */
  can(user: User, capability: CapabilityName | MetaCapabilityName, ...args: unknown[]): boolean
}

/**
 * profile.php and user-edit.php: one's own name and fields, and an administrator's changes to
 * someone else's: name, address, role, fields, a reset link, and ending their sessions.
 */
export function userActions(deps: UserActionDependencies): InternalAction[] {
  const { auth, accounts, users, can } = deps

  /** The fields the form showed, for the role, each needing its own capability if it has one. */
  const shownFields = (form: FormData, role: string, editor: User) => {
    const shown = new Set(form.getAll('userFields').filter((key) => typeof key === 'string'))
    const fields = users.fields(role).filter((meta) => shown.has(meta.key))
    for (const meta of fields) {
      const capability = meta.definition.capability
      if (capability && !can(editor, capability)) throw new ForbiddenError()
    }
    return fields
  }

  /**
   * Runs `change` on the user the form names, for `by`. `core.edit_user` is asked first, with
   * whatever a plugin narrowed it to, and refuses as any missing capability does: the screen
   * that posts here doesn't open for them either. The auth service then holds the ceiling on the
   * roles both have at that moment, with their rows locked.
   */
  const changing = async <T>(form: FormData, by: User, change: (subject: User) => Promise<T>) => {
    const shown = await users.get(field(form, 'user'))
    if (!shown) throw new ActionError('That user no longer exists.')
    if (!can(by, 'core.edit_user', shown)) throw new ForbiddenError()
    return asActionError(() => auth.acting(by).change(shown.id, change))
  }

  return [
    {
      name: 'profile-save',
      capability: 'core.access_admin',
      async handler({ form, user }) {
        const me = user!
        const fields = shownFields(form, me.role, me)
        await asActionError(async () => {
          await accounts.changeName(me, field(form, 'name'))
          if (fields.length > 0) await users.updateMeta(me.id, metaChanges(fields, form))
        })
        return { redirect: PROFILE_PATH, notice: 'Profile updated.' }
      },
    },
    {
      // WordPress's "Log Out Everywhere Else".
      name: 'profile-sessions',
      capability: 'core.access_admin',
      async handler({ user, sessionToken }) {
        await auth.signOutEverywhere(user!.id, sessionToken)
        return { redirect: PROFILE_PATH, notice: 'You are now logged out everywhere else.' }
      },
    },
    {
      name: 'user-save',
      capability: 'core.manage_users',
      async handler({ form, user }) {
        const by = user!
        // One transaction: the name, address, role and fields are saved together or not at all,
        // and the note to the old address goes out once they are.
        const subject = await changing(form, by, async (subject) => {
          const role = field(form, 'role') || subject.role
          const fields = shownFields(form, role, by)
          if (role !== subject.role && !can(by, 'core.promote_user', subject, role)) {
            throw new ActionError(
              subject.id === by.id
                ? 'You can’t change your own role.'
                : 'You can’t give a role that allows more than your own.',
            )
          }
          await accounts.changeName(subject, field(form, 'name'))
          await accounts.setEmail(subject, field(form, 'email'))
          if (role !== subject.role) await auth.acting(by).setRoles([subject.id], role)
          if (fields.length > 0) await users.updateMeta(subject.id, metaChanges(fields, form))
          return subject
        })
        return { redirect: `/admin/users/${subject.id}`, notice: 'User updated.' }
      },
    },
    {
      // user-edit.php's "Send Reset Link".
      name: 'user-send-reset',
      capability: 'core.manage_users',
      async handler({ form, origin, user }) {
        // Checked, then sent outside the transaction: the link goes to the address the user has,
        // whoever asked, so nothing is gained if their role moves in between.
        const subject = await changing(form, user!, async (subject) => subject)
        await asActionError(() => accounts.requestPasswordReset(subject.email, origin))
        return {
          redirect: `/admin/users/${subject.id}`,
          notice: `A link to set a new password is on its way to ${subject.email}, unless it had three in the last hour.`,
        }
      },
    },
    {
      // user-edit.php's "Log Out Everywhere".
      name: 'user-sessions',
      capability: 'core.manage_users',
      async handler({ form, user }) {
        const subject = await changing(form, user!, async (subject) => {
          await auth.signOutEverywhere(subject.id)
          return subject
        })
        return {
          redirect: `/admin/users/${subject.id}`,
          notice: `${subject.name || subject.email} is now logged out everywhere.`,
        }
      },
    },
    {
      // users.php's Delete, from its confirmation screen.
      name: 'users-delete',
      capability: 'core.manage_users',
      async handler({ form, user }) {
        const by = user!
        const ids = [...new Set(form.getAll('users'))].filter(
          (value): value is string => typeof value === 'string',
        )
        if (ids.length === 0) throw new ActionError('Select the users to delete.')
        // A plugin's narrowing is asked first; the service holds the ceiling whatever it says.
        for (const target of await auth.getUsers(ids)) {
          if (target.id === by.id) throw new ActionError('You can’t delete your own account.')
          if (!can(by, 'core.delete_user', target)) {
            throw new ActionError(`You can’t delete ${target.email}.`)
          }
        }
        let reassignTo: string | null = null
        if (field(form, 'content') === 'reassign') {
          const heir = await users.findByEmail(field(form, 'reassign_to'))
          if (!heir) {
            throw new ActionError('No user has that email address. Their content was not moved.')
          }
          reassignTo = heir.id
        }
        const deleted = await asActionError(() => auth.acting(by).deleteUsers(ids, { reassignTo }))
        return {
          redirect: USERS_PATH,
          notice: deleted.length === 1 ? 'User deleted.' : `${deleted.length} users deleted.`,
        }
      },
    },
  ]
}
