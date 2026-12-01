---
'@otwdesign/core': minor
---

Security: links in the site's emails no longer follow the host a request names. A site with no
**Site address** (Settings › General, or `SITE_URL`) built the link in a password-reset,
sign-up or change-of-address email from the address the request came to. On a server that
answers any host name, a stranger could ask for someone's reset under a host of their own and
the email the site sent carried the token there. A platform that routes by host name (Vercel,
or a web server with the site's name set) never passed such a request on.

A site's address is now filled in for it:

- a new site takes the address it is set up at;
- a site without one takes the address its administrator next uses the admin at. Their browser
  sends its session only to the site's real address, so that address is the site's.

Once filled in, every link uses it, whatever host a request names. A developer's own machine
(`localhost`) is never taken. **If your site has no Site address, set it now** rather than wait
for the next visit to the admin: until one of the two happens, the old behaviour holds. Check
it after updating if the site is reached at more than one address.
