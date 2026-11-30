import { currencySign, moneyInput } from '@otwdesign/sdk'
import { cx } from './button'

/**
 * An amount of money to type, with its currency's sign on the side the locale writes it. The
 * amount is in the currency's smallest unit, as the SDK's money helpers have it; the form sends
 * what was typed, for `parseMoney()` to read. After a refused save, pass what was `typed` so
 * the person sees their own text. Name the currency in the field's label too: the sign here is
 * for the eye.
 */
export function MoneyField({
  id,
  name,
  amount,
  typed,
  currency,
  locale,
  invalid,
  describedBy,
  required,
  disabled,
}: {
  id: string
  name: string
  /** The stored amount, or `null` for none. */
  amount: number | bigint | null
  /** What the person typed, after a save that was refused: shown as it is. */
  typed?: string | null
  /** An ISO 4217 code, such as `EUR`. */
  currency: string
  /** The locale amounts are written in, such as `de-DE`. */
  locale: string
  /** The field has a problem: styled and announced as one. */
  invalid?: boolean
  /** The id of the text that describes the field, or says what's wrong with it. */
  describedBy?: string
  required?: boolean
  disabled?: boolean
}) {
  const { sign, after } = currencySign(currency, locale)
  return (
    <span className={cx('money-field', after && 'money-field-after')}>
      <span className="money-field-sign" aria-hidden="true">
        {sign}
      </span>
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        id={id}
        name={name}
        defaultValue={typed ?? (amount === null ? '' : moneyInput(amount, currency, locale))}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        required={required}
        disabled={disabled}
      />
    </span>
  )
}
