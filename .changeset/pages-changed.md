---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
---

`cms.routes.changed(...tags)`: a plugin that keeps what its pages show in tables of its own says when it changes, and a page cache forgets the pages that named those tags with `tag()`. It is heard after the change is committed (the `pages.changed` action), and never for a change that was undone.
