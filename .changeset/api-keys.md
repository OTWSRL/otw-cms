---
'@otwdesign/core': minor
'@otwdesign/sdk': minor
'@otwdesign/next': minor
---

API keys, for scripts and other servers. **Users › API Keys** makes a key that acts as its
owner on the routes that take keys, within the scopes it was given: sent as
`Authorization: Bearer otw_…`, never in an address.

- A key is shown once, as a downloaded file. The site keeps a hash of it and how it starts.
- It never does more than its owner may: only scopes whose capability the owner holds can be
  given, and each request asks the owner's role again, so a demotion or a deleted account ends
  their keys at once. A key can also end on a day, work only from listed addresses, and be
  revoked.
- Each key may make 600 requests a minute; an address that sends wrong keys is slowed after
  twenty, without locking out anyone who has a right one.
- Making keys needs `core.manage_api_keys`, which only administrators have until a role is
  granted it.

Plugins opt in route by route:

```ts
cms.auth.scope('shop.orders:read', { label: 'Read orders', capability: 'shop.view_orders' })
cms.routes.api({
  method: 'GET',
  path: '/orders',
  scope: 'shop.orders:read',
  handler: async (request, context) => {
    const user = await context.user() // the key's owner, or the signed-in user
    …
  },
})
```

A route without a `scope` takes no keys. `context.key` says which key a request came with.
