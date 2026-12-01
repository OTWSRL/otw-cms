---
'@otwdesign/core': minor
'@otwdesign/sdk': minor
'@otwdesign/next': minor
---

Users can be deleted. **Users** has a Delete link on each row and a Delete button for the
ticked ones, and **Edit User** a Delete User link; each opens a screen that names who is about
to go and, when they own entries or files, asks what becomes of them: kept with no author, or
attributed to the user whose email address you give. The account goes for good with its
sessions and profile fields.

Nobody deletes their own account, a user whose role allows more than theirs, or the last
administrator; up to a hundred go at once, all or none. It needs `core.manage_users`, and the
new meta capability `core.delete_user`, which a plugin narrows to keep accounts it can't lose
yet.

Plugins hear of it through two new actions, both in the delete's transaction:
`user.deleting`, with the account still there, and `user.deleted`. Rows of a plugin's that
refer to the account go, or lose it, by their own `ON DELETE` rule.
