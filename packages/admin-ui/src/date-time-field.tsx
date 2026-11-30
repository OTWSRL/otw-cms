import { zonedInput } from '@otwdesign/sdk'

/**
 * A date and time to pick, read by the clock where the site is (Settings › General's time zone),
 * which the field names beside it so nobody has to guess. The form sends the reading
 * ("2026-12-24T18:30") for `parseZoned()` to turn into a moment. After a refused save, pass what
 * was `typed`.
 */
export function DateTimeField({
  id,
  name,
  at,
  typed,
  timeZone,
  invalid,
  describedBy,
  disabled,
}: {
  id: string
  name: string
  /** The stored moment, or `null` for none. */
  at: Date | null
  /** What the form sent, after a save that was refused: shown as it is. */
  typed?: string | null
  /** The site's time zone, such as `Europe/Rome`. */
  timeZone: string
  /** The field has a problem: styled and announced as one. */
  invalid?: boolean
  /** The id of the text that describes the field, or says what's wrong with it. */
  describedBy?: string
  disabled?: boolean
}) {
  const zoneId = `${id}-zone`
  return (
    <span className="date-time-field">
      <input
        type="datetime-local"
        id={id}
        name={name}
        defaultValue={typed ?? (at === null ? '' : zonedInput(at, timeZone))}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy ? `${describedBy} ${zoneId}` : zoneId}
        disabled={disabled}
      />
      <span className="date-time-field-zone" id={zoneId}>
        {timeZone.replaceAll('_', ' ')} time
      </span>
    </span>
  )
}
