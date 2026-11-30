import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import type { Account } from '../../../shared/entities'
import { ArchivedAsyncData, Message, init, update } from '.'

const commandNames = (result: { commands?: ReadonlyArray<{ name: string }> }) => (result.commands ?? []).map((c) => c.name)

const make = (id: string): Account => ({
  id,
  name: `Account ${id}`,
  targetCents: 0,
  goalEnabled: false,
  archivedAt: Option.some(1),
  createdAt: 0,
  updatedAt: 0,
  balanceCents: 100,
})

const loaded = () => update(init().model, Message.SucceededFetchArchived({ accounts: [make('a'), make('b')] })).model

describe('archived update', () => {
  it('fetches on init', () => {
    const start = init()
    expect(start.model.accounts._tag).toBe('Loading')
    expect(commandNames(start)).toEqual(['FetchArchived'])
  })

  it('restores after confirming and drops the row', () => {
    const asked = update(loaded(), Message.ClickedRestore({ account: make('a') }))
    expect(Option.map(asked.model.maybeConfirmation, (c) => c._tag)).toEqual(Option.some('ConfirmRestore'))
    const running = update(asked.model, Message.ConfirmedRestore())
    expect(commandNames(running)).toEqual(['RestoreAccount'])
    expect(running.model.maybePendingId).toEqual(Option.some('a'))
    const done = update(running.model, Message.SucceededRemoveAccount({ id: 'a' })).model
    expect(done.accounts).toEqual(ArchivedAsyncData.Success({ data: [make('b')] }))
    expect(done.maybePendingId).toEqual(Option.none())
  })

  it('deletes after confirming; cancel does nothing', () => {
    const asked = update(loaded(), Message.ClickedDelete({ account: make('b') })).model
    expect(commandNames(update(asked, Message.DismissedConfirmation()))).toEqual([])
    expect(commandNames(update(asked, Message.ConfirmedDelete()))).toEqual(['DeleteAccount'])
  })

  it('ignores a confirm for the other action and blocks new ones while busy', () => {
    const asked = update(loaded(), Message.ClickedDelete({ account: make('b') })).model
    expect(commandNames(update(asked, Message.ConfirmedRestore()))).toEqual([])
    const running = update(asked, Message.ConfirmedDelete()).model
    expect(update(running, Message.ClickedRestore({ account: make('a') })).model.maybeConfirmation).toEqual(Option.none())
  })

  it('reaches the empty state after the last row goes', () => {
    const one = update(init().model, Message.SucceededFetchArchived({ accounts: [make('a')] })).model
    const done = update(one, Message.SucceededRemoveAccount({ id: 'a' })).model
    expect(done.accounts).toEqual(ArchivedAsyncData.Success({ data: [] }))
  })

  it('shows a failed mutation', () => {
    const running = update(update(loaded(), Message.ClickedDelete({ account: make('a') })).model, Message.ConfirmedDelete()).model
    const failed = update(running, Message.FailedMutation({ error: 'Boom' })).model
    expect(failed.maybeActionError).toEqual(Option.some('Boom'))
    expect(failed.maybePendingId).toEqual(Option.none())
  })
})
