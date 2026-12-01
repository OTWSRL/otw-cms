---
'@otwdesign/core': minor
'@otwdesign/sdk': minor
'@otwdesign/next': minor
---

Personal data: export and erase. **Users › Personal Data** gives an administrator everything
the site keeps about one person, found by their email address, as a JSON file; and erases it.
The person needn't have an account: a shop keeps a guest's orders by the address they gave.
It needs the new capability `core.manage_personal_data`, which only administrators have until
a role is granted it.

Plugins say what they keep and how they erase it, with the new `cms.privacy`:

```ts
cms.privacy.exporter('orders', {
  label: 'Shop',
  export: async ({ email, user }, page) => ({
    groups: await ordersOf(email, user, page),
    done: true,
  }),
})
cms.privacy.eraser('orders', {
  label: 'Shop',
  erase: async ({ email }) => ({ removed: await forget(email), retained: 0, done: true }),
})
```

Each is asked a page at a time, and a part that fails is named in the file or the message
while the rest go on. Core's own part of an export is the account, the fields plugins give
users, and the files the person uploaded. Erasing can delete the account too, by the same
rules as deleting it from Users.

An admin action can now answer with a file for the browser to save: return
`{ download: { filename, contentType, body } }`, for an export of your own.
