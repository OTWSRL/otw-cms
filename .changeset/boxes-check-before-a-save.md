---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
'@otwdesign/admin-ui': minor
'@otwdesign/next': minor
'@otwdesign/cli': minor
'@otwdesign/testing': minor
'create-otw-cms': minor
---

A box on the edit screen checks its inputs before anything is saved, and the screen comes back
with what was typed.

- **`ContentMetaBox.validate`** returns what's wrong by name, or `null`. If any box finds
  something, nothing is written; every box's findings come back together.
- **The screen comes back with what was typed**: the title, body, excerpt and slug as they were
  sent, and each box's component gets the form as `submitted` and the findings as `errors`. The
  form is kept ten minutes, under an id only that redirect carries, for the person who sent it
  and the entry it was for. Other refusals (someone else having saved first) go back as before,
  where the editor offers the person's changes again from the browser.
- **`new ActionError(message, { redirect })`** sends the user to a path on the site with the
  message, instead of back to the form.

A custom field the CMS renders itself (a box's `fields`) shows its stored value after a failed
save; boxes with a component of their own show what was typed.
