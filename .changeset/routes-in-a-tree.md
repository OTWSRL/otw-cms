---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
'@otwdesign/admin-ui': minor
'@otwdesign/next': minor
'@otwdesign/cli': minor
'@otwdesign/testing': minor
'create-otw-cms': minor
---

Matching a request to its route costs the same however many routes plugins add. Routes are kept
in a tree by their segments and a path walks its own, where every match used to try every route:
0.9 µs with 50 routes, 3.8 µs with 500 and 13 µs with 2,000 are now 0.7 µs each. The routes
found, and their order (most specific first, then as added), are unchanged.
