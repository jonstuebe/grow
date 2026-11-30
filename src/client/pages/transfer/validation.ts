import { Option } from 'effect'

import { ValidationMessage } from '../../../shared/api'
import { parseAmountToCents } from '../../../shared/money'

/**
 * Port of RN `hooks/useTransferValidation.ts` (zod schema → plain checks), in
 * integer cents. Errors per field, first failing rule wins, same copy as the
 * RN app and the server (`ValidationMessage`).
 */

export const ENTER_AMOUNT = 'Please enter an amount'
export const ENTER_VALID_AMOUNT = 'Please enter a valid amount'

export type TransferInput = Readonly<{
  maybeFromId: Option.Option<string>
  maybeToId: Option.Option<string>
  amount: string
}>

export type TransferErrors = Readonly<{
  maybeFrom: Option.Option<string>
  maybeTo: Option.Option<string>
  maybeAmount: Option.Option<string>
}>

const amountError = (amount: string, maybeFromBalanceCents: Option.Option<number>): Option.Option<string> => {
  if (amount === '') {
    return Option.some(ENTER_AMOUNT)
  }
  return Option.match(parseAmountToCents(amount), {
    onNone: () => Option.some(ENTER_VALID_AMOUNT),
    onSome: (cents) => {
      if (cents <= 0) {
        return Option.some(ValidationMessage.amountRequired)
      }
      return Option.isSome(maybeFromBalanceCents) && cents > maybeFromBalanceCents.value
        ? Option.some(ValidationMessage.insufficientFunds)
        : Option.none()
    },
  })
}

/**
 * Validates a transfer. `maybeFromBalanceCents` is the source account's
 * balance, or `None` when unknown (then the balance check is skipped, as in RN).
 */
export const validateTransfer = (
  input: TransferInput,
  maybeFromBalanceCents: Option.Option<number>,
): TransferErrors => {
  const isSameAccount =
    Option.isSome(input.maybeFromId) &&
    Option.isSome(input.maybeToId) &&
    input.maybeFromId.value === input.maybeToId.value
  return {
    maybeFrom: Option.isNone(input.maybeFromId) ? Option.some(ValidationMessage.selectAccount) : Option.none(),
    maybeTo: Option.isNone(input.maybeToId)
      ? Option.some(ValidationMessage.selectAccount)
      : isSameAccount
        ? Option.some(ValidationMessage.sameAccount)
        : Option.none(),
    maybeAmount: amountError(input.amount, maybeFromBalanceCents),
  }
}

export const isValidTransfer = (errors: TransferErrors): boolean =>
  Option.isNone(errors.maybeFrom) && Option.isNone(errors.maybeTo) && Option.isNone(errors.maybeAmount)
