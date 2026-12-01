---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
---

Forms on a site's pages can post to a plugin: `cms.routes.action({ name, handler })`, posted to `cms.routes.actionUrl(name)`. It works for signed-out visitors and without a script: add to cart, a contact form, a vote. Before the handler runs the CMS checks that the post comes from the site's own pages, that it is a form, and reads no more of it than the action takes (64 kB unless it says, 1 MB at most). The handler returns where to go next, a message the next page reads as `context.flash`, and cookies to set; `ActionError` sends the visitor back with a message.
