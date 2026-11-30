---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
'@otwdesign/admin-ui': minor
'@otwdesign/next': minor
'@otwdesign/cli': minor
'@otwdesign/testing': minor
'create-otw-cms': minor
---

Content lists, archives and saves cost the same on a site with a million entries as on one with
a thousand.

Measured with the new `pnpm bench:content` (PostgreSQL 17 in Docker, 1,000,000 posts in 2,000
categories by 40 authors; medians of five runs, before → after):

| What                                         | 1,500 entries | 1,000,000 entries |
| -------------------------------------------- | ------------- | ----------------- |
| Admin list, All, page 1                      | 2.4 → 1.0 ms  | 1,153 → 1.0 ms    |
| The same, with everything the screen loads   | 35 → 27 ms    | 2,950 → 26 ms     |
| Admin list by title                          | 2.1 → 0.9 ms  | 1,301 → 0.9 ms    |
| Public archive, page 1                       | 1.4 → 0.7 ms  | 966 → 0.7 ms      |
| Public category archive, page 1              | 0.7 → 0.7 ms  | 3.1 → 3.1 ms      |
| Categories for a checklist or filter (1,000) | 26 → 23 ms    | 1,593 → 23 ms     |
| Saving a new published post                  | 4.6 → 5.2 ms  | 476 → 5.3 ms      |
| Search for a word an eighth of titles have   | 0.9 → 1.1 ms  | 267 → 174 ms      |
| Search for a rare word                       | 0.6 → 0.7 ms  | 0.8 → 0.9 ms      |

What changed:

- **Lists no longer count by reading every match.** A list's total is read from the totals a
  trigger already keeps whenever only types, statuses and an author narrow it. `EntryQuery` gains
  `count`: `'exact'` (the default, as before), `'capped'` (stops at `ENTRY_COUNT_CAP` + 1, which
  says "more than 10,000") and `'none'`.
- **Migration `0020_content_at_scale`** adds an index for lists newest first across every status
  but the trash, one for lists by title, and one for emptying the trash, and rebuilds the unique
  slug index so the search for a free slug reads only the slugs that start the same. On a table
  of a million entries each takes about half a second.
- **A category's descendants are found before the query, from a tree kept in memory**, so the
  planner knows how many entries the terms have. The tree is forgotten the moment a term changes
  on this server and read again after thirty seconds, or at once for a term it doesn't know.
- **Term lists can leave their counts out** (`TermQuery.counts: false`): the checklists and
  dropdowns that don't show them no longer count each term's entries.
- **Searches, term filters and custom-field filters read their matches first**, then sort, in one
  statement, so the new index can't tempt the database into walking every entry for them.

What you may notice:

- A public archive ends at its 10,000 newest entries: a page number past that shows no entries.
  Older ones are reached by their own addresses, a search or a narrower archive.
- The admin's lists say "More than 10,000 items" for a search or filter that matches more, and
  page through the first 10,000.
- On several servers, a category moved under another parent shows in its old parent's archive on
  the other servers for up to thirty seconds.
- `TableNav` takes `more` for a count that stopped at its cap.

Still as slow as its matches are many: a list halfway through a million entries (200 ms; ask for
a narrower list), a category with tens of thousands of entries (about 150 ms), and a save whose
slug hundreds of thousands of others start with.
