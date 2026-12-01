---
'@otwdesign/core': minor
'@otwdesign/sdk': minor
'@otwdesign/next': minor
'@otwdesign/cli': minor
---

A sitemap and a robots.txt, on every site. `/sitemap.xml` is an index of files under
`/sitemaps/`: the home page and the type archives, each type's published entries at their
addresses with when they last changed, and the terms of taxonomies with pages that have
something published filed under them. A type's entries are cut into files of about ten
thousand by id, so a file costs the same on a site with a million entries as on one with a
thousand. `/robots.txt` keeps crawlers out of `/admin` and `/api/`, and names the sitemap.

`cms generate` writes the three route files on the next build. A site with its own
`app/sitemap.ts`, `app/robots.ts`, or the files themselves in `app` or `public`, keeps its
own, and the CMS's aren't written.

Plugins add pages of their own with the new `sitemap.pages` filter (a shop's `/shop`), and
take entries out with `sitemap.entries`:

```ts
cms.hooks.addFilter('sitemap.entries', (entries, { type }) =>
  type === 'shop.product' ? entries.filter((entry) => !hidden.has(entry.id)) : entries,
)
```
