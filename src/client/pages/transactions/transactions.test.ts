import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import type { Account, Transaction } from '../../../shared/entities'
import { Message, type Model, TransactionsAsyncData, type TransactionsData, init, update } from '.'
import { accountNames, dayLabel, describeTransaction, formatSignedAmount, groupByDay } from './history'

const at = (year: number, month: number, day: number, hour = 12, minute = 0): number =>
  new Date(year, month - 1, day, hour, minute).getTime()

const NOW = at(2026, 11, 30, 15)

const account = (id: string, name: string, overrides: Partial<Account> = {}): Account => ({
  id,
  name,
  targetCents: 100000,
  goalEnabled: true,
  archivedAt: Option.none(),
  createdAt: 0,
  updatedAt: 0,
  balanceCents: 0,
  ...overrides,
})

const transaction = (id: string, overrides: Partial<Transaction>): Transaction => ({
  id,
  accountId: 'car',
  amountCents: 1000,
  type: 'deposit',
  relatedAccountId: Option.none(),
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
})

const names = accountNames([account('car', 'Car'), account('trip', 'Japan Trip')])

describe('describeTransaction', () => {
  it('signs deposits +, withdrawals −', () => {
    expect(describeTransaction(transaction('d', { type: 'deposit' }), 'car', names)).toMatchObject({
      kind: 'Deposit',
      title: 'Deposit',
      signedCents: 1000,
    })
    expect(describeTransaction(transaction('w', { type: 'withdrawal' }), 'car', names)).toMatchObject({
      kind: 'Withdrawal',
      signedCents: -1000,
    })
  })

  it('names the other account on both sides of a transfer', () => {
    const transfer = transaction('t', { type: 'transfer', accountId: 'car', relatedAccountId: Option.some('trip') })
    expect(describeTransaction(transfer, 'car', names)).toMatchObject({
      kind: 'TransferOut',
      title: 'Transfer to Japan Trip',
      signedCents: -1000,
    })
    expect(describeTransaction(transfer, 'trip', names)).toMatchObject({
      kind: 'TransferIn',
      title: 'Transfer from Car',
      signedCents: 1000,
    })
  })

  it('handles a deleted destination (relatedAccountId None) and unknown ids', () => {
    const orphan = transaction('t', { type: 'transfer', relatedAccountId: Option.none() })
    expect(describeTransaction(orphan, 'car', names)).toMatchObject({ title: 'Transfer to Deleted Account', signedCents: -1000 })
    const unknown = transaction('u', { type: 'transfer', relatedAccountId: Option.some('gone') })
    expect(describeTransaction(unknown, 'car', names).title).toBe('Transfer to Deleted Account')
  })
})

describe('formatting', () => {
  it('formats signed amounts', () => {
    expect(formatSignedAmount(5000)).toBe('+$50')
    expect(formatSignedAmount(-1234)).toBe('-$12.34')
  })

  it('labels days Today / Yesterday / date', () => {
    expect(dayLabel(at(2026, 11, 30, 0, 5), NOW)).toBe('Today')
    expect(dayLabel(at(2026, 11, 29, 23, 59), NOW)).toBe('Yesterday')
    expect(dayLabel(at(2026, 11, 28), NOW)).toBe('Nov 28, 2026')
    expect(dayLabel(at(2026, 2, 28), at(2026, 3, 1))).toBe('Yesterday')
  })
})

describe('groupByDay', () => {
  it('groups newest first by local day, keeping order within a day', () => {
    const transactions = [
      transaction('old', { createdAt: at(2026, 11, 2, 9) }),
      transaction('today-late', { createdAt: at(2026, 11, 30, 14) }),
      transaction('today-early', { createdAt: at(2026, 11, 30, 8), type: 'withdrawal' }),
      transaction('yesterday', { createdAt: at(2026, 11, 29, 20) }),
    ]
    const groups = groupByDay(transactions, 'car', names, NOW)
    expect(groups.map((group) => group.label)).toEqual(['Today', 'Yesterday', 'Nov 2, 2026'])
    expect(groups[0]?.lines.map((line) => line.transaction.id)).toEqual(['today-late', 'today-early'])
  })

  it('drops rows that do not touch the account and is empty for no transactions', () => {
    expect(groupByDay([transaction('x', { accountId: 'trip' })], 'car', names, NOW)).toEqual([])
    expect(groupByDay([], 'car', names, NOW)).toEqual([])
  })
})

