import { Option } from 'effect'

/**
 * Money is always an integer number of cents, on the server, on the wire, and
 * in the client Model. Never store or do arithmetic on float dollars. The only
 * place a dollar value exists is the string a person types (`"12.34"`) and the
 * string we display.
 */
export type Cents = number

const AMOUNT_PATTERN = /^(\d+)(?:\.(\d{0,2}))?$/

/** Largest amount accepted from user input: $9,999,999,999.99. */
export const MAX_INPUT_CENTS = 999_999_999_999

/**
 * Parses a typed dollar amount (`"12"`, `"12.3"`, `"12.34"`, `"0."`) into
 * cents using integer math only. Returns `None` for anything else (more than
 * two decimals, signs, letters, empty string, or above {@link MAX_INPUT_CENTS}).
 */
export const parseAmountToCents = (input: string): Option.Option<Cents> => {
  const match = AMOUNT_PATTERN.exec(input.trim())
  if (match === null) {
    return Option.none()
  }
  const whole = match[1] ?? '0'
  const fraction = (match[2] ?? '').padEnd(2, '0')
  const cents = Number(whole) * 100 + Number(fraction)
  return Number.isSafeInteger(cents) && cents <= MAX_INPUT_CENTS
    ? Option.some(cents)
    : Option.none()
}

/**
 * Tolerant parse for amounts typed or pasted into a text field: also accepts a
 * leading `$`, thousands separators and spaces, and a bare leading `.`
 * (`"$1,000"`, `".50"`, `" 12 "`). Same limits as {@link parseAmountToCents}.
 */
export const parseTypedAmountToCents = (input: string): Option.Option<Cents> => {
  const normalized = input.trim().replace(/^\$/, '').replaceAll(',', '').replaceAll(' ', '')
  return parseAmountToCents(normalized.startsWith('.') ? `0${normalized}` : normalized)
}

/**
 * Like {@link parseAmountToCents} but treats empty / partial input as 0. Use it
 * for live keypad displays where `""` should show `$0`.
 */
export const amountToCentsOrZero = (input: string): Cents =>
  Option.getOrElse(parseAmountToCents(input), () => 0)

/**
 * Renders cents as an editable amount string with no currency symbol or
 * grouping: `1234` → `"12.34"`, `1200` → `"12"`, `1250` → `"12.50"`. The
 * inverse of {@link parseAmountToCents}; use it to pre-fill edit fields.
 */
export const centsToAmountString = (cents: Cents): string => {
  const sign = cents < 0 ? '-' : ''
  const absolute = Math.abs(cents)
  const whole = Math.trunc(absolute / 100)
  const fraction = absolute % 100
  return fraction === 0
    ? `${sign}${whole}`
    : `${sign}${whole}.${String(fraction).padStart(2, '0')}`
}

/** True when `value` is a valid integer cents amount (may be 0 or negative). */
export const isCents = (value: number): boolean => Number.isSafeInteger(value)

const groupedDollars = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

/**
 * An editable amount for display, grouped, with cents only when non-zero (the
 * app-wide rule, same as `formatCurrency` minus the `$`): `1200000` →
 * `"12,000"`, `1250` → `"12.50"`.
 */
export const centsToGroupedAmountString = (cents: Cents): string => {
  const sign = cents < 0 ? '-' : ''
  const absolute = Math.abs(cents)
  const whole = groupedDollars.format(Math.trunc(absolute / 100))
  const fraction = absolute % 100
  return fraction === 0 ? `${sign}${whole}` : `${sign}${whole}.${String(fraction).padStart(2, '0')}`
}
