import { formatMoney, minorUnits, parseMoney } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'

describe('a currency’s smallest unit', () => {
  it('has as many decimals as the currency does', () => {
    expect(minorUnits('EUR')).toBe(2)
    expect(minorUnits('USD')).toBe(2)
    expect(minorUnits('JPY')).toBe(0)
    expect(minorUnits('KWD')).toBe(3)
    expect(() => minorUnits('EURO')).toThrow(TypeError)
    expect(() => minorUnits('')).toThrow(TypeError)
  })
})

describe('formatMoney()', () => {
  it('writes an amount of the smallest unit as people read it', () => {
    expect(formatMoney(123456, 'EUR', 'en-US')).toBe('€1,234.56')
    expect(formatMoney(123456, 'EUR', 'de-DE')).toBe('1.234,56\u00a0€')
    expect(formatMoney(5, 'USD', 'en-US')).toBe('$0.05')
    expect(formatMoney(0, 'USD', 'en-US')).toBe('$0.00')
    expect(formatMoney(-1999, 'USD', 'en-US')).toBe('-$19.99')
    expect(formatMoney(1080, 'JPY', 'ja-JP')).toBe('￥1,080')
    expect(formatMoney(1275, 'KWD', 'en-US')).toBe('KWD\u00a01.275')
  })

  it('is exact for amounts no float could hold', () => {
    expect(formatMoney(900719925474099312n, 'USD', 'en-US')).toBe('$9,007,199,254,740,993.12')
    expect(formatMoney(-1n, 'EUR', 'en-US')).toBe('-€0.01')
  })

  it('takes whole numbers only', () => {
    expect(() => formatMoney(12.5, 'EUR', 'en-US')).toThrow('whole number')
    expect(() => formatMoney(Number.NaN, 'EUR', 'en-US')).toThrow('whole number')
    expect(() => formatMoney(2 ** 60, 'EUR', 'en-US')).toThrow('whole number')
    expect(() => formatMoney(100, 'EUR', 'not a locale!')).toThrow(TypeError)
  })
})

describe('parseMoney()', () => {
  it('reads what a person typed, in their locale’s way of writing numbers', () => {
    expect(parseMoney('1,234.56', 'EUR', 'en-US')).toBe(123456n)
    expect(parseMoney('1.234,56', 'EUR', 'de-DE')).toBe(123456n)
    expect(parseMoney('€1,234.56', 'EUR', 'en-US')).toBe(123456n)
    expect(parseMoney('1.234,56 €', 'EUR', 'de-DE')).toBe(123456n)
    expect(parseMoney(' 18.5 ', 'USD', 'en-US')).toBe(1850n)
    expect(parseMoney('18', 'USD', 'en-US')).toBe(1800n)
    expect(parseMoney('0', 'USD', 'en-US')).toBe(0n)
    expect(parseMoney('-3.20', 'USD', 'en-US')).toBe(-320n)
    expect(parseMoney('1080', 'JPY', 'ja-JP')).toBe(1080n)
    expect(parseMoney('1.275', 'KWD', 'en-US')).toBe(1275n)
    expect(parseMoney('EUR 12', 'EUR', 'en-US')).toBe(1200n)
  })

  it('gives back what it formatted', () => {
    for (const [amount, currency, locale] of [
      [123456n, 'EUR', 'de-DE'],
      [123456n, 'EUR', 'fr-FR'],
      [-1999n, 'USD', 'en-US'],
      [1080n, 'JPY', 'ja-JP'],
      [1275n, 'KWD', 'en-US'],
      [5n, 'CHF', 'de-CH'],
    ] as const) {
      expect(parseMoney(formatMoney(amount, currency, locale), currency, locale)).toBe(amount)
    }
  })

  it('refuses what isn’t an amount, and never rounds one away', () => {
    expect(parseMoney('', 'EUR', 'en-US')).toBeNull()
    expect(parseMoney('twelve', 'EUR', 'en-US')).toBeNull()
    expect(parseMoney('12.345', 'EUR', 'en-US')).toBeNull()
    expect(parseMoney('10.5', 'JPY', 'ja-JP')).toBeNull()
    expect(parseMoney('1.2.3', 'EUR', 'en-US')).toBeNull()
    expect(parseMoney('12,5,', 'EUR', 'de-DE')).toBeNull()
    // A dot isn't German's decimal point: twelve and a half is written 12,5.
    expect(parseMoney('12.5', 'EUR', 'de-DE')).toBeNull()
    expect(parseMoney('1e3', 'EUR', 'en-US')).toBeNull()
    expect(parseMoney('0x10', 'EUR', 'en-US')).toBeNull()
    // Thousands in threes, or as India writes them: anything else is a slip of the hand.
    expect(parseMoney('1,23', 'EUR', 'en-US')).toBeNull()
    expect(parseMoney('1234,567', 'EUR', 'en-US')).toBeNull()
    expect(parseMoney('12,34,567.50', 'INR', 'en-IN')).toBe(123456750n)
    expect(parseMoney(12 as never, 'EUR', 'en-US')).toBeNull()
  })
})
