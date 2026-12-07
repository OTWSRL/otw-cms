---
'@otwdesign/core': patch
---

An entry found by its slug, which is how every post's, page's and product's own page starts,
uses the slugs' index in full. The lookup asked for "no parent" as `parent_id IS NULL`, which
reads the right rows but leaves the index's middle column open, so the database walked every
slug the type has: 47 ms for one product among a million, and 40 ms of a 44 ms page. Asked the
way the index is written, as the check for a free slug already was, it is 0.07 ms and the page
3.6 ms. The content benchmark (`pnpm bench:content`) now times this lookup.
