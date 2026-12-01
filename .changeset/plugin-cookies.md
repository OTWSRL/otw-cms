---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
---

Plugins' own cookies, written one way. A site form's action returns `cookies: [{ name, value, maxAgeSeconds }]`, and an API route builds a `Set-Cookie` value with `cms.routes.cookie(cookie, request)`. A cookie is for the whole site, `SameSite=Lax`, out of scripts' reach unless it says `httpOnly: false`, and its name starts with the plugin's id. On a site served over https it is kept under `__Host-`, which no other site of the same domain can plant, and read back by its plain name with `context.cookies.site(name)` on a page or in an action, or `cms.routes.readCookie(request, name)` in an API route.
