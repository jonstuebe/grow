import { Effect, Option, Schema, Stream } from 'effect'
import { AsyncData, Command, Submodel, Subscription, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { modifyFields } from 'foldkit/struct'

import { ValidationMessage } from '../../../shared/api'
import { Account } from '../../../shared/entities'
import { formatCurrency } from '../../../shared/format'
import { amountToCentsOrZero } from '../../../shared/money'
import * as Api from '../../api'
import { accountDetailRouter } from '../../route'
import * as Ui from '../../ui'
import * as AmountEntry from '../deposit/amount-entry'

/**
 * Withdraw (`/accounts/:accountId/withdraw`), port of RN `app/withdrawal.tsx`
 * + `hooks/useWithdrawalReducer.ts`: like Deposit, but the amount may not
 * exceed the balance. "Insufficient funds" shows as soon as it does (and the
 * new balance turns red); the server's 422 message shows if it still rejects.
 */

// MODEL

export const AccountAsyncData = AsyncData.Schema(Account, Schema.String)

export const Model = Schema.Struct({
  accountId: Schema.String,
  account: AccountAsyncData.schema,
  amount: Schema.String,
  isSaving: Schema.Boolean,
  maybeSubmitError: Schema.Option(Schema.String),
})
export type Model = typeof Model.Type

/** Amount typed so far, in cents (0 while empty). */
export const amountCents = (model: Model): number => amountToCentsOrZero(model.amount)

/** RN `hasInsufficientFunds`: the amount is more than the loaded balance. */
export const hasInsufficientFunds = (model: Model): boolean =>
  Option.match(AsyncData.getData(model.account), {
    onNone: () => false,
    onSome: (account) => amountCents(model) > account.balanceCents,
  })

/** Error under the amount: instant insufficient funds, else the server's message. */
export const maybeAmountError = (model: Model): Option.Option<string> =>
  amountCents(model) > 0 && hasInsufficientFunds(model)
    ? Option.some(ValidationMessage.insufficientFunds)
    : model.maybeSubmitError

/** RN `isValid`: account loaded, amount > 0 and within balance; plus not already saving. */
export const canSubmit = (model: Model): boolean =>
  !model.isSaving &&
  Option.isSome(AsyncData.getData(model.account)) &&
  amountCents(model) > 0 &&
  !hasInsufficientFunds(model)

// MESSAGE

export const Message = defineMessageUnion({
  SucceededFetchAccount: { account: Account },
  FailedFetchAccount: { accountId: Schema.String, error: Schema.String },
  ClickedRetry: {},
  PressedKey: { key: Ui.KeypadKey },
  ClickedSave: {},
  ClickedClose: {},
  SucceededCreateWithdrawal: {},
  FailedCreateWithdrawal: { error: Schema.String },
  CompletedNavigateBack: {},
})
export type Message = typeof Message.Type

// COMMAND

export const FetchAccount = Command.define('FetchAccount', {
  args: { accountId: Schema.String },
  messages: [Message.SucceededFetchAccount, Message.FailedFetchAccount],
  execute: ({ accountId }) =>
    Api.getAccount(accountId).pipe(
      Effect.map((account) => Message.SucceededFetchAccount({ account })),
      Effect.catch((error) => Effect.succeed(Message.FailedFetchAccount({ accountId, error: error.message }))),
      Effect.provide(Api.layer),
    ),
})

export const CreateWithdrawal = Command.define('CreateWithdrawal', {
  args: { accountId: Schema.String, amountCents: Schema.Int },
  messages: [Message.SucceededCreateWithdrawal, Message.FailedCreateWithdrawal],
  execute: ({ accountId, amountCents }) =>
    Api.createTransaction({ type: 'withdrawal', accountId, amountCents }).pipe(
      Effect.as(Message.SucceededCreateWithdrawal()),
      Effect.catch((error) => Effect.succeed(Message.FailedCreateWithdrawal({ error: error.message }))),
      Effect.provide(Api.layer),
    ),
})

export const NavigateBack = Command.define('NavigateBack', {
  args: { accountId: Schema.String },
  messages: [Message.CompletedNavigateBack],
  execute: ({ accountId }) =>
    AmountEntry.navigateBackOr(accountDetailRouter({ accountId })).pipe(Effect.as(Message.CompletedNavigateBack())),
})

// INIT

export type UpdateReturn = Update.Return<Model, Message>

/** Called by the root every time this route is entered. */
export const init = (params: { accountId: string }): UpdateReturn => ({
  model: {
    accountId: params.accountId,
    account: AccountAsyncData.Loading(),
    amount: '',
    isSaving: false,
    maybeSubmitError: Option.none(),
  },
  commands: [FetchAccount({ accountId: params.accountId })],
})

// UPDATE

const submit = (model: Model): UpdateReturn =>
  canSubmit(model)
    ? {
        model: modifyFields(model, { isSaving: () => true, maybeSubmitError: () => Option.none() }),
        commands: [CreateWithdrawal({ accountId: model.accountId, amountCents: amountCents(model) })],
      }
    : { model }

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    // A late response for another account (the person navigated on) is dropped.
    SucceededFetchAccount: ({ account }) =>
      account.id !== model.accountId
        ? { model }
        : {
            model: modifyFields(model, { account: () => AccountAsyncData.Success({ data: account }) }),
          },
    FailedFetchAccount: ({ accountId, error }) =>
      accountId !== model.accountId
        ? { model }
        : {
            model: modifyFields(model, {
              account: (current) =>
                Option.match(AsyncData.getData(current), {
                  onNone: () => AccountAsyncData.Failure({ error }),
                  onSome: (data) => AccountAsyncData.Stale({ data, error }),
                }),
            }),
          },
    ClickedRetry: () => ({
      model: modifyFields(model, { account: () => AccountAsyncData.Loading() }),
      commands: [FetchAccount({ accountId: model.accountId })],
    }),
    PressedKey: ({ key }) =>
      model.isSaving
        ? { model }
        : {
            model: modifyFields(model, {
              amount: (amount) => Ui.applyKeypadKey(amount, key),
              maybeSubmitError: () => Option.none(),
            }),
          },
    ClickedSave: () => submit(model),
    ClickedClose: () => ({ model, commands: [NavigateBack({ accountId: model.accountId })] }),
    SucceededCreateWithdrawal: () => ({ model, commands: [NavigateBack({ accountId: model.accountId })] }),
    FailedCreateWithdrawal: ({ error }) => ({
      model: modifyFields(model, { isSaving: () => false, maybeSubmitError: () => Option.some(error) }),
      commands: [FetchAccount({ accountId: model.accountId })],
    }),
    CompletedNavigateBack: () => ({ model }),
  })

