import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import type { Account } from '../../../shared/entities'
import type { KeypadKey } from '../../ui'
import { AccountAsyncData, type Model, Message, amountCents, canSubmit, init, update } from '.'
import { keyboardIntentFromKey } from './amount-entry'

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

const commandNames = (result: { commands?: ReadonlyArray<{ name: string }> }) => (result.commands ?? []).map((c) => c.name)

// Port of RN hooks/useDepositReducer.test.ts, against the Foldkit update.
describe('deposit update: keypad (useDepositReducer)', () => {
  it('starts with an empty amount and fetches the account', () => {
    const result = init({ accountId: 'a1' })
    expect(result.model.amount).toBe('')
    expect(result.model.account._tag).toBe('Loading')
    expect(commandNames(result)).toEqual(['FetchAccount'])
  })

  it('appends digits', () => {
    expect(press(loaded(), '5').amount).toBe('5')
    expect(press(loaded('12'), '3').amount).toBe('123')
  })

  it('replaces a leading zero', () => {
    expect(press(loaded('0'), '5').amount).toBe('5')
  })

  it('adds a leading zero when starting with a decimal', () => {
    expect(press(loaded(), '.').amount).toBe('0.')
  })

  it('appends a decimal point once', () => {
    expect(press(loaded('12'), '.').amount).toBe('12.')
    expect(press(loaded('12.34'), '.').amount).toBe('12.34')
  })

  it('allows at most 2 decimal places', () => {
    expect(press(loaded('12.3'), '4').amount).toBe('12.34')
    expect(press(loaded('12.34'), '5').amount).toBe('12.34')
  })

  it('backspace removes the last character, and is a no-op when empty', () => {
    expect(press(loaded('123'), 'Backspace').amount).toBe('12')
    expect(press(loaded(), 'Backspace').amount).toBe('')
    expect(press(loaded('12.'), 'Backspace').amount).toBe('12')
  })

  it('converts the typed amount to integer cents', () => {
    expect(amountCents(loaded('12.34'))).toBe(1234)
    expect(amountCents(loaded('0.'))).toBe(0)
    expect(amountCents(loaded(''))).toBe(0)
  })
})

describe('deposit update: saving', () => {
  it('cannot submit without an amount or before the account loads', () => {
    expect(canSubmit(loaded(''))).toBe(false)
    expect(canSubmit(loaded('0.'))).toBe(false)
    expect(canSubmit({ ...loaded('5'), account: AccountAsyncData.Loading() })).toBe(false)
    expect(update(loaded(''), Message.ClickedSave()).commands ?? []).toHaveLength(0)
  })

  it('submits integer cents and disables further submits while saving', () => {
    const result = update(loaded('25.5'), Message.ClickedSave())
    expect(result.model.isSaving).toBe(true)
    expect(result.commands?.[0]?.name).toBe('CreateDeposit')
    expect(result.commands?.[0]?.args).toEqual({ accountId: 'a1', amountCents: 2550 })
    expect(canSubmit(result.model)).toBe(false)
    expect(update(result.model, Message.ClickedSave()).commands ?? []).toHaveLength(0)
    expect(press(result.model, '9').amount).toBe('25.5')
  })

  it('navigates back after success', () => {
    const saving = update(loaded('5'), Message.ClickedSave()).model
    expect(commandNames(update(saving, Message.SucceededCreateDeposit()))).toEqual(['NavigateBack'])
  })

  it('shows the server message on failure, re-enables saving, and refreshes the balance', () => {
    const saving = update(loaded('5'), Message.ClickedSave()).model
    const failed = update(saving, Message.FailedCreateDeposit({ error: 'This account is archived' }))
    expect(failed.model.isSaving).toBe(false)
    expect(failed.model.maybeSubmitError).toEqual(Option.some('This account is archived'))
    expect(commandNames(failed)).toEqual(['FetchAccount'])
    expect(press(failed.model, '1').maybeSubmitError).toEqual(Option.none())
  })

  it('closes on ✕ / Escape', () => {
    expect(commandNames(update(loaded(), Message.ClickedClose()))).toEqual(['NavigateBack'])
  })
})

describe('keyboardIntentFromKey', () => {
  it('maps digits, separators, deletion, Enter and Escape', () => {
    expect(keyboardIntentFromKey('7')).toEqual(Option.some({ _tag: 'Key', key: '7' }))
    expect(keyboardIntentFromKey('.')).toEqual(Option.some({ _tag: 'Key', key: '.' }))
    expect(keyboardIntentFromKey(',')).toEqual(Option.some({ _tag: 'Key', key: '.' }))
    expect(keyboardIntentFromKey('Backspace')).toEqual(Option.some({ _tag: 'Key', key: 'Backspace' }))
    expect(keyboardIntentFromKey('Delete')).toEqual(Option.some({ _tag: 'Key', key: 'Backspace' }))
    expect(keyboardIntentFromKey('Enter')).toEqual(Option.some({ _tag: 'Submit' }))
    expect(keyboardIntentFromKey('Escape')).toEqual(Option.some({ _tag: 'Cancel' }))
  })

  it('ignores other keys', () => {
    expect(keyboardIntentFromKey('a')).toEqual(Option.none())
    expect(keyboardIntentFromKey('Tab')).toEqual(Option.none())
  })
})

describe('deposit update: late responses', () => {
  it('ignores an account fetched for a previous route', () => {
    const start = init({ accountId: 'a1' }).model
    const other = { ...account, id: 'b2', name: 'Other' }
    expect(update(start, Message.SucceededFetchAccount({ account: other })).model.account._tag).toBe('Loading')
    expect(update(start, Message.FailedFetchAccount({ accountId: 'b2', error: 'x' })).model.account._tag).toBe('Loading')
    expect(update(start, Message.SucceededFetchAccount({ account })).model.account._tag).toBe('Success')
  })
})
