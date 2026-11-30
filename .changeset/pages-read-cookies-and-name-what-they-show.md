---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
'@otwdesign/admin-ui': minor
'@otwdesign/next': minor
'@otwdesign/cli': minor
'@otwdesign/testing': minor
'create-otw-cms': minor
---

A plugin's page reads the request's cookies, names what it shows, and gets the message a form
left for it.

A page route's `load` context gains:

- **`cookies.get(name)`**: the request's cookies, to read, such as a cart's token. A page can't set
  one; an API route or a form's action does.
- **`tag(...tags)`**: names what the page shows (`shop.product:42`), each starting with the
  plugin's id, so a page cache forgets the page when one of those things changes and only then.
  **`personal()`** says the page is its visitor's own and must never be kept for another.
- **`flash`**: the one-time message a form's action left (`?flash=`, signed by this site), or `null`.
- **`origin`**: the site's address as this visitor reached it, Settings › General's when set.

The request is looked at only once a plugin's page matches, so other paths cost what they did.
`PageProps`, what a page's component receives, is unchanged.

Content pages name what they show too: `entry:<id>` for an entry's own page, `type:<name>` for a
list of a type's entries, `term:<id>` for a term's archive.

For a proxy that keeps pages, `@otwdesign/next/proxy` gains `expectPageFacts(id)`,
`takePageFacts(id)` and `PAGE_FACTS_HEADER`: the proxy sends its own request for a page under a
random id and reads back the page's tags and whether it's personal. Only ids a proxy registered
are filled in, so a visitor who sends the header fills nothing, and a site with no such proxy
never looks at the request for it.