describe('transactions update', () => {
  const data: TransactionsData = {
    account: account('car', 'Car', { balanceCents: 1500 }),
    transactions: [
      transaction('newest', { createdAt: NOW }),
      transaction('older', { createdAt: NOW - 1000, type: 'withdrawal', amountCents: 500 }),
    ],
    knownAccounts: [account('car', 'Car')],
    fetchedAt: NOW,
  }
  const loaded: Model = { accountId: 'car', data: TransactionsAsyncData.Success({ data }), maybePendingDelete: Option.none() }

  it('fetches on init and keeps stale data when a refetch fails', () => {
    const start = init({ accountId: 'car' })
    expect(start.model.data._tag).toBe('Loading')
    expect(start.commands ?? []).toHaveLength(1)
    expect(update(start.model, Message.FailedFetchTransactions({ accountId: 'car', error: 'Account not found' })).model.data._tag).toBe('Failure')
    expect(update(loaded, Message.FailedFetchTransactions({ accountId: 'car', error: 'offline' })).model.data._tag).toBe('Stale')
  })

  it('asks before deleting a tapped transaction, and Cancel closes', () => {
    const asking = update(loaded, Message.ClickedTransaction({ transactionId: 'older' })).model
    expect(asking.maybePendingDelete).toEqual(
      Option.some({ transactionId: 'older', isUndoLast: false, isDeleting: false, maybeError: Option.none() }),
    )
    expect(update(asking, Message.ClickedCancelDelete()).model.maybePendingDelete).toEqual(Option.none())
  })

  it('"Undo" targets the newest transaction (RN handleUndoLast)', () => {
    const asking = update(loaded, Message.ClickedUndoLast()).model
    expect(Option.map(asking.maybePendingDelete, (pending) => [pending.transactionId, pending.isUndoLast])).toEqual(
      Option.some(['newest', true]),
    )
  })

  it('deletes on confirm, then refreshes without the row', () => {
    const asking = update(loaded, Message.ClickedTransaction({ transactionId: 'older' })).model
    const deleting = update(asking, Message.ClickedConfirmDelete())
    expect(Option.map(deleting.model.maybePendingDelete, (pending) => pending.isDeleting)).toEqual(Option.some(true))
    expect(deleting.commands ?? []).toHaveLength(1)
    // Double-confirm and cancel are ignored while the request is in flight.
    expect(update(deleting.model, Message.ClickedConfirmDelete()).commands ?? []).toHaveLength(0)
    expect(Option.isSome(update(deleting.model, Message.ClickedCancelDelete()).model.maybePendingDelete)).toBe(true)

    const deleted = update(deleting.model, Message.SucceededDeleteTransaction({ transactionId: 'older' }))
    expect(deleted.model.maybePendingDelete).toEqual(Option.none())
    expect(deleted.model.data._tag).toBe('Refreshing')
    if (deleted.model.data._tag !== 'Refreshing') throw new Error('expected Refreshing')
    expect(deleted.model.data.data.transactions.map((entry) => entry.id)).toEqual(['newest'])
    expect(deleted.commands ?? []).toHaveLength(1)
  })

  it('keeps the dialog open with the server message when delete fails', () => {
    const asking = update(loaded, Message.ClickedTransaction({ transactionId: 'older' })).model
    const deleting = update(asking, Message.ClickedConfirmDelete()).model
    const failed = update(deleting, Message.FailedDeleteTransaction({ error: 'Transaction not found' })).model
    expect(Option.map(failed.maybePendingDelete, (pending) => [pending.isDeleting, pending.maybeError])).toEqual(
      Option.some([false, Option.some('Transaction not found')]),
    )
  })

  it('shows the server message when a delete would make the balance negative', () => {
    const asking = update(loaded, Message.ClickedTransaction({ transactionId: 'newest' })).model
    const deleting = update(asking, Message.ClickedConfirmDelete()).model
    const failed = update(deleting, Message.FailedDeleteTransaction({ error: 'This would make the balance negative' })).model
    expect(Option.flatMap(failed.maybePendingDelete, (pending) => pending.maybeError)).toEqual(
      Option.some('This would make the balance negative'),
    )
    // Retrying clears the old message.
    const retry = update(failed, Message.ClickedConfirmDelete()).model
    expect(Option.flatMap(retry.maybePendingDelete, (pending) => pending.maybeError)).toEqual(Option.none())
  })

  it('re-fetches on a live change and ignores late responses for another account', () => {
    expect(update(loaded, Message.ReceivedLiveChange()).commands ?? []).toHaveLength(1)
    const other: TransactionsData = { ...data, account: account('trip', 'Trip'), transactions: [] }
    expect(update(loaded, Message.SucceededFetchTransactions({ accountId: 'trip', data: other })).model).toBe(loaded)
    expect(update(loaded, Message.FailedFetchTransactions({ accountId: 'trip', error: 'x' })).model).toBe(loaded)
  })

  it('closes a confirmation whose transaction was deleted elsewhere', () => {
    const asking = update(loaded, Message.ClickedTransaction({ transactionId: 'older' })).model
    const without: TransactionsData = { ...data, transactions: data.transactions.filter((entry) => entry.id !== 'older') }
    const refreshed = update(asking, Message.SucceededFetchTransactions({ accountId: 'car', data: without })).model
    expect(refreshed.maybePendingDelete).toEqual(Option.none())
  })
})
