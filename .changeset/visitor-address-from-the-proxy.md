---
'@otwdesign/cli': patch
'@otwdesign/core': patch
---

A visitor can no longer choose the address they are counted by. Behind a proxy, limits on
sign-in, on guesses and on forms count each visitor by the address the proxy reports; two
things let a visitor write that address themselves, and so be a new visitor in every request.

- `cms serve` passed a visitor's own `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Host` and
  `Forwarded` headers on to the site, which trusts its proxy. It now says who is asking
  itself, and passes those headers on only from a proxy: a connection from the same machine
  (nginx or Caddy beside the site, a tunnel), or from anywhere once `CMS_TRUST_PROXY=1` is
  set for `cms serve` itself. **If your proxy runs on another machine than `cms serve`, set
  `CMS_TRUST_PROXY=1` in its environment**, or every visitor is counted as your proxy;
  `cms serve` says so once when it sees such a request.
- With `CMS_TRUST_PROXY`, the site believed `X-Real-IP` before the address its proxy added to
  `X-Forwarded-For`, and most proxies pass an `X-Real-IP` on as the visitor wrote it. The
  address the proxy added is now believed first, and `X-Real-IP` only where there is no
  `X-Forwarded-For`. Have your proxy set both (the hosting handbook's examples do).
