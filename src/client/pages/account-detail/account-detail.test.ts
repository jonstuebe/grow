import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import type { Account } from '../../../shared/entities'
import { DetailAsyncData, Message, init, isDirty, update, type Model } from '.'

const account: Account = {
  id: 'a1',
  name: 'Vacation',
  targetCents: 100000,
  goalEnabled: true,
  archivedAt: Option.none(),
  createdAt: 0,
  updatedAt: 0,
  balanceCents: 2550,
}

const loaded = (acc: Account = account): Model =>
  update(init({ accountId: acc.id }).model, Message.SucceededFetchAccount({ accountId: acc.id, data: { account: acc, activeAccountCount: 2 } })).model

const commandNames = (result: { commands?: ReadonlyArray<{ name: string }> }) => (result.commands ?? []).map((c) => c.name)

describe('account detail update', () => {
  it('fetches on init and fills the form on success', () => {
    const start = init({ accountId: 'a1' })
    expect(start.model.data._tag).toBe('Loading')
    expect(commandNames(start)).toEqual(['FetchAccount'])
    const model = loaded()
    expect(model.form.name).toBe('Vacation')
    expect(model.form.targetAmount).toBe('1,000')
    expect(isDirty(model)).toBe(false)
  })

  it('remembers a 404 so the page can show not-found', () => {
    const result = update(init({ accountId: 'x' }).model, Message.FailedFetchAccount({ accountId: 'x', error: { isNotFound: true, message: 'Account not found' } }))
    expect(result.model.data).toEqual(DetailAsyncData.Failure({ error: { isNotFound: true, message: 'Account not found' } }))
  })

  it('does not save when nothing changed', () => {
    expect(commandNames(update(loaded(), Message.SubmittedForm()))).toEqual([])
  })

  it('shows errors instead of saving an invalid form', () => {
    const edited = update(loaded(), Message.ChangedTargetAmount({ value: '' })).model
    const result = update(edited, Message.SubmittedForm())
    expect(result.model.hasAttemptedSave).toBe(true)
    expect(commandNames(result)).toEqual([])
  })

  it('saves a valid change and resyncs from the server', () => {
    const edited = update(loaded(), Message.ChangedName({ value: 'Trip' })).model
    const saving = update(edited, Message.SubmittedForm())
    expect(saving.model.isSaving).toBe(true)
    expect(commandNames(saving)).toEqual(['SaveAccount'])
    const saved = update(saving.model, Message.SucceededSave({ account: { ...account, name: 'Trip' } })).model
    expect(saved.isSaving).toBe(false)
    expect(isDirty(saved)).toBe(false)
    expect(Option.map(Option.fromNullishOr(saved.data._tag === 'Success' ? saved.data.data : null), (d) => d.account.name)).toEqual(
      Option.some('Trip'),
    )
  })

  it('keeps the edit and shows the server error when a save fails', () => {
    const edited = update(loaded(), Message.ChangedName({ value: 'Trip' })).model
    const failed = update(update(edited, Message.SubmittedForm()).model, Message.FailedSave({ error: { message: 'Nope', maybeField: Option.none() } })).model
    expect(failed.form.name).toBe('Trip')
    expect(failed.maybeServerError).toEqual(Option.some({ message: 'Nope', maybeField: Option.none() }))
  })

  describe('unsaved changes (RN useUnsavedChangesWarning)', () => {
    it('leaves right away when clean', () => {
      expect(commandNames(update(loaded(), Message.ClickedBack()))).toEqual(['NavigateBack'])
    })

    it('asks before leaving when dirty, and stays on "Don\'t leave"', () => {
      const dirty = update(loaded(), Message.ToggledGoal()).model
      const asked = update(dirty, Message.ClickedLeaveTo({ href: '/accounts/a1/deposit' }))
      expect(Option.map(asked.model.maybeDialog, (d) => d._tag)).toEqual(Option.some('DiscardChanges'))
      expect(commandNames(asked)).toEqual(['FocusDialog'])
      const kept = update(asked.model, Message.ClickedKeepEditing())
      expect(kept.model.maybeDialog).toEqual(Option.none())
      expect(commandNames(kept)).toEqual([])
    })

    it('goes where it was headed on Discard', () => {
      const dirty = update(loaded(), Message.ToggledGoal()).model
      const asked = update(dirty, Message.ClickedLeaveTo({ href: '/accounts/a1/deposit' })).model
      expect(commandNames(update(asked, Message.ClickedDiscard()))).toEqual(['NavigateTo'])
      const askedBack = update(dirty, Message.ClickedBack()).model
      expect(commandNames(update(askedBack, Message.ClickedDiscard()))).toEqual(['NavigateBack'])
    })
  })

  describe('archive / restore / delete', () => {
    it('archives only after confirming, then goes back', () => {
      const asked = update(loaded(), Message.ClickedArchive()).model
      expect(Option.map(asked.maybeDialog, (d) => d._tag)).toEqual(Option.some('ConfirmArchive'))
      const running = update(asked, Message.ConfirmedArchive())
      expect(running.model.isMutating).toBe(true)
      expect(running.model.maybeDialog).toEqual(Option.none())
      expect(commandNames(running)).toEqual(['ArchiveAccount'])
      expect(commandNames(update(running.model, Message.SucceededLeavingMutation()))).toEqual(['NavigateBack'])
    })

    it('deletes from the action sheet and can be cancelled', () => {
      const asked = update(loaded(), Message.ClickedDelete()).model
      expect(Option.map(asked.maybeDialog, (d) => d._tag)).toEqual(Option.some('ConfirmDelete'))
      expect(update(asked, Message.DismissedDialog()).model.maybeDialog).toEqual(Option.none())
      expect(commandNames(update(asked, Message.ConfirmedDelete()))).toEqual(['DeleteAccount'])
    })

    it('restores an archived account in place', () => {
      const archived = loaded({ ...account, archivedAt: Option.some(5) })
      expect(isDirty(update(archived, Message.ToggledGoal()).model)).toBe(false)
      const running = update(update(archived, Message.ClickedRestore()).model, Message.ConfirmedRestore())
      expect(commandNames(running)).toEqual(['RestoreAccount'])
      const restored = update(running.model, Message.SucceededRestore({ account })).model
      expect(restored.isMutating).toBe(false)
      expect(restored.data._tag === 'Success' && restored.data.data.activeAccountCount).toBe(3)
    })

    it('shows a failed mutation', () => {
      const running = update(update(loaded(), Message.ClickedDelete()).model, Message.ConfirmedDelete()).model
      const failed = update(running, Message.FailedMutation({ error: 'Could not reach the server' })).model
      expect(failed.isMutating).toBe(false)
      expect(failed.maybeActionError).toEqual(Option.some('Could not reach the server'))
    })
  })

  describe('live updates and late responses', () => {
    it('re-fetches on a live change', () => {
      expect(commandNames(update(loaded(), Message.ReceivedLiveChange()))).toEqual(['FetchAccount'])
    })

    it('refreshes balance but keeps unsaved edits', () => {
      const dirty = update(loaded(), Message.ChangedName({ value: 'Trip' })).model
      const refreshed = update(
        dirty,
        Message.SucceededFetchAccount({ accountId: 'a1', data: { account: { ...account, balanceCents: 9900 }, activeAccountCount: 2 } }),
      ).model
      expect(refreshed.form.name).toBe('Trip')
      expect(refreshed.data._tag === 'Success' && refreshed.data.data.account.balanceCents).toBe(9900)
    })

    it('updates the form from the server when there are no edits', () => {
      const refreshed = update(
        loaded(),
        Message.SucceededFetchAccount({ accountId: 'a1', data: { account: { ...account, name: 'Renamed' }, activeAccountCount: 2 } }),
      ).model
      expect(refreshed.form.name).toBe('Renamed')
    })

    it('ignores a late response for another account', () => {
      const other = { ...account, id: 'b2', name: 'Other' }
      const result = update(loaded(), Message.SucceededFetchAccount({ accountId: 'b2', data: { account: other, activeAccountCount: 2 } }))
      expect(result.model.form.name).toBe('Vacation')
      expect(result.model.data._tag === 'Success' && result.model.data.data.account.id).toBe('a1')
      const failed = update(loaded(), Message.FailedFetchAccount({ accountId: 'b2', error: { isNotFound: true, message: 'x' } }))
      expect(failed.model.data._tag).toBe('Success')
    })

    it('shows not-found when the account was deleted elsewhere', () => {
      const result = update(loaded(), Message.FailedFetchAccount({ accountId: 'a1', error: { isNotFound: true, message: 'Account not found' } }))
      expect(result.model.data._tag).toBe('Failure')
    })
  })
})
