---
'@otwdesign/sdk': minor
'@otwdesign/core': minor
'@otwdesign/admin-ui': minor
'@otwdesign/next': minor
---

A site has a time zone (Settings › General, `site.timezone`, `SITE_TIMEZONE`), and the SDK reads the clock there: `zonedInput(date, timeZone)` gives what a `datetime-local` input takes, `parseZoned(text, timeZone)` the moment it names, across changes of clocks.

Money helpers: `moneyInput()` gives an amount as a person types it, `currencySign()` the currency's sign and its side, and `parseMoney()` now reads a locale's own digits (Arabic-Indic, Persian, Bengali) as well as 0 to 9.

Admin UI: `TabPanels` (tabs down the side of a box, every panel in the form, no script) and `MoneyField` (an amount with its currency's sign), and a style for a field with a problem (`aria-invalid`, `.field-error`).
