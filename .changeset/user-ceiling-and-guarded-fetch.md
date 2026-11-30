---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
'@otwdesign/admin-ui': minor
'@otwdesign/next': minor
'@otwdesign/cli': minor
'@otwdesign/testing': minor
'create-otw-cms': minor
---

Managing users is never a way up, and webhooks stay off the site's own network.

**A ceiling on managing users.** Until now every user screen asked for `core.manage_users` and
nothing else, so a role a plugin gave it to (a shop manager) could make itself an administrator,
add one, or change an administrator's address and send a reset link. Now:

- A user gives a role only if their own allows everything it does, and edits, sends a reset link
  to, signs out or re-roles another user only on the same test. Administrators cover every role.
  A role whose plugin is inactive is covered by administrators alone.
- Nobody changes their own role, administrators included: ask another administrator.
- The auth service holds it for whoever calls it (`kernel.auth.acting(user)`), on the roles both
  users have in the database at that moment, with their rows locked. Edit User's name, address,
  role and fields now save together or not at all, and the note to the old address goes out once
  they are.
- Add User, Edit User and "Change role to…" offer only the roles the viewer may give
  (`kernel.rolesToGive()`); a user above the viewer is listed but doesn't open.
- Two meta capabilities ask the same question and can be narrowed with
  `cms.auth.extendCapability()`: `core.edit_user` (target) and `core.promote_user` (target or
  null, role). A plugin that changes a user for someone else checks `core.edit_user`.

Only administrators hold `core.manage_users` unless a plugin grants it, so on a site without such
a plugin the one change you can meet is the second point.

**Webhooks and `cms.http.safeFetch()` refuse private addresses.** A delivery address that leads to
this machine or a private network (loopback, private and link-local ranges, a cloud's metadata
service, carrier-grade NAT, and their IPv6 forms, IPv4-in-IPv6 included) is refused when the
webhook is saved and again at delivery, on the address the connection goes to: the name is looked
up once and the connection is pinned to what was checked. A refused delivery is recorded as
"Refused: the address is on a private network" and isn't retried.

- `cms.http.safeFetch(url, init)` gives plugins the same guard for any address a person typed or
  another system sent. It follows no redirect, speaks only http and https, and stops reading an
  answer past `maxBytes` (1 MB unless said).
- `CMS_ALLOW_PRIVATE_ADDRESSES=1` lets a deploy reach its own network: development, an intranet.
- Tests: a kernel booted by `@otwdesign/testing` never asks the real resolver; every name leads
  somewhere public unless the test's `lookup` says where.

A site that delivers webhooks to an address on its own network must set
`CMS_ALLOW_PRIVATE_ADDRESSES=1`, or those deliveries stop.
