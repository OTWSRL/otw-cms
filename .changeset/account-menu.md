---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
'@otwdesign/next': minor
'create-otw-cms': minor
---

A menu for the account's pages. A plugin lists one of its pages in it with `account: { label, order }` on the page route (a customer's orders, a student's courses); the account's own page shows the menu once any plugin has, and a plugin's page shows the same one with `context.accountMenu()`, itself marked. A site's account template gets it as `props.menu`. Being in the menu doesn't guard a page: it still calls `context.requireUser()`. New sites' stylesheet styles the menu (`.account-menu`).