// SUBSCRIPTION

export const subscriptions: Subscription.Subscriptions<Model, Message> = Subscription.make<Model, Message>()(
  (entry) => ({
    withdrawKeyboard: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          AmountEntry.keyboardIntents.pipe(
            Stream.map((intent): Message => {
              switch (intent._tag) {
                case 'Key':
                  return Message.PressedKey({ key: intent.key })
                case 'Submit':
                  return Message.ClickedSave()
                case 'Cancel':
                  return Message.ClickedClose()
              }
            }),
          ),
      },
    ),
  }),
)

// VIEW

const accountSection = (model: Model, h: HtmlBuilder<Message>): Html =>
  AmountEntry.labeledSection(h, 'Withdraw From', [
    Option.match(AsyncData.getData(model.account), {
      onNone: () =>
        AmountEntry.accountCard(h, {
          name: AsyncData.isFailure(model.account) ? 'Account unavailable' : 'Loading…',
          subtitle: AsyncData.isFailure(model.account) ? '' : 'Loading…',
          maybeNewBalance: Option.none(),
        }),
      onSome: (account) =>
        AmountEntry.accountCard(h, {
          name: account.name,
          subtitle: formatCurrency(account.balanceCents),
          maybeNewBalance:
            amountCents(model) > 0
              ? Option.some({
                  value: formatCurrency(account.balanceCents - amountCents(model)),
                  tone: hasInsufficientFunds(model) ? ('Red' as const) : ('Blue' as const),
                })
              : Option.none(),
        }),
    }),
  ])

const contentView = (model: Model, h: HtmlBuilder<Message>): Html =>
  model.account._tag === 'Failure'
    ? Ui.errorState(h, { message: model.account.error, maybeRetry: Option.some(Message.ClickedRetry()) })
    : AmountEntry.body(h, {
        top: [
          Ui.amountDisplay(h, {
            label: 'Amount',
            formattedAmount: formatCurrency(amountCents(model)),
            maybeError: maybeAmountError(model),
          }),
          accountSection(model, h),
        ],
        onKey: (key) => Message.PressedKey({ key }),
      })

export const view = Submodel.defineView<Model, Message>((model, h): Html =>
  Ui.page(h, {
    header: AmountEntry.navBar(h, {
      title: 'Withdraw',
      onClose: Message.ClickedClose(),
      onSubmit: Message.ClickedSave(),
      isSubmitEnabled: canSubmit(model),
      isSaving: model.isSaving,
    }),
    content: [contentView(model, h)],
  }),
)
