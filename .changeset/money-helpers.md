---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
'@otwdesign/admin-ui': minor
'@otwdesign/next': minor
'@otwdesign/cli': minor
'@otwdesign/testing': minor
'create-otw-cms': minor
---

Money as whole numbers of a currency's smallest unit, formatted and read exactly.

`formatMoney(minor, currency, locale)`, `parseMoney(text, currency, locale)` and
`minorUnits(currency)` from `@otwdesign/sdk`, pure functions for the server and the browser.
Formatting is exact for any whole number, a `bigint` included. Parsing reads the locale's own
separators, checks that thousands are grouped as the locale groups them, and returns `null` for
anything that isn't an amount or has more decimals than the currency: it never rounds one away.
