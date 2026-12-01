---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
---

Sign-ups and lookups for plugins. `cms.users.register({ email, name }, origin)` signs someone up as the site's own form does (an account with no password, and a link emailed to set one, which proves the address), for a plugin that offers it elsewhere, such as a tick-box at checkout; it answers the same whether or not the address has an account, and `false` when no email went. `cms.users.canRegister()` says whether the site takes sign-ups now, and `cms.users.findByEmail(email)` finds an account by its address.
