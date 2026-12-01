---
'@otwdesign/core': minor
'@otwdesign/sdk': minor
'@otwdesign/next': minor
'@otwdesign/cli': minor
---

Pages on other sites can call the API routes that let them (CORS). A route opts in with
`cors`:

```ts
cms.routes.api({
  method: 'POST',
  path: '/cart/items',
  cors: { origins: 'listed', headers: ['Shop-Cart-Token'], expose: ['Shop-Cart-Token'] },
  handler,
})
```

`origins: 'any'` is for what is public anyway; `'listed'` lets in only the sites in the new
**Settings › General › Sites that may use the API**. The CMS answers the browser's preflight,
adds the headers to every answer (errors and rate limits too, so the calling page can read
them), and never sends `Access-Control-Allow-Credentials`.

A request from another site's page is always a stranger's as far as cookies go: the session
cookie and every other cookie are taken off before the handler runs, so who it is must come
in a header (a cart's token, an API key). Routes without `cors` are as before: another site's
post is refused, and its page can read nothing.

Also: `HEAD` is answered as `GET` without the body, and `OPTIONS` says which methods a path
has. `cms generate` rewrites the API route file to pass both on.
