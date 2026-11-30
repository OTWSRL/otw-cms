// Money as whole numbers of a currency's smallest unit (cents for EUR, yen for JPY, fils for
// KWD), never as a fraction: 0.1 + 0.2 isn't 0.3 in a float, and a shop's totals must add up.
// Pure functions with no imports, for the server and the browser alike.

const digits = new Map<string, number>()
const formats = new Map<string, Intl.NumberFormat>()

function currencyFormat(currency: string, locale: string): Intl.NumberFormat {
  const key = `${locale} ${currency}`
  let format = formats.get(key)
  if (!format) {
    try {
      format = new Intl.NumberFormat(locale, { style: 'currency', currency })
    } catch {
      throw new TypeError(`"${currency}" isn't a currency code, or "${locale}" isn't a locale`)
    }
    formats.set(key, format)
  }
  return format
}

/**
 * How many digits a currency's smallest unit has after the decimal point: 2 for EUR, 0 for JPY,
 * 3 for KWD, as ISO 4217 has them. Throws a `TypeError` for what isn't a currency code.
 */
export function minorUnits(currency: string): number {
  let known = digits.get(currency)
  if (known === undefined) {
    known = currencyFormat(currency, 'en').resolvedOptions().maximumFractionDigits ?? 2
    digits.set(currency, known)
  }
  return known
}

const localDigits = new Map<string, Map<string, string>>()

/** A locale's own digits (Arabic-Indic, Persian, Bengali…) as the ten everyone's code reads. */
function digitsOf(locale: string): Map<string, string> {
  let map = localDigits.get(locale)
  if (!map) {
    const written = [...new Intl.NumberFormat(locale, { useGrouping: false }).format(9876543210)]
    map = new Map(written.length === 10 ? written.map((digit, at) => [digit, String(9 - at)]) : [])
    localDigits.set(locale, map)
  }
  return map
}

/** The amount as a decimal number in text, exact however large: 123456 in EUR is "1234.56". */
function decimalOf(minor: bigint | number, currency: string): string {
  if (typeof minor === 'number' && !Number.isSafeInteger(minor)) {
    throw new TypeError('An amount of money is a whole number of the currency’s smallest unit')
  }
  const amount = BigInt(minor)
  const places = minorUnits(currency)
  const whole = (amount < 0n ? -amount : amount).toString().padStart(places + 1, '0')
  const text = places === 0 ? whole : `${whole.slice(0, -places)}.${whole.slice(-places)}`
  return amount < 0n ? `-${text}` : text
}

/**
 * An amount in a currency's smallest unit as people read it in `locale`: `formatMoney(123456,
 * 'EUR', 'de-DE')` is "1.234,56 €". Exact for any whole number, a `bigint` included.
 */
export function formatMoney(minor: bigint | number, currency: string, locale: string): string {
  // A number in text is formatted digit for digit; the same number as a float might not be.
  return currencyFormat(currency, locale).format(decimalOf(minor, currency) as unknown as number)
}

/**
 * An amount as a person would type it in `locale`, for a form's input: digits and the locale's
 * decimal mark, without the currency's sign or thousands marks. `moneyInput(123456, 'EUR',
 * 'de-DE')` is "1234,56"; `parseMoney()` reads it back.
 */
export function moneyInput(minor: bigint | number, currency: string, locale: string): string {
  return currencyFormat(currency, locale)
    .formatToParts(decimalOf(minor, currency) as unknown as number)
    .filter((part) => ['minusSign', 'integer', 'decimal', 'fraction'].includes(part.type))
    .map((part) => part.value)
    .join('')
}

/**
 * A currency's sign as `locale` writes it, and which side of the amount it goes: "€" after the
 * amount in German, "$" before it in American English. For a label beside an amount's input.
 */
export function currencySign(currency: string, locale: string): { sign: string; after: boolean } {
  const parts = currencyFormat(currency, locale).formatToParts(1)
  const at = parts.findIndex((part) => part.type === 'currency')
  const digits = parts.findIndex((part) => part.type === 'integer')
  return { sign: parts[at]?.value ?? currency, after: at > digits }
}

/**
 * What a person typed as an amount, in the currency's smallest unit: "1.234,56" in `de-DE` is
 * 123456 for EUR. The locale's own separators, an optional currency sign and spaces are
 * understood; `null` for anything else, and for more decimals than the currency has, which is
 * a mistake to point out, not one to round away.
 */
export function parseMoney(text: string, currency: string, locale: string): bigint | null {
  if (typeof text !== 'string') return null
  const places = minorUnits(currency)
  const parts = currencyFormat(currency, locale).formatToParts(-12345.6)
  const of = (type: string) => parts.find((part) => part.type === type)?.value
  let group = of('group') ?? ''
  let decimal = of('decimal') ?? '.'
  let plain = text
    .trim()
    // The currency's own sign or code, wherever the locale puts it, and any spacing.
    .replaceAll(of('currency') ?? '', '')
    .replaceAll(currency, '')
    // Spacing, and the marks that only say which way the text runs.
    .replace(/[\s\u00a0\u202f\u200e\u200f\u061c]/g, '')
    // A minus as the locale writes it.
    .replaceAll(of('minusSign') ?? '-', '-')
    .replaceAll('−', '-')
  // The locale's own digits are read as well as 0 to 9: people type either. Typed in 0 to 9
  // where the locale has other digits, an amount has the marks that go with those: 1,234.56.
  const digits = digitsOf(locale)
  if (digits.size > 0 && /\d/.test(plain) && ![...plain].some((each) => digits.has(each))) {
    group = ','
    decimal = '.'
  } else {
    plain = [...plain].map((character) => digits.get(character) ?? character).join('')
  }
  if (group && plain.includes(group)) {
    // Thousands are marked in threes (or, as in India, twos before the last three): "12.5" in
    // German isn't twelve and a half, and it isn't 125 either.
    const whole = plain.replace(/^-/, '').split(decimal)[0]!.split(group)
    const threes = whole.slice(1).every((part) => /^\d{3}$/.test(part))
    const lakhs =
      whole.slice(1, -1).every((part) => /^\d{2}$/.test(part)) && /^\d{3}$/.test(whole.at(-1)!)
    if (!/^\d{1,3}$/.test(whole[0]!) || !(threes || lakhs)) return null
    plain = plain.replaceAll(group, '')
  }
  if (decimal !== '.') {
    // A dot left over isn't this locale's decimal point.
    if (plain.includes('.')) return null
    plain = plain.replace(decimal, '.')
  }
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(plain)
  if (!match) return null
  const [, sign, whole, fraction = ''] = match
  if (fraction.length > places) return null
  const amount = BigInt(whole + fraction.padEnd(places, '0'))
  return sign === '-' ? -amount : amount
}
