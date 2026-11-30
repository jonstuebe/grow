import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import type { Account } from '../../../shared/entities'
import {
  AccountsAsyncData,
  type Model,
  Message,
  canSubmit,
  init,
  initialModel,
  maybeAmountError,
  update,
} from '.'

const account = (id: string, balanceCents: number): Account => ({
  id,
  name: id.toUpperCase(),
  targetCents: 0,
  goalEnabled: false,
  archivedAt: Option.none(),
  createdAt: 0,
  updatedAt: 0,
  balanceCents,
})

const accounts = [account('a', 100_000), account('b', 5_000), account('c', 0)]

const loaded = (overrides: Partial<Model> = {}): Model => ({
  ...initialModel,
  accounts: AccountsAsyncData.Success({ data: accounts }),
  ...overrides,
})

const type = (model: Model, value: string): Model => update(model, Message.ChangedAmount({ value })).model

const select = (model: Model, side: 'From' | 'To', accountId: string): Model =>
  update(model, Message.SelectedAccount({ side, accountId })).model

const names = (result: { commands?: ReadonlyArray<{ name: string }> }) => (result.commands ?? []).map((c) => c.name)

// Port of RN hooks/useTransferReducer.test.ts, against the Foldkit update.
describe('transfer update (useTransferReducer)', () => {
  it('starts with nothing selected, empty amount, and fetches accounts', () => {
    const result = init()
    expect(result.model.maybeFromId).toEqual(Option.none())
    expect(result.model.maybeToId).toEqual(Option.none())
    expect(result.model.amount).toBe('')
    expect(names(result)).toEqual(['FetchAccounts'])
  })

  it('sets From, from none and from an existing value', () => {
    const first = select(loaded(), 'From', 'a')
    expect(first.maybeFromId).toEqual(Option.some('a'))
    expect(select(first, 'From', 'c').maybeFromId).toEqual(Option.some('c'))
  })

  it('sets To, from none and from an existing value', () => {
    const first = select(loaded(), 'To', 'b')
    expect(first.maybeToId).toEqual(Option.some('b'))
    expect(select(first, 'To', 'c').maybeToId).toEqual(Option.some('c'))
  })

  it('swaps when both are set', () => {
    const model = loaded({ maybeFromId: Option.some('a'), maybeToId: Option.some('b') })
    const swapped = update(model, Message.ClickedSwap()).model
    expect(swapped.maybeFromId).toEqual(Option.some('b'))
    expect(swapped.maybeToId).toEqual(Option.some('a'))
  })

  it('does not swap unless both are set', () => {
    const onlyTo = loaded({ maybeToId: Option.some('b') })
    expect(update(onlyTo, Message.ClickedSwap()).model).toBe(onlyTo)
    const onlyFrom = loaded({ maybeFromId: Option.some('a') })
    expect(update(onlyFrom, Message.ClickedSwap()).model).toBe(onlyFrom)
    const neither = loaded()
    expect(update(neither, Message.ClickedSwap()).model).toBe(neither)
  })

  it('cleans typed amounts with the RN reducer rules', () => {
    expect(type(loaded(), '5').amount).toBe('5')
    expect(type(loaded(), '123').amount).toBe('123')
    expect(type(loaded(), '05').amount).toBe('5')
    expect(type(loaded(), '.').amount).toBe('0.')
    expect(type(loaded(), '12.').amount).toBe('12.')
    expect(type(loaded(), '12.34.').amount).toBe('12.34')
    expect(type(loaded(), '12.345').amount).toBe('12.34')
    expect(type(loaded(), '').amount).toBe('')
    expect(type(loaded(), '$1,000.50').amount).toBe('1000.50')
    expect(type(loaded(), '12,5').amount).toBe('12.5')
    expect(type(loaded(), 'abc').amount).toBe('')
  })

  it('clears a server error when the amount changes', () => {
    const model = loaded({ amount: '5', maybeSubmitError: Option.some('Insufficient funds') })
    expect(type(model, '6').maybeSubmitError).toEqual(Option.none())
  })

  it('ignores typing while saving', () => {
    expect(type(loaded({ amount: '5', isSaving: true }), '6').amount).toBe('5')
  })
})

describe('transfer: same-account prevention', () => {
  it('picking the To account as From swaps them', () => {
    const model = select(loaded({ maybeFromId: Option.some('a'), maybeToId: Option.some('b') }), 'From', 'b')
    expect(model.maybeFromId).toEqual(Option.some('b'))
    expect(model.maybeToId).toEqual(Option.some('a'))
  })

  it('picking the From account as To swaps them', () => {
    const model = select(loaded({ maybeFromId: Option.some('a'), maybeToId: Option.some('b') }), 'To', 'a')
    expect(model.maybeFromId).toEqual(Option.some('b'))
    expect(model.maybeToId).toEqual(Option.some('a'))
  })

  it('picking the From account as To with no To yet moves it', () => {
    const model = select(loaded({ maybeFromId: Option.some('a') }), 'To', 'a')
    expect(model.maybeFromId).toEqual(Option.none())
    expect(model.maybeToId).toEqual(Option.some('a'))
  })
})

