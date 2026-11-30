import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import { ValidationMessage } from '../../../shared/api'
import type { Account } from '../../../shared/entities'
import { Message, init, update } from '.'

const commandNames = (result: { commands?: ReadonlyArray<{ name: string }> }) => (result.commands ?? []).map((c) => c.name)

const account: Account = {
  id: 'new1',
  name: 'Bike',
  targetCents: 0,
  goalEnabled: false,
  archivedAt: Option.none(),
  createdAt: 0,
  updatedAt: 0,
  balanceCents: 0,
}

describe('new account update', () => {
  it('starts blank with the goal off (RN new.tsx) and focuses the name', () => {
    const start = init()
    expect(start.model.form).toEqual({ name: '', goalEnabled: false, targetAmount: '', initialBalance: '' })
    expect(commandNames(start)).toEqual(['FocusName'])
  })

  it('marks the attempt instead of saving an invalid form', () => {
    const result = update(init().model, Message.SubmittedForm())
    expect(result.model.hasAttemptedSave).toBe(true)
    expect(result.model.isSaving).toBe(false)
    expect(commandNames(result)).toEqual([])
  })

  it('creates the account and opens it', () => {
    let model = init().model
    model = update(model, Message.ChangedName({ value: 'Bike' })).model
    model = update(model, Message.ChangedInitialBalance({ value: '20' })).model
    const saving = update(model, Message.SubmittedForm())
    expect(saving.model.isSaving).toBe(true)
    expect(commandNames(saving)).toEqual(['CreateAccount'])
    expect(commandNames(update(saving.model, Message.SubmittedForm()))).toEqual([])
    expect(commandNames(update(saving.model, Message.SucceededCreateAccount({ account })))).toEqual(['NavigateToAccount'])
  })

  it('shows a server rejection on its field and clears it on edit', () => {
    let model = update(init().model, Message.ChangedName({ value: 'Bike' })).model
    model = update(model, Message.SubmittedForm()).model
    model = update(
      model,
      Message.FailedCreateAccount({ error: { message: ValidationMessage.nameRequired, maybeField: Option.some('name') } }),
    ).model
    expect(model.isSaving).toBe(false)
    expect(Option.isSome(model.maybeServerError)).toBe(true)
    expect(update(model, Message.ChangedName({ value: 'Bikes' })).model.maybeServerError).toEqual(Option.none())
  })

  it('closes straight away when untouched', () => {
    expect(commandNames(update(init().model, Message.ClickedClose()))).toEqual(['NavigateBack'])
  })

  it('asks to discard when touched', () => {
    const touched = update(init().model, Message.ToggledGoal()).model
    const asked = update(touched, Message.ClickedClose())
    expect(asked.model.isConfirmingDiscard).toBe(true)
    expect(commandNames(asked)).toEqual(['FocusDialog'])
    expect(update(asked.model, Message.ClickedKeepEditing()).model.isConfirmingDiscard).toBe(false)
    expect(commandNames(update(asked.model, Message.ClickedDiscard()))).toEqual(['NavigateBack'])
  })
})
