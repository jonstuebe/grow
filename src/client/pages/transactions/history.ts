import { Option } from 'effect'

import { type Account, type Transaction, signedAmountFor } from '../../../shared/entities'
import { formatCurrency } from '../../../shared/format'
import type { Cents } from '../../../shared/money'

/** Pure helpers for the transaction history (grouping, labels, signs). */

export type TransactionKind = 'Deposit' | 'Withdrawal' | 'TransferIn' | 'TransferOut'

export interface TransactionLine {
  transaction: Transaction
  kind: TransactionKind
  title: string
  signedCents: Cents
}

export interface DayGroup {
  key: string
  label: string
  lines: ReadonlyArray<TransactionLine>
}

/** Names of every account we know (active and archived), by id. */
export const accountNames = (accounts: ReadonlyArray<Account>): ReadonlyMap<string, string> =>
  new Map(accounts.map((account) => [account.id, account.name]))

const DELETED_ACCOUNT = 'Deleted Account'

const otherAccountName = (names: ReadonlyMap<string, string>, maybeId: Option.Option<string>): string =>
  Option.match(maybeId, {
    onNone: () => DELETED_ACCOUNT,
    onSome: (id) => names.get(id) ?? DELETED_ACCOUNT,
  })

/**
 * How a transaction reads on `accountId`'s history. A transfer is one row
 * shared by both accounts: it is "Transfer to X" (−) on the source and
 * "Transfer from X" (+) on the destination. A transfer with no destination
 * (`relatedAccountId = None`, only in old imported data; deleting an account
 * now rewrites its transfers) reads "Transfer to Deleted Account".
 */
export const describeTransaction = (
  transaction: Transaction,
  accountId: string,
  names: ReadonlyMap<string, string>,
): TransactionLine => {
  const signedCents = signedAmountFor(transaction, accountId)
  if (transaction.type === 'deposit') {
    return { transaction, kind: 'Deposit', title: 'Deposit', signedCents }
  }
  if (transaction.type === 'withdrawal') {
    return { transaction, kind: 'Withdrawal', title: 'Withdrawal', signedCents }
  }
  if (transaction.accountId === accountId) {
    return {
      transaction,
      kind: 'TransferOut',
      title: `Transfer to ${otherAccountName(names, transaction.relatedAccountId)}`,
      signedCents,
    }
  }
  return {
    transaction,
    kind: 'TransferIn',
    title: `Transfer from ${otherAccountName(names, Option.some(transaction.accountId))}`,
    signedCents,
  }
}

/** `+$50`, `-$12.34`. */
export const formatSignedAmount = (cents: Cents): string =>
  cents >= 0 ? `+${formatCurrency(cents)}` : `-${formatCurrency(Math.abs(cents))}`

const dayKey = (date: Date): string => `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`

/** `Nov 28, 2026` (the RN app's `formatDate`). */
export const formatDate = (timestamp: number): string =>
  new Date(timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

/** `3:42 PM`. */
export const formatTime = (timestamp: number): string =>
  new Date(timestamp).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

/** `Today`, `Yesterday`, else `Nov 28, 2026`, in the person's local time zone. */
export const dayLabel = (timestamp: number, now: number): string => {
  const date = new Date(timestamp)
  const today = new Date(now)
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (dayKey(date) === dayKey(today)) return 'Today'
  if (dayKey(date) === dayKey(yesterday)) return 'Yesterday'
  return formatDate(timestamp)
}

/**
 * Groups (newest-first) transactions by local calendar day, keeping order.
 * Transactions that don't touch `accountId` are dropped.
 */
export const groupByDay = (
  transactions: ReadonlyArray<Transaction>,
  accountId: string,
  names: ReadonlyMap<string, string>,
  now: number,
): ReadonlyArray<DayGroup> => {
  const sorted = [...transactions].sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
  const groups: Array<{ key: string; label: string; lines: Array<TransactionLine> }> = []
  sorted.forEach((transaction) => {
    const line = describeTransaction(transaction, accountId, names)
    if (line.signedCents === 0) return
    const key = dayKey(new Date(transaction.createdAt))
    const last = groups.at(-1)
    if (last !== undefined && last.key === key) {
      last.lines.push(line)
    } else {
      groups.push({ key, label: dayLabel(transaction.createdAt, now), lines: [line] })
    }
  })
  return groups
}

/** Confirmation copy (RN "Undo Last Transaction" alert). */
export const confirmationMessage = (line: TransactionLine): string =>
  `${line.title} of ${formatCurrency(line.transaction.amountCents)} on ${formatDate(line.transaction.createdAt)}. This action cannot be undone.`
