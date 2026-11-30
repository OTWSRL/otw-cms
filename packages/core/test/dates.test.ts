import { isTimeZone, parseZoned, zonedInput } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'

const utc = (text: string) => new Date(text)

describe('the clock where the site is', () => {
  it.each([
    ['2026-12-24T17:30:00Z', 'Europe/Rome', '2026-12-24T18:30'],
    ['2026-07-01T16:30:00Z', 'Europe/Rome', '2026-07-01T18:30'],
    ['2026-12-24T17:30:00Z', 'UTC', '2026-12-24T17:30'],
    ['2026-12-31T23:30:00Z', 'Asia/Karachi', '2027-01-01T04:30'],
    ['2026-01-01T04:15:00Z', 'America/New_York', '2025-12-31T23:15'],
    ['2026-06-15T12:00:00Z', 'Asia/Kathmandu', '2026-06-15T17:45'],
    ['2026-06-15T00:00:00Z', 'Pacific/Kiritimati', '2026-06-15T14:00'],
    ['2026-03-01T00:00:59Z', 'UTC', '2026-03-01T00:00'],
  ])('%s in %s reads %s, and that reading names the same minute', (moment, zone, reading) => {
    expect(zonedInput(utc(moment), zone)).toBe(reading)
    const back = parseZoned(reading, zone)!
    expect(zonedInput(back, zone)).toBe(reading)
    expect(Math.abs(back.getTime() - utc(moment).getTime())).toBeLessThan(60_000)
  })

  it('reads what a form sends: minutes, seconds, a space, or a date alone', () => {
    expect(parseZoned('2026-12-24T18:30', 'Europe/Rome')).toEqual(utc('2026-12-24T17:30:00Z'))
    expect(parseZoned('2026-12-24T18:30:45', 'Europe/Rome')).toEqual(utc('2026-12-24T17:30:45Z'))
    expect(parseZoned(' 2026-12-24 18:30 ', 'Europe/Rome')).toEqual(utc('2026-12-24T17:30:00Z'))
    expect(parseZoned('2026-12-24', 'Europe/Rome')).toEqual(utc('2026-12-23T23:00:00Z'))
  })

  it('takes the clocks changing as people mean it', () => {
    // Rome, 29 March 2026: 02:00 to 03:00 doesn't happen. 02:30 is read as 03:30.
    expect(parseZoned('2026-03-29T02:30', 'Europe/Rome')).toEqual(utc('2026-03-29T01:30:00Z'))
    expect(parseZoned('2026-03-29T01:59', 'Europe/Rome')).toEqual(utc('2026-03-29T00:59:00Z'))
    expect(parseZoned('2026-03-29T03:00', 'Europe/Rome')).toEqual(utc('2026-03-29T01:00:00Z'))
    // Rome, 25 October 2026: 02:00 to 03:00 happens twice. The first of the two.
    expect(parseZoned('2026-10-25T02:30', 'Europe/Rome')).toEqual(utc('2026-10-25T00:30:00Z'))
    expect(parseZoned('2026-10-25T03:00', 'Europe/Rome')).toEqual(utc('2026-10-25T02:00:00Z'))
    // New York, 8 March and 1 November 2026.
    expect(parseZoned('2026-03-08T02:30', 'America/New_York')).toEqual(utc('2026-03-08T07:30:00Z'))
    expect(parseZoned('2026-11-01T01:30', 'America/New_York')).toEqual(utc('2026-11-01T05:30:00Z'))
    // Lord Howe Island moves its clocks by half an hour.
    expect(parseZoned('2026-10-04T02:15', 'Australia/Lord_Howe')).toEqual(
      utc('2026-10-03T15:45:00Z'),
    )
  })

  it.each([
    '',
    'tomorrow',
    '2026-02-30T10:00',
    '2026-13-01T10:00',
    '2026-12-24T24:00',
    '2026-12-24T18:60',
    '2026-12-24T18:30:61',
    '26-12-24T18:30',
    '2026-12-24T18:30Z',
    '2026-12-24T18:30+01:00',
    "2026-12-24T18:30'; DROP TABLE x; --",
  ])('refuses "%s"', (text) => {
    expect(parseZoned(text, 'Europe/Rome')).toBeNull()
  })

  it('knows a time zone from what isn’t one', () => {
    expect(isTimeZone('Europe/Rome')).toBe(true)
    expect(isTimeZone('UTC')).toBe(true)
    expect(isTimeZone('Mars/Olympus')).toBe(false)
    expect(isTimeZone('')).toBe(false)
    expect(isTimeZone(7 as never)).toBe(false)
    expect(() => zonedInput(new Date(), 'Mars/Olympus')).toThrow(TypeError)
    expect(() => parseZoned('2026-12-24T18:30', 'Mars/Olympus')).toThrow(TypeError)
  })
})
