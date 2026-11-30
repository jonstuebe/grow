import { Effect, Option, Schema, Stream } from 'effect'
import { Command, Submodel, Subscription, type Update } from 'foldkit'
import * as Dom from 'foldkit/dom'
import type { Html } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { back, replaceUrl } from 'foldkit/navigation'
import { modifyFields } from 'foldkit/struct'

import { CreateAccountRequest } from '../../../shared/api'
import { Account } from '../../../shared/entities'
import * as Form from '../../account-form'
import * as Api from '../../api'
import { accountDetailRouter } from '../../route'
import * as Ui from '../../ui'

import './new-account.css'

/**
 * New account (`/new`), ported from RN `app/new.tsx`: name, initial balance,
 * goal toggle and target. Inline validation with the RN copy appears after the
 * first save attempt. ✕ with unsaved input asks "Discard changes?" (RN
 * `useUnsavedChangesWarning`); reloading or closing the tab asks the browser's
 * own question. On success it replaces `/new` with the new account's page.
 */

// MODEL

export const Model = Schema.Struct({
  form: Form.AccountForm,
  hasAttemptedSave: Schema.Boolean,
  isSaving: Schema.Boolean,
  maybeServerError: Schema.Option(Form.ServerError),
  isConfirmingDiscard: Schema.Boolean,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  ChangedName: { value: Schema.String },
  ChangedInitialBalance: { value: Schema.String },
  ChangedTargetAmount: { value: Schema.String },
  ToggledGoal: {},
  SubmittedForm: {},
  SucceededCreateAccount: { account: Account },
  FailedCreateAccount: { error: Form.ServerError },
  ClickedClose: {},
  ClickedKeepEditing: {},
  ClickedDiscard: {},
  CompletedNavigate: {},
  CompletedFocus: {},
})
export type Message = typeof Message.Type

// COMMAND

export const CreateAccount = Command.define('CreateAccount', {
  args: { input: CreateAccountRequest },
  messages: [Message.SucceededCreateAccount, Message.FailedCreateAccount],
  execute: ({ input }) =>
    Api.createAccount(input).pipe(
      Effect.map((account) => Message.SucceededCreateAccount({ account })),
      Effect.catch((error) =>
        Effect.succeed(
          Message.FailedCreateAccount({
            error: Form.serverErrorFrom(error),
          }),
        ),
      ),
      Effect.provide(Api.layer),
    ),
})

/** After saving: replace `/new` so Back from the account goes where `/new` was opened from. */
export const NavigateToAccount = Command.define('NavigateToAccount', {
  args: { accountId: Schema.String },
  messages: [Message.CompletedNavigate],
  execute: ({ accountId }) =>
    replaceUrl(accountDetailRouter({ accountId })).pipe(Effect.as(Message.CompletedNavigate())),
})

export const NavigateBack = Command.define('NavigateBack', {
  messages: [Message.CompletedNavigate],
  execute: back().pipe(Effect.as(Message.CompletedNavigate())),
})

export const FocusDialog = Command.define('FocusDialog', {
  messages: [Message.CompletedFocus],
  execute: Ui.focusDialog.pipe(Effect.as(Message.CompletedFocus())),
})

/** RN `autoFocus` on the name field. */
export const FocusName = Command.define('FocusName', {
  messages: [Message.CompletedFocus],
  execute: Dom.focus('#new-account-name').pipe(Effect.ignore, Effect.as(Message.CompletedFocus())),
})

// INIT

export type UpdateReturn = Update.Return<Model, Message>

export const initialModel: Model = {
  form: Form.emptyNewAccountForm,
  hasAttemptedSave: false,
  isSaving: false,
  maybeServerError: Option.none(),
  isConfirmingDiscard: false,
}

/** Called by the root every time this route is entered. */
export const init = (): UpdateReturn => ({ model: initialModel, commands: [FocusName()] })

// UPDATE

