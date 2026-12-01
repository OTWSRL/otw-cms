---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
---

Signatures for plugins. `cms.signing.sign(value)` gives 43 characters, safe in an address, that only this plugin on this site could have made for that value, and `cms.signing.verify(value, signature)` says whether the two belong together: for the link to a guest's order in an email, an unsubscribe link, a form's state across two steps. It hides nothing and has no end of its own, so say in the value what it's for and, where it should stop working, a date. The key is the site's secret together with the plugin's id, so one plugin's signature never passes for another's, or for anything core signs.
