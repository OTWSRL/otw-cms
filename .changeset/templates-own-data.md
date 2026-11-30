---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
'@otwdesign/next': minor
---

A content template can read for itself and say more about its page. `load` reads what the page shows from the plugin's own tables, once for a request, and hands it to the rest as `data`; `metadata` adds to the page's head (structured data, a picture for sharing, a title of its own) over the entry's own title and address; `tags` names what else the page shows, for `cms.routes.changed()`. An archive's or a term's template with `list: false` lists for itself, and the CMS reads no entries for the page. Templates also receive the address's `searchParams`, and an archive its own `path`. A site's own template for the same page replaces the component only and gets the same `data`.
