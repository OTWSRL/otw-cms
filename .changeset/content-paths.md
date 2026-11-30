---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
---

A content type and a taxonomy can say where their pages live: `paths: { single: '/product/:slug', archive: '/shop' }` on a type, `path: '/product-category/:slug'` on a taxonomy. Left out, the addresses come from the names as before, and a site's `routes` in cms.config.json still win.
