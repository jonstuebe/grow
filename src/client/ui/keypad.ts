import { Option, Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'

import { parseAmountToCents } from '../../shared/money'
import { icon } from './icons'

/** A key on the numeric keypad. */
export const KeypadKey = Schema.Literals(['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'Backspace'])
export type KeypadKey = typeof KeypadKey.Type

const ROWS: ReadonlyArray<ReadonlyArray<KeypadKey>> = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['.', '0', 'Backspace'],
]

/**
 * Applies a key to a typed amount string (port of the RN
 * deposit/withdrawal/transfer reducers): one decimal point, leading `0.` when
 * starting with `.`, at most 2 decimals, no leading zeros, and never above
 * `MAX_INPUT_CENTS`. Convert the result with `parseAmountToCents` /
 * `amountToCentsOrZero` from `src/shared/money.ts`.
 */
export const applyKeypadKey = (amount: string, key: KeypadKey): string => {
  if (key === 'Backspace') {
    return amount.slice(0, -1)
  }
  if (key === '.') {
    if (amount.includes('.')) {
      return amount
    }
    return amount === '' ? '0.' : `${amount}.`
  }
  const decimalIndex = amount.indexOf('.')
  if (decimalIndex !== -1 && amount.length - decimalIndex > 2) {
    return amount
  }
  const next = amount === '0' ? key : amount + key
  return Option.isNone(parseAmountToCents(next)) ? amount : next
}

/**
 * Maps a `KeyboardEvent.key` to a keypad key so pages can support typing
 * (e.g. from an `OnKeyDown` handler or a keyboard Subscription).
 */
/**
 * Cleans what was typed or pasted into an amount text box, using the keypad's
 * rules (one decimal point, at most 2 decimals, no leading zeros, the cents
 * cap). Drops `$`, spaces and anything else that isn't a digit. A comma is a
 * decimal point only when it is the last separator and has at most two digits
 * after it (`12,5`); otherwise commas are thousands separators (`1,000.50`).
 */
export const sanitizeAmountInput = (raw: string): string => {
  const lastComma = raw.lastIndexOf(',')
  const isDecimalComma =
    lastComma !== -1 && !raw.includes('.') && /^\d{0,2}$/.test(raw.slice(lastComma + 1)) && raw.indexOf(',') === lastComma
  const normalized = isDecimalComma ? raw.replace(',', '.') : raw.replace(/,/g, '')
  return Array.from(normalized).reduce(
    (amount, char) => (char !== 'Backspace' && Schema.is(KeypadKey)(char) ? applyKeypadKey(amount, char) : amount),
    '',
  )
}

export const keypadKeyFromKeyboard = (key: string): Option.Option<KeypadKey> => {
  if (key === 'Backspace' || key === 'Delete') {
    return Option.some('Backspace')
  }
  if (key === ',') {
    return Option.some('.')
  }
  return Schema.is(KeypadKey)(key) ? Option.some(key) : Option.none()
}

/**
 * Numeric keypad matching `components/numeric-keypad.tsx`: 4×3 grid of glass
 * keys (aspect 1.8, radius 16, 28pt semibold digits, backspace glyph).
 */
export const numericKeypad = <Message>(
  h: HtmlBuilder<Message>,
  config: { onKey: (key: KeypadKey) => Message },
): Html =>
  h.div(
    [h.Class('ui-keypad'), h.Role('group'), h.AriaLabel('Keypad')],
    ROWS.flatMap((row) =>
      row.map((key) =>
        h.keyed('button')(
          key,
          [
            h.Type('button'),
            h.Class('ui-glass ui-pressable ui-keypad-key'),
            h.AriaLabel(key === 'Backspace' ? 'Delete' : key === '.' ? 'Decimal point' : key),
            h.OnClick(config.onKey(key)),
          ],
          [key === 'Backspace' ? icon(h, 'deleteLeft', 26) : h.span([], [key])],
        ),
      ),
    ),
  )

/** Big centered amount ("AMOUNT" label, $ value, optional error line). */
export const amountDisplay = <Message>(
  h: HtmlBuilder<Message>,
  config: { label: string; formattedAmount: string; maybeError: Option.Option<string> },
): Html =>
  h.div(
    [h.Class('ui-amount')],
    [
      h.span([h.Class('ui-text-section-label')], [config.label]),
      h.span([h.Class('ui-amount-value'), h.AriaLive('polite')], [config.formattedAmount]),
      h.span([h.Class('ui-amount-error')], [Option.getOrElse(config.maybeError, () => '')]),
    ],
  )
