import { ButtonLink, Notice, SubmitButton } from '@otwdesign/admin-ui'
import { AdminLink } from '../admin-link'
import { AdminScreen } from '../screen'
import type { ScreenContext } from './context'

/** As many as a page of the list selects, and as the service deletes at once. */
const MOST = 100
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * users.php?action=delete: who is about to be deleted, and what becomes of what they wrote.
 * Nothing is deleted by opening it; the button posts to `users-delete`.
 */
export async function UsersDeleteScreen({ kernel, user: me, searchParams }: ScreenContext) {
  const asked = [searchParams.users ?? []].flat().filter((id) => UUID.test(id))
  const ids = [...new Set(asked)].slice(0, MOST)
  const found = await kernel.auth.getUsers(ids)
  const deletable = found.filter((each) => kernel.can(me, 'core.delete_user', each))
  const kept = found.filter((each) => !deletable.includes(each))
  const hasContent = await kernel.auth.hasContent(deletable.map((each) => each.id))
  const many = deletable.length > 1
  const name = (each: { name: string; email: string }) =>
    each.name ? `${each.name} (${each.email})` : each.email

  return (
    <AdminScreen
      title={many ? 'Delete Users' : 'Delete User'}
      flash={kernel.readFlash(searchParams.flash)}
    >
      {kept.length > 0 && (
        <Notice type="warning" inline>
          <p>
            {kept.some((each) => each.id === me.id) && 'You can’t delete your own account. '}
            {kept.some((each) => each.id !== me.id) &&
              'Users whose role allows more than yours aren’t yours to delete. '}
            Not deleted: {kept.map(name).join(', ')}.
          </p>
        </Notice>
      )}
      {deletable.length === 0 ? (
        <>
          <p>There are no users to delete.</p>
          <p>
            <AdminLink href="/admin/users">← Back to Users</AdminLink>
          </p>
        </>
      ) : (
        <form method="post" action={kernel.actionUrl('core', 'users-delete')}>
          <p>
            {many
              ? 'You have chosen these users for deletion:'
              : 'You have chosen this user for deletion:'}
          </p>
          <ul className="ul-disc">
            {deletable.map((each) => (
              <li key={each.id}>
                <input type="hidden" name="users" value={each.id} />
                {name(each)}
              </li>
            ))}
          </ul>
          <p>
            {many ? 'Their accounts go' : 'The account goes'} for good, with{' '}
            {many ? 'their' : 'its'} sessions and profile fields. This can’t be undone.
          </p>
          {hasContent && (
            <fieldset>
              <legend>
                What should be done with the content {many ? 'these users own' : 'this user owns'}?
              </legend>
              <p>
                <label>
                  <input type="radio" name="content" value="keep" defaultChecked /> Keep it, with no
                  author
                </label>
              </p>
              <p>
                <label>
                  <input type="radio" name="content" value="reassign" /> Attribute it to
                </label>{' '}
                <label className="screen-reader-text" htmlFor="reassign-to">
                  The email address of the user to attribute it to
                </label>
                <input
                  type="email"
                  id="reassign-to"
                  name="reassign_to"
                  className="regular-text"
                  defaultValue={me.email}
                  autoComplete="off"
                />
              </p>
            </fieldset>
          )}
          <p className="submit">
            <SubmitButton>Confirm Deletion</SubmitButton>{' '}
            <ButtonLink href="/admin/users">Cancel</ButtonLink>
          </p>
        </form>
      )}
    </AdminScreen>
  )
}