const editForm = (model: Model, f: (form: Form.AccountForm) => Form.AccountForm): UpdateReturn => ({
  model: modifyFields(model, { form: f, maybeServerError: () => Option.none() }),
})

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    ChangedName: ({ value }) => editForm(model, (form) => Form.setName(form, value)),
    ChangedInitialBalance: ({ value }) => editForm(model, (form) => Form.setInitialBalance(form, value)),
    ChangedTargetAmount: ({ value }) => editForm(model, (form) => Form.setTargetAmount(form, value)),
    ToggledGoal: () => editForm(model, (form) => Form.setGoalEnabled(form, !form.goalEnabled)),
    SubmittedForm: () => {
      if (model.isSaving) {
        return { model }
      }
      return Option.match(Form.toCreateRequest(model.form), {
        onNone: () => ({ model: modifyFields(model, { hasAttemptedSave: () => true }) }),
        onSome: (input) => ({
          model: modifyFields(model, {
            hasAttemptedSave: () => true,
            isSaving: () => true,
            maybeServerError: () => Option.none(),
          }),
          commands: [CreateAccount({ input })],
        }),
      })
    },
    SucceededCreateAccount: ({ account }) => ({
      model: modifyFields(model, { isSaving: () => false }),
      commands: [NavigateToAccount({ accountId: account.id })],
    }),
    FailedCreateAccount: ({ error }) => ({
      model: modifyFields(model, { isSaving: () => false, maybeServerError: () => Option.some(error) }),
    }),
    ClickedClose: () =>
      Form.isNewFormDirty(model.form)
        ? { model: modifyFields(model, { isConfirmingDiscard: () => true }), commands: [FocusDialog()] }
        : { model, commands: [NavigateBack()] },
    ClickedKeepEditing: () => ({ model: modifyFields(model, { isConfirmingDiscard: () => false }) }),
    ClickedDiscard: () => ({
      model: modifyFields(model, { isConfirmingDiscard: () => false }),
      commands: [NavigateBack()],
    }),
    CompletedNavigate: () => ({ model }),
    CompletedFocus: () => ({ model }),
  })

// SUBSCRIPTION

export const subscriptions: Subscription.Subscriptions<Model, Message> = Subscription.make<Model, Message>()(
  (entry) => ({
    newAccountBeforeUnload: entry(
      { isDirty: Schema.Boolean },
      {
        modelToDependencies: (model) => ({ isDirty: Form.isNewFormDirty(model.form) && !model.isSaving }),
        dependenciesToStream: ({ isDirty }) => (isDirty ? Ui.beforeUnloadStream<Message>() : Stream.empty),
      },
    ),
    newAccountEscape: entry(
      { isConfirmingDiscard: Schema.Boolean },
      {
        modelToDependencies: (model) => ({ isConfirmingDiscard: model.isConfirmingDiscard }),
        dependenciesToStream: ({ isConfirmingDiscard }) =>
          isConfirmingDiscard ? Ui.escapeKeyStream(Message.ClickedKeepEditing()) : Stream.empty,
      },
    ),
  }),
)

// VIEW

const FORM_ID = 'new-account-form'

export const view = Submodel.defineView<Model, Message>((model, h): Html => {
  const errors = Form.withServerError(
    Form.visibleErrors(Form.validate(model.form, { withInitialBalance: true }), model.hasAttemptedSave),
    model.maybeServerError,
  )
  const canSave = Option.isSome(Form.toCreateRequest(model.form))
  const generalError = Option.filter(model.maybeServerError, (error) => Option.isNone(error.maybeField))

  return Ui.withDialog(h, {
    className: 'new-account',
    page: Ui.page(h, {
        header: Ui.navBar(h, {
          title: 'New Account',
          leading: [Ui.iconButton(h, { onClick: Message.ClickedClose(), icon: 'xmark', label: 'Close' })],
          trailing: [
            Ui.iconButton(h, {
              onClick: Message.SubmittedForm(),
              icon: 'checkmark',
              label: 'Save',
              tone: canSave ? 'Primary' : 'Default',
              isDisabled: model.isSaving,
            }),
          ],
        }),
        content: [
          h.form(
            [h.Id(FORM_ID), h.Class('new-account-form'), h.OnSubmit(Message.SubmittedForm()), h.Attribute('novalidate', '')],
            [
              Form.fieldsView(h, {
                idPrefix: 'new-account',
                form: model.form,
                errors,
                withInitialBalance: true,
                isDisabled: model.isSaving,
                onName: (value) => Message.ChangedName({ value }),
                onInitialBalance: (value) => Message.ChangedInitialBalance({ value }),
                onTargetAmount: (value) => Message.ChangedTargetAmount({ value }),
                onToggleGoal: Message.ToggledGoal(),
              }),
              ...Ui.maybeView(generalError, (error) =>
                Ui.fieldError(h, { message: error.message }),
              ),
              // Lets Enter in any field submit the form.
              Ui.hiddenSubmit(h),
            ],
          ),
        ],
      }),
    maybeDialog: model.isConfirmingDiscard
      ? Option.some(
          Ui.discardChangesAlert(h, {
            id: 'new-account-discard',
            onKeepEditing: Message.ClickedKeepEditing(),
            onDiscard: Message.ClickedDiscard(),
          }),
        )
      : Option.none(),
  })
})
