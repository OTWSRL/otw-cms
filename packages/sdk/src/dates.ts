// Moments and the clock on a site's wall. A moment is a `Date`; what a person types into a form
// is a reading of the clock where the site is ("24 December, 18:30"). These turn one into the
// other for a named time zone. Pure functions with no imports, for the server and the browser.

const formats = new Map<string, Intl.DateTimeFormat>()

function clockIn(timeZone: string): Intl.DateTimeFormat {
  let format = formats.get(timeZone)
  if (!format) {
    try {
      format = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    } catch {
      throw new TypeError(`"${timeZone}" isn't a time zone, such as Europe/Rome`)
    }
    formats.set(timeZone, format)
  }
  return format
}

/** Whether `name` is a time zone this runtime knows: `Europe/Rome`, `UTC`. */
export function isTimeZone(name: string): boolean {
  if (typeof name !== 'string' || name === '') return false
  try {
    clockIn(name)
    return true
  } catch {
    return false
  }
}

/** What the clock in `timeZone` reads at a moment, as if those numbers were UTC, in milliseconds. */
function wallClock(at: number, timeZone: string): number {
  const read: Record<string, number> = {}
  for (const part of clockIn(timeZone).formatToParts(at)) {
    if (part.type !== 'literal') read[part.type] = Number(part.value)
  }
  // An era's year reads 1 for 1 BC; nothing a form takes is that old.
  return Date.UTC(read.year!, read.month! - 1, read.day, read.hour, read.minute, read.second)
}

const two = (value: number) => String(value).padStart(2, '0')

/**
 * A moment as the clock in `timeZone` reads it, in the form a `datetime-local` input takes:
 * `zonedInput(new Date('2026-12-24T17:30:00Z'), 'Europe/Rome')` is "2026-12-24T18:30". Throws a
 * `TypeError` for what isn't a time zone.
 */
export function zonedInput(at: Date, timeZone: string): string {
  const wall = new Date(wallClock(at.getTime(), timeZone))
  const year = String(wall.getUTCFullYear()).padStart(4, '0')
  return `${year}-${two(wall.getUTCMonth() + 1)}-${two(wall.getUTCDate())}T${two(wall.getUTCHours())}:${two(wall.getUTCMinutes())}`
}

/**
 * The moment a reading of the clock in `timeZone` names: what a `datetime-local` input sent
 * ("2026-12-24T18:30", seconds optional) or a date alone, which is its first moment. `null` for
 * anything else, a date that doesn't exist included. An hour the clocks skip in spring is read
 * as the hour after it; an hour they repeat in autumn, as the first of the two.
 */
export function parseZoned(text: string, timeZone: string): Date | null {
  if (typeof text !== 'string') return null
  const match = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d))?)?$/.exec(text.trim())
  if (!match) return null
  const [year, month, day, hour = 0, minute = 0, second = 0] = match
    .slice(1)
    .map((part) => Number(part ?? 0))
  const wanted = Date.UTC(year!, month! - 1, day, hour, minute, second)
  const real = new Date(wanted)
  // 31 February rolls into March, 25:00 into the next day: neither is what was typed.
  if (
    real.getUTCFullYear() !== year ||
    real.getUTCMonth() !== month! - 1 ||
    real.getUTCDate() !== day ||
    hour! > 23 ||
    minute! > 59 ||
    second! > 59
  ) {
    return null
  }
  // The zone's offset a day before and a day after: the same unless the clocks change between.
  const DAY = 86_400_000
  const offsetAt = (at: number) => wallClock(at, timeZone) - at
  const before = offsetAt(wanted - DAY)
  const after = offsetAt(wanted + DAY)
  // Each offset gives a moment; one that the clock really reads as what was typed is right. An
  // hour that's repeated has two, and the earlier is taken; an hour that's skipped has none, and
  // is read by the clock as it stood before the change, which lands in the hour after.
  const moments = [wanted - before, wanted - after].filter(
    (moment) => wallClock(moment, timeZone) === wanted,
  )
  const moment = moments.length > 0 ? Math.min(...moments) : wanted - before
  return new Date(moment)
}
