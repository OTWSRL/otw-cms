---
'@otwdesign/admin-ui': minor
'@otwdesign/next': minor
---

`PickerField`, for a field that chooses several things out of too many to list: a coupon's
products, a page's authors. What is chosen is a ticked box each, sent under the field's name
like any other, so a handler reads `form.getAll(name)` and taking one away is unticking it,
with or without scripts. Beneath them a box to search in: what is typed is looked up at a
route of the screen's own (`searchUrl`, asked with `q`, answering
`{ "options": [{ "value", "label", "hint"? }] }`), and an option taken with Enter or a click
becomes another ticked box. The admin's stylesheet styles it.
