import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import type { Account } from '../../../shared/entities'
import type { KeypadKey } from '../../ui'
import {
  AccountAsyncData,
  type Model,
  Message,
  canSubmit,
  hasInsufficientFunds,
  init,
  maybeAmountError,
  update,
} from '.'

const account: Account = {
  id: 'a1',
  name: 'Vacation',
  targetCents: 100_000,
  goalEnabled: true,
  archivedAt: Option.none(),
  createdAt: 0,
  updatedAt: 0,
  balanceCents: 10_000,
}

const loaded = (amount = ''): Model => ({
  ...init({ accountId: 'a1' }).model,
  account: AccountAsyncData.Success({ data: account }),
  amount,
})

const press = (model: Model, ...keys: ReadonlyArray<KeypadKey>): Model =>
  keys.reduce((current, key) => update(current, Message.PressedKey({ key })).model, model)

// Port of RN hooks/useWithdrawalReducer.test.ts, against the Foldkit update.
describe('withdraw update: keypad (useWithdrawalReducer)', () => {
  it('starts with an empty amount', () => {
    expect(init({ accountId: 'a1' }).model.amount).toBe('')
  })

  it('appends digits and replaces a leading zero', () => {
    expect(press(loaded(), '5').amount).toBe('5')
    expect(press(loaded('12'), '3').amount).toBe('123')
    expect(press(loaded('0'), '5').amount).toBe('5')
  })

  it('handles the decimal point', () => {
    expect(press(loaded(), '.').amount).toBe('0.')
    expect(press(loaded('12'), '.').amount).toBe('12.')
    expect(press(loaded('12.34'), '.').amount).toBe('12.34')
  })

  it('limits decimals to 2', () => {
    expect(press(loaded('12.3'), '4').amount).toBe('12.34')
    expect(press(loaded('12.34'), '5').amount).toBe('12.34')
  })

  it('handles backspace', () => {
    expect(press(loaded('123'), 'Backspace').amount).toBe('12')
    expect(press(loaded(), 'Backspace').amount).toBe('')
    expect(press(loaded('12.'), 'Backspace').amount).toBe('12')
  })
})

// RN app/withdrawal.tsx: hasInsufficientFunds / isValid.
describe('withdraw validation', () => {
  it('flags amounts above the balance instantly', () => {
    expect(hasInsufficientFunds(loaded('100.01'))).toBe(true)
    expect(maybeAmountError(loaded('100.01'))).toEqual(Option.some('Insufficient funds'))
    expect(canSubmit(loaded('100.01'))).toBe(false)
  })

  it('allows withdrawing exactly the balance', () => {
    expect(hasInsufficientFunds(loaded('100'))).toBe(false)
    expect(maybeAmountError(loaded('100'))).toEqual(Option.none())
    expect(canSubmit(loaded('100'))).toBe(true)
  })

  it('requires an amount > 0 and a loaded account', () => {
    expect(canSubmit(loaded(''))).toBe(false)
    expect(canSubmit(loaded('0.0'))).toBe(false)
    expect(canSubmit({ ...loaded('5'), account: AccountAsyncData.Loading() })).toBe(false)
  })

  it('does not submit while insufficient', () => {
    expect(update(loaded('200'), Message.ClickedSave()).commands ?? []).toHaveLength(0)
  })
})

describe('withdraw update: saving', () => {
  it('submits integer cents once', () => {
    const result = update(loaded('12.34'), Message.ClickedSave())
    expect(result.model.isSaving).toBe(true)
    expect(result.commands?.[0]?.name).toBe('CreateWithdrawal')
    expect(result.commands?.[0]?.args).toEqual({ accountId: 'a1', amountCents: 1234 })
    expect(update(result.model, Message.ClickedSave()).commands ?? []).toHaveLength(0)
  })

  it('shows the server 422 message and refetches the balance', () => {
    const saving = update(loaded('50'), Message.ClickedSave()).model
    const failed = update(saving, Message.FailedCreateWithdrawal({ error: 'Insufficient funds' }))
    expect(failed.model.isSaving).toBe(false)
    expect(maybeAmountError(failed.model)).toEqual(Option.some('Insufficient funds'))
    expect((failed.commands ?? []).map((c) => c.name)).toEqual(['FetchAccount'])
  })

  it('navigates back after success', () => {
    const saving = update(loaded('5'), Message.ClickedSave()).model
    expect((update(saving, Message.SucceededCreateWithdrawal()).commands ?? []).map((c) => c.name)).toEqual([
      'NavigateBack',
    ])
  })
})

describe('withdraw update: late responses', () => {
  it('ignores an account fetched for a previous route', () => {
    const start = init({ accountId: account.id }).model
    const other = { ...account, id: 'other-account' }
    expect(update(start, Message.SucceededFetchAccount({ account: other })).model.account._tag).toBe('Loading')
    expect(update(start, Message.FailedFetchAccount({ accountId: 'other-account', error: 'x' })).model.account._tag).toBe('Loading')
    expect(update(start, Message.SucceededFetchAccount({ account })).model.account._tag).toBe('Success')
  })
})