describe('transfer: picker', () => {
  it('opens, toggles and closes', () => {
    const open = update(loaded(), Message.ClickedPicker({ side: 'To' })).model
    expect(open.maybeOpenPicker).toEqual(Option.some('To'))
    expect(update(open, Message.ClickedPicker({ side: 'To' })).model.maybeOpenPicker).toEqual(Option.none())
    expect(update(open, Message.ClickedPicker({ side: 'From' })).model.maybeOpenPicker).toEqual(Option.some('From'))
    expect(update(open, Message.DismissedPicker()).model.maybeOpenPicker).toEqual(Option.none())
    expect(select(open, 'To', 'b').maybeOpenPicker).toEqual(Option.none())
  })

  it('Escape closes an open picker instead of leaving the page', () => {
    const open = loaded({ maybeOpenPicker: Option.some('From') })
    const result = update(open, Message.PressedEscape())
    expect(result.model.maybeOpenPicker).toEqual(Option.none())
    expect(names(result)).toEqual([])
    expect(names(update(loaded(), Message.PressedEscape()))).toEqual(['NavigateBack'])
  })

  it('ignores Enter while a picker is open', () => {
    const open = loaded({
      maybeOpenPicker: Option.some('To'),
      maybeFromId: Option.some('a'),
      maybeToId: Option.some('b'),
      amount: '5',
    })
    expect(names(update(open, Message.ClickedSave()))).toEqual([])
  })
})

describe('transfer: prefill from ?from=', () => {
  it('preselects From when the id is an active account', () => {
    const result = update(initialModel, Message.SucceededFetchAccounts({ accounts, maybeFromQuery: Option.some('b') }))
    expect(result.model.maybeFromId).toEqual(Option.some('b'))
    expect(result.model.maybeToId).toEqual(Option.none())
  })

  it('also preselects To when there are exactly two accounts', () => {
    const two = accounts.slice(0, 2)
    const result = update(initialModel, Message.SucceededFetchAccounts({ accounts: two, maybeFromQuery: Option.some('a') }))
    expect(result.model.maybeFromId).toEqual(Option.some('a'))
    expect(result.model.maybeToId).toEqual(Option.some('b'))
  })

  it('ignores unknown ids and keeps an existing selection on refetch', () => {
    const unknown = update(initialModel, Message.SucceededFetchAccounts({ accounts, maybeFromQuery: Option.some('zzz') }))
    expect(unknown.model.maybeFromId).toEqual(Option.none())
    const chosen = loaded({ maybeFromId: Option.some('c') })
    const refetched = update(chosen, Message.SucceededFetchAccounts({ accounts, maybeFromQuery: Option.some('a') }))
    expect(refetched.model.maybeFromId).toEqual(Option.some('c'))
  })
})

describe('transfer: validation and saving', () => {
  const ready = loaded({ maybeFromId: Option.some('a'), maybeToId: Option.some('b'), amount: '250.75' })

  it('shows insufficient funds instantly from the From balance', () => {
    const model = loaded({ maybeFromId: Option.some('b'), maybeToId: Option.some('a'), amount: '50.01' })
    expect(maybeAmountError(model)).toEqual(Option.some('Insufficient funds'))
    expect(canSubmit(model)).toBe(false)
    expect(names(update(model, Message.ClickedSave()))).toEqual([])
  })

  it('hides amount errors until something is typed (RN)', () => {
    expect(maybeAmountError(loaded({ maybeFromId: Option.some('a'), maybeToId: Option.some('b') }))).toEqual(Option.none())
  })

  it('submits a transfer in cents and blocks double submits', () => {
    const result = update(ready, Message.ClickedSave())
    expect(result.model.isSaving).toBe(true)
    expect(result.commands?.[0]?.name).toBe('CreateTransfer')
    expect(result.commands?.[0]?.args).toEqual({ accountId: 'a', relatedAccountId: 'b', amountCents: 25_075 })
    expect(canSubmit(result.model)).toBe(false)
    expect(names(update(result.model, Message.ClickedSave()))).toEqual([])
  })

  it('navigates back on success', () => {
    const saving = update(ready, Message.ClickedSave()).model
    expect(names(update(saving, Message.SucceededCreateTransfer()))).toEqual(['NavigateBack'])
  })

  it('shows the server message on 422 and refetches balances', () => {
    const saving = update(ready, Message.ClickedSave()).model
    const failed = update(saving, Message.FailedCreateTransfer({ error: 'Insufficient funds' }))
    expect(failed.model.isSaving).toBe(false)
    expect(maybeAmountError(failed.model)).toEqual(Option.some('Insufficient funds'))
    expect(names(failed)).toEqual(['FetchAccounts'])
  })
})
