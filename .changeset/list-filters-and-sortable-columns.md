---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
'@otwdesign/admin-ui': minor
'@otwdesign/next': minor
'@otwdesign/cli': minor
'@otwdesign/testing': minor
'create-otw-cms': minor
---

A plugin sorts, narrows and searches a content type's list by its own data.

For a plugin that keeps something about entries in tables of its own, as a shop keeps a product's
price, SKU and stock:

- **`EntryQuery.sort`** orders a list by the plugin's value for each entry
  (`{ by: sql`sp.price`, join: { table: sql`shop_products AS sp`, on: sql`sp.entry_id = cms_entries.id` } }`),
  **`where`** narrows it by a condition of the plugin's, and **`searchAlso`** finds entries beside
  those the search's words are in. Each takes SQL made with Drizzle's `sql` tag; text is refused.
- **A column's `sort`** makes its heading on the list screen sort by that value, as WordPress's
  sortable columns do.
- **`cms.admin.listFilter(types, { name, label, options, where })`** adds a dropdown above the
  list. A value that isn't one of its choices narrows nothing.
- **`cms.admin.listSearch(types, { name, find })`** makes the list's search box find by the
  plugin's data as well: a product by its SKU.

A list with none of these is asked for exactly as before.
