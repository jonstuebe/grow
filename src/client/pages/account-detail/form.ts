import { Option, Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'

import { type CreateAccountRequest, type UpdateAccountRequest, ValidationMessage } from '../../../shared/api'
import type { Account } from '../../../shared/entities'
import { type Cents, centsToAmountString, parseAmountToCents } from '../../../shared/money'
import * as Ui from '../../ui'

import './form.css'

/**
 * The account form shared by `/new` and `/accounts/:id`: a port of the RN
 * `useAccountDetailReducer` (state + setters), the validation the RN screens
 * did implicitly (plus the server's copy), dirty checks for the
 * unsaved-changes prompt, and the iOS form-row views (`FormField`).
 *
 * Amount fields hold the string the person typed; they are only turned into
 * integer cents with `parseAmountToCents` when validating or saving.
 */

// STATE

export const AccountForm = Schema.Struct({
  name: Schema.String,
  goalEnabled: Schema.Boolean,
  targetAmount: Schema.String,
  initialBalance: Schema.String,
})
export type AccountForm = typeof AccountForm.Type

/** RN `initialAccountDetailState`. */
export const initialAccountForm: AccountForm = {
  name: '',
  goalEnabled: true,
  targetAmount: '',
  initialBalance: '',
}

/** The blank form `/new` starts with (RN `new.tsx` passes goalEnabled: false). */
export const emptyNewAccountForm: AccountForm = { ...initialAccountForm, goalEnabled: false }

// REDUCER (RN accountDetailReducer)

export const setName = (form: AccountForm, name: string): AccountForm => ({ ...form, name })
export const setGoalEnabled = (form: AccountForm, goalEnabled: boolean): AccountForm => ({ ...form, goalEnabled })
export const setTargetAmount = (form: AccountForm, targetAmount: string): AccountForm => ({ ...form, targetAmount })
export const setInitialBalance = (form: AccountForm, initialBalance: string): AccountForm => ({
  ...form,
  initialBalance,
})
/** RN `INITIALIZE`: replaces the whole state. */
export const initialize = (_form: AccountForm, next: AccountForm): AccountForm => ({ ...next })

/** The text a target field shows for a stored goal (`""` when there is none). */
export const targetAmountText = (targetCents: Cents): string => (targetCents > 0 ? centsToAmountString(targetCents) : '')

/** Form state for editing an existing account (RN `[id].tsx` initialize effect). */
export const fromAccount = (account: Account): AccountForm => ({
  name: account.name,
  goalEnabled: account.goalEnabled,
  targetAmount: targetAmountText(account.targetCents),
  initialBalance: centsToAmountString(account.balanceCents),
})

// VALIDATION

export const InvalidAmountMessage = 'Please enter a valid amount'

export const FormField = Schema.Literals(['name', 'targetAmount', 'initialBalance'])
export type FormField = typeof FormField.Type

/** A rejected save: the server's message and, when it names one, the form field at fault. */
export const ServerError = Schema.Struct({
  message: Schema.String,
  maybeField: Schema.Option(FormField),
})
export type ServerError = typeof ServerError.Type

export type FormErrors = Readonly<Record<FormField, Option.Option<string>>>

const isBlank = (text: string): boolean => text.trim() === ''

const nameError = (form: AccountForm): Option.Option<string> =>
  isBlank(form.name) ? Option.some(ValidationMessage.nameRequired) : Option.none()

const targetError = (form: AccountForm): Option.Option<string> => {
  if (!form.goalEnabled) {
    return Option.none()
  }
  if (isBlank(form.targetAmount)) {
    return Option.some(ValidationMessage.targetRequired)
  }
  return Option.match(parseAmountToCents(form.targetAmount), {
    onNone: () => Option.some(InvalidAmountMessage),
    onSome: (cents) => (cents > 0 ? Option.none() : Option.some(ValidationMessage.targetRequired)),
  })
}

const initialBalanceError = (form: AccountForm): Option.Option<string> =>
  isBlank(form.initialBalance) || Option.isSome(parseAmountToCents(form.initialBalance))
    ? Option.none()
    : Option.some(InvalidAmountMessage)

/** Per-field errors. `initialBalance` is only checked when the field is shown (`/new`). */
export const validate = (form: AccountForm, options: { withInitialBalance: boolean }): FormErrors => ({
  name: nameError(form),
  targetAmount: targetError(form),
  initialBalance: options.withInitialBalance ? initialBalanceError(form) : Option.none(),
})

export const hasErrors = (errors: FormErrors): boolean =>
  Option.isSome(errors.name) || Option.isSome(errors.targetAmount) || Option.isSome(errors.initialBalance)

/** Maps a server error's `field` onto a form field. */
export const fieldFromServer = (field: string): Option.Option<FormField> => {
  if (field === 'name') return Option.some('name')
  if (field === 'targetCents') return Option.some('targetAmount')
  if (field === 'initialBalanceCents') return Option.some('initialBalance')
  return Option.none()
}

const centsOrZero = (text: string): Cents => Option.getOrElse(parseAmountToCents(text), () => 0)

/** The create request, or `None` while the form is invalid. */
export const toCreateRequest = (form: AccountForm): Option.Option<CreateAccountRequest> => {
  if (hasErrors(validate(form, { withInitialBalance: true }))) {
    return Option.none()
  }
  const initialBalanceCents = centsOrZero(form.initialBalance)
  return Option.some({
    name: form.name.trim(),
    goalEnabled: form.goalEnabled,
    targetCents: form.goalEnabled ? centsOrZero(form.targetAmount) : 0,
    ...(initialBalanceCents > 0 ? { initialBalanceCents } : {}),
  })
}

/**
 * The PATCH body, or `None` while the form is invalid. Turning the goal off
 * keeps the stored target, so turning it back on later restores it.
 */
export const toUpdateRequest = (form: AccountForm, account: Account): Option.Option<UpdateAccountRequest> => {
  if (hasErrors(validate(form, { withInitialBalance: false }))) {
    return Option.none()
  }
  return Option.some({
    name: form.name.trim(),
    goalEnabled: form.goalEnabled,
    targetCents: form.goalEnabled ? centsOrZero(form.targetAmount) : account.targetCents,
  })
}

/** Turns an API failure into a {@link ServerError}. */
export const serverErrorFrom = (error: { message: string; maybeField: Option.Option<string> }): ServerError => ({
  message: error.message,
  maybeField: Option.flatMap(error.maybeField, fieldFromServer),
})

// DIRTY CHECKS (RN hasUnsavedChanges / hasChanges)

/** `/new`: any field touched. */
export const isNewFormDirty = (form: AccountForm): boolean =>
  form.name !== '' || form.initialBalance !== '' || form.goalEnabled !== false || form.targetAmount !== ''

/**
 * `/accounts/:id`: differs from the saved account. Amounts compare as cents,
 * so `"100"` vs `"100.00"` is not a change; the name compares trimmed, since
 * the server trims it.
 */
export const isEditFormDirty = (form: AccountForm, account: Account): boolean => {
  const isTargetChanged =
    form.goalEnabled &&
    Option.match(parseAmountToCents(form.targetAmount), {
      onNone: () => form.targetAmount !== targetAmountText(account.targetCents),
      onSome: (cents) => cents !== account.targetCents,
    })
  return form.name.trim() !== account.name || form.goalEnabled !== account.goalEnabled || isTargetChanged
}

// VIEW (RN components/form-field.tsx)

const errorId = (id: string): string => `${id}-error`

const errorView = <Message>(h: HtmlBuilder<Message>, id: string, maybeError: Option.Option<string>): ReadonlyArray<Html> =>
  Option.match(maybeError, {
    onNone: () => [],
    onSome: (error) => [h.p([h.Id(errorId(id)), h.Class('account-detail-field-error'), h.Role('alert')], [error])],
  })

/** A label + right-aligned text input row with a clear button, like `FormField`. */
export const textRow = <Message>(
  h: HtmlBuilder<Message>,
  config: {
    id: string
    label: string
    value: string
    placeholder: string
    onInput: (value: string) => Message
    onClear: Message
    maybeError: Option.Option<string>
    isAmount?: boolean
    isDisabled?: boolean
  },
): Html => {
  const isAmount = config.isAmount ?? false
  const isDisabled = config.isDisabled ?? false
  const hasError = Option.isSome(config.maybeError)
  return h.div(
    [h.Class('account-detail-field')],
    [
      h.div(
        [h.Class('ui-glass account-detail-field-row'), h.DataAttribute('invalid', String(hasError))],
        [
          h.label([h.For(config.id), h.Class('account-detail-field-label')], [config.label]),
          h.div(
            [h.Class('account-detail-field-group')],
            [
              ...(isAmount ? [h.span([h.Class('account-detail-field-addon'), h.AriaHidden(true)], ['$'])] : []),
              h.input([
                h.Id(config.id),
                h.Type('text'),
                h.Class('account-detail-field-input'),
                h.Value(config.value),
                h.Placeholder(config.placeholder),
                h.Disabled(isDisabled),
                h.AriaInvalid(hasError),
                ...(hasError ? [h.AriaDescribedBy(errorId(config.id))] : []),
                ...(isAmount ? [h.InputMode('decimal')] : []),
                h.Attribute('autocomplete', 'off'),
                h.EnterKeyHint('done'),
                h.OnInput(config.onInput),
              ]),
              ...(config.value !== '' && !isDisabled
                ? [
                    h.button(
                      [
                        h.Type('button'),
                        h.Class('account-detail-field-clear'),
                        h.AriaLabel(`Clear ${config.label}`),
                        h.Tabindex(-1),
                        h.OnClick(config.onClear),
                      ],
                      [Ui.icon(h, 'xmark', 12)],
                    ),
                  ]
                : []),
            ],
          ),
        ],
      ),
      ...errorView(h, config.id, config.maybeError),
    ],
  )
}

/** A label + iOS switch row (`FormField.Switch`). */
export const switchRow = <Message>(
  h: HtmlBuilder<Message>,
  config: { id: string; label: string; isOn: boolean; onToggle: Message; isDisabled?: boolean },
): Html =>
  h.div(
    [h.Class('account-detail-field')],
    [
      h.div(
        [h.Class('ui-glass account-detail-field-row')],
        [
          h.label([h.For(config.id), h.Class('account-detail-field-label')], [config.label]),
          h.button(
            [
              h.Id(config.id),
              h.Type('button'),
              h.Role('switch'),
              h.AriaChecked(config.isOn),
              h.Class('account-detail-switch'),
              h.Disabled(config.isDisabled ?? false),
              h.OnClick(config.onToggle),
            ],
            [h.span([h.Class('account-detail-switch-thumb')], [])],
          ),
        ],
      ),
    ],
  )

/**
 * The fields themselves. `initialBalance` is shown only on `/new`. Errors are
 * passed in already filtered (pages hide them until the first save attempt).
 */
export const fieldsView = <Message>(
  h: HtmlBuilder<Message>,
  config: {
    idPrefix: string
    form: AccountForm
    errors: FormErrors
    withInitialBalance: boolean
    isDisabled: boolean
    onName: (value: string) => Message
    onTargetAmount: (value: string) => Message
    onInitialBalance: (value: string) => Message
    onToggleGoal: Message
  },
): Html =>
  h.div(
    [h.Class('account-detail-fields')],
    [
      textRow(h, {
        id: `${config.idPrefix}-name`,
        label: 'Name',
        value: config.form.name,
        placeholder: 'Account name',
        onInput: config.onName,
        onClear: config.onName(''),
        maybeError: config.errors.name,
        isDisabled: config.isDisabled,
      }),
      ...(config.withInitialBalance
        ? [
            textRow(h, {
              id: `${config.idPrefix}-initial-balance`,
              label: 'Initial Balance',
              value: config.form.initialBalance,
              placeholder: '0',
              onInput: config.onInitialBalance,
              onClear: config.onInitialBalance(''),
              maybeError: config.errors.initialBalance,
              isAmount: true,
              isDisabled: config.isDisabled,
            }),
          ]
        : []),
      switchRow(h, {
        id: `${config.idPrefix}-goal`,
        label: 'Savings Goal',
        isOn: config.form.goalEnabled,
        onToggle: config.onToggleGoal,
        isDisabled: config.isDisabled,
      }),
      ...(config.form.goalEnabled
        ? [
            textRow(h, {
              id: `${config.idPrefix}-target`,
              label: 'Target Amount',
              value: config.form.targetAmount,
              placeholder: '0',
              onInput: config.onTargetAmount,
              onClear: config.onTargetAmount(''),
              maybeError: config.errors.targetAmount,
              isAmount: true,
              isDisabled: config.isDisabled,
            }),
          ]
        : []),
    ],
  )

/** Errors shown so far: nothing until the person first tries to save. */
export const visibleErrors = (errors: FormErrors, hasAttemptedSave: boolean): FormErrors =>
  hasAttemptedSave ? errors : { name: Option.none(), targetAmount: Option.none(), initialBalance: Option.none() }

/** Overlays a server-side error onto the field it names. */
export const withServerError = (
  errors: FormErrors,
  maybeServerError: Option.Option<ServerError>,
): FormErrors =>
  Option.match(
    Option.flatMap(maybeServerError, (error) => Option.map(error.maybeField, (field) => ({ field, message: error.message }))),
    {
      onNone: () => errors,
      onSome: ({ field, message }) => (Option.isSome(errors[field]) ? errors : { ...errors, [field]: Option.some(message) }),
    },
  )
