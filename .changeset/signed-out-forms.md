---
'@otwdesign/core': patch
---

The forms a visitor can post without signing in (sign in, register, a lost password, the first-run setup) are read no further than 64 kB. Until now such a form was read whole whatever its size.
