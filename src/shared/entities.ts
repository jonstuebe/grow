import { Schema } from 'effect'

/** Integer cents. See `money.ts`. */
export const Cents = Schema.Int
export type Cents = typeof Cents.Type

/** Epoch milliseconds. */
export const Millis = Schema.Number

export const TransactionType = Schema.Literals(['deposit', 'withdrawal', 'transfer'])
export type TransactionType = typeof TransactionType.Type

/**
 * An account (savings goal) as the API returns it. `balanceCents` is derived
 * from transactions on every read; it is never stored.
 *
 * Wire format: `archivedAt` is `number | null`; decoded it is
 * `Option<number>`.
 */
export const Account = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  targetCents: Cents,
  goalEnabled: Schema.Boolean,
  archivedAt: Schema.OptionFromNullOr(Millis),
  createdAt: Millis,
  updatedAt: Millis,
  balanceCents: Cents,
})
export type Account = typeof Account.Type

/**
 * A transaction as the API returns it. `amountCents` is always positive; the
 * sign comes from `type`:
 * - `deposit`: +amount to `accountId`
 * - `withdrawal`: −amount from `accountId`
 * - `transfer`: −amount from `accountId` (source), +amount to
 *   `relatedAccountId` (destination). The server never creates a transfer
 *   without one: deleting an account turns its transfers into plain deposits /
 *   withdrawals. `None` only survives in old imported data, so treat it as
 *   "the other account is gone".
 *
 * `GET /api/accounts/:id/transactions` returns transfers in *both* directions,
 * so compare `accountId` with the page's account to know the direction.
 */
export const Transaction = Schema.Struct({
  id: Schema.String,
  accountId: Schema.String,
  amountCents: Cents,
  type: TransactionType,
  relatedAccountId: Schema.OptionFromNullOr(Schema.String),
  createdAt: Millis,
  updatedAt: Millis,
})
export type Transaction = typeof Transaction.Type

/**
 * Signed effect of a transaction on one account's balance, in cents. Returns 0
 * if the transaction does not touch the account.
 */
export const signedAmountFor = (transaction: Transaction, accountId: string): Cents => {
  if (transaction.type === 'deposit') {
    return transaction.accountId === accountId ? transaction.amountCents : 0
  }
  if (transaction.type === 'withdrawal') {
    return transaction.accountId === accountId ? -transaction.amountCents : 0
  }
  if (transaction.accountId === accountId) {
    return -transaction.amountCents
  }
  return transaction.relatedAccountId._tag === 'Some' &&
    transaction.relatedAccountId.value === accountId
    ? transaction.amountCents
    : 0
}
