---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
'@otwdesign/admin-ui': minor
'@otwdesign/next': minor
'@otwdesign/cli': minor
'@otwdesign/testing': minor
'create-otw-cms': minor
---

A site can replace a plugin's pages and parts of them, and a page says more of itself.

- **A site's own component for a plugin's page.** `src/cms/templates.tsx` gives
  `pages: { 'shop.cart': Cart }`, and the site's component receives what the plugin's would. The
  plugin's `load` still runs, so the data and who may see the page stay the plugin's. A plugin
  promises a page's data by declaring it in the new `Pages` interface.
- **Parts.** A plugin renders a piece a site may replace with
  `<Part name="shop.product.price" props={…} fallback={Price} />` from `@otwdesign/next/site`, and
  declares its props in `Parts`; a site gives `parts: { 'shop.product.price': OurPrice }`. Nothing
  is registered, so a default's code loads only with the pages that render it.
- **Page metadata** gains `canonical` (a path on this site; anything else is left out), `robots`,
  `openGraph` (title, description, `website`, `article` or `product`, and pictures) and `jsonLd`,
  which the CMS writes into the page with `<` escaped. Content pages now say their canonical
  address: an entry's permalink, and each page of an archive its own.
- **`new PageRedirect(path, { permanent: true })`** answers 308 for an address that moved for good.
- **`cms.afterCommit(fn)`** runs `fn` once the outermost transaction commits, or at once outside
  one, and never after a rollback; what it throws is logged under the plugin and goes no further.
- **`cms.routes.origin()`** is the site's own address, for an absolute link made in a job or an
  email, or `null` until Settings › General has one.
- A plugin page's `metadata()` is worked out once per request, however often the render asks.
