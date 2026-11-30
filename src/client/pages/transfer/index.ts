import clsx from 'clsx'
import { Array, Effect, Option, Schema, Stream } from 'effect'
import { AsyncData, Command, Submodel, Subscription, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { modifyFields } from 'foldkit/struct'

import { Account } from '../../../shared/entities'
import { formatCurrency } from '../../../shared/format'
import { amountToCentsOrZero } from '../../../shared/money'
import * as Api from '../../api'
import { homeRouter, newAccountRouter } from '../../route'
import * as Ui from '../../ui'
import * as AmountEntry from '../deposit/amount-entry'
import { type TransferErrors, isValidTransfer, validateTransfer } from './validation'

import './transfer.css'

/**
 * Transfer (`/transfer`), port of RN `app/transfer.tsx`,
 * `hooks/useTransferReducer.ts`, `hooks/useTransferValidation.ts` and
 * `components/account-picker.tsx`: pick From and To accounts (glass menus like
 * the iOS context menu), swap them, type an amount, ✓ (or Enter) to save.
 *
 * Unlike deposit and withdraw, the amount is a real text box with
 * `inputmode="decimal"`, so phones show their own number pad instead of our
 * keypad.
 *
 * `/transfer?from=<accountId>` preselects the source account (read from the
 * URL in the fetch Command, since the route carries no params).
 */

// MODEL

export const AccountsAsyncData = AsyncData.Schema(Schema.Array(Account), Schema.String)

export const PickerSide = Schema.Literals(['From', 'To'])
export type PickerSide = typeof PickerSide.Type

export const Model = Schema.Struct({
  accounts: AccountsAsyncData.schema,
  maybeFromId: Schema.Option(Schema.String),
  maybeToId: Schema.Option(Schema.String),
  amount: Schema.String,
  maybeOpenPicker: Schema.Option(PickerSide),
  isSaving: Schema.Boolean,
  maybeSubmitError: Schema.Option(Schema.String),
})
export type Model = typeof Model.Type

const loadedAccounts = (model: Model): ReadonlyArray<Account> =>
  Option.getOrElse(AsyncData.getData(model.accounts), (): ReadonlyArray<Account> => [])

const findAccount = (model: Model, maybeId: Option.Option<string>): Option.Option<Account> =>
  Option.flatMap(maybeId, (id) => Array.findFirst(loadedAccounts(model), (account) => account.id === id))

export const amountCents = (model: Model): number => amountToCentsOrZero(model.amount)

export const errorsFor = (model: Model): TransferErrors =>
  validateTransfer(
    { maybeFromId: model.maybeFromId, maybeToId: model.maybeToId, amount: model.amount },
    Option.map(findAccount(model, model.maybeFromId), (account) => account.balanceCents),
  )

export const canSubmit = (model: Model): boolean => !model.isSaving && isValidTransfer(errorsFor(model))

/** Error under the amount: instant validation once something is typed (RN), else the server's message. */
export const maybeAmountError = (model: Model): Option.Option<string> =>
  model.amount === '' ? model.maybeSubmitError : Option.orElse(errorsFor(model).maybeAmount, () => model.maybeSubmitError)

/**
 * Picks `accountId` for `side`. Choosing the account already on the other
 * side swaps them, so From and To can never end up the same.
 */
export const selectAccount = (model: Model, side: PickerSide, accountId: string): Model => {
  const isOtherSide = (maybeId: Option.Option<string>) => Option.contains(maybeId, accountId)
  return side === 'From'
    ? {
        ...model,
        maybeFromId: Option.some(accountId),
        maybeToId: isOtherSide(model.maybeToId) ? model.maybeFromId : model.maybeToId,
      }
    : {
        ...model,
        maybeToId: Option.some(accountId),
        maybeFromId: isOtherSide(model.maybeFromId) ? model.maybeToId : model.maybeFromId,
      }
}

/**
 * Preselects From from `?from=` when it names a loaded account, and with
 * exactly two accounts preselects the other one as To.
 */
export const applyPrefill = (
  model: Model,
  accounts: ReadonlyArray<Account>,
  maybeFromQuery: Option.Option<string>,
): Model => {
  const maybeFrom = Option.filter(maybeFromQuery, (id) => accounts.some((account) => account.id === id))
  if (Option.isNone(maybeFrom) || Option.isSome(model.maybeFromId)) {
    return model
  }
  const maybeOther =
    accounts.length === 2 ? Array.findFirst(accounts, (account) => account.id !== maybeFrom.value) : Option.none()
  return {
    ...model,
    maybeFromId: maybeFrom,
    maybeToId: Option.orElse(model.maybeToId, () => Option.map(maybeOther, (account) => account.id)),
  }
}

// MESSAGE

export const Message = defineMessageUnion({
  SucceededFetchAccounts: { accounts: Schema.Array(Account), maybeFromQuery: Schema.Option(Schema.String) },
  FailedFetchAccounts: { error: Schema.String },
  ClickedRetry: {},
  ClickedPicker: { side: PickerSide },
  DismissedPicker: {},
  SelectedAccount: { side: PickerSide, accountId: Schema.String },
  ClickedSwap: {},
  ChangedAmount: { value: Schema.String },
  PressedEscape: {},
  ClickedSave: {},
  ClickedClose: {},
  SucceededCreateTransfer: {},
  FailedCreateTransfer: { error: Schema.String },
  CompletedNavigateBack: {},
})
export type Message = typeof Message.Type

// COMMAND

const readFromQuery: Effect.Effect<Option.Option<string>> = Effect.sync(() => {
  try {
    return Option.fromNullishOr(new URL(globalThis.location.href).searchParams.get('from')).pipe(
      Option.filter((id) => id !== ''),
    )
  } catch {
    return Option.none()
  }
})

export const FetchAccounts = Command.define('FetchAccounts', {
  messages: [Message.SucceededFetchAccounts, Message.FailedFetchAccounts],
  execute: Effect.all([Api.listAccounts, readFromQuery]).pipe(
    Effect.map(([accounts, maybeFromQuery]) => Message.SucceededFetchAccounts({ accounts, maybeFromQuery })),
    Effect.catch((error) => Effect.succeed(Message.FailedFetchAccounts({ error: error.message }))),
    Effect.provide(Api.layer),
  ),
})

export const CreateTransfer = Command.define('CreateTransfer', {
  args: { accountId: Schema.String, relatedAccountId: Schema.String, amountCents: Schema.Int },
  messages: [Message.SucceededCreateTransfer, Message.FailedCreateTransfer],
  execute: ({ accountId, relatedAccountId, amountCents }) =>
    Api.createTransaction({ type: 'transfer', accountId, relatedAccountId, amountCents }).pipe(
      Effect.as(Message.SucceededCreateTransfer()),
      Effect.catch((error) => Effect.succeed(Message.FailedCreateTransfer({ error: error.message }))),
      Effect.provide(Api.layer),
    ),
})

export const NavigateBack = Command.define('NavigateBack', {
  messages: [Message.CompletedNavigateBack],
  execute: AmountEntry.navigateBackOr(homeRouter()).pipe(Effect.as(Message.CompletedNavigateBack())),
})

// INIT

export type UpdateReturn = Update.Return<Model, Message>

export const initialModel: Model = {
  accounts: AccountsAsyncData.Loading(),
  maybeFromId: Option.none(),
  maybeToId: Option.none(),
  amount: '',
  maybeOpenPicker: Option.none(),
  isSaving: false,
  maybeSubmitError: Option.none(),
}

/** Called by the root every time this route is entered. */
export const init = (): UpdateReturn => ({ model: initialModel, commands: [FetchAccounts()] })

// UPDATE

const submit = (model: Model): UpdateReturn => {
  if (!canSubmit(model) || Option.isNone(model.maybeFromId) || Option.isNone(model.maybeToId)) {
    return { model }
  }
  return {
    model: modifyFields(model, {
      isSaving: () => true,
      maybeSubmitError: () => Option.none(),
      maybeOpenPicker: () => Option.none(),
    }),
    commands: [
      CreateTransfer({
        accountId: model.maybeFromId.value,
        relatedAccountId: model.maybeToId.value,
        amountCents: amountCents(model),
      }),
    ],
  }
}

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    SucceededFetchAccounts: ({ accounts, maybeFromQuery }) => ({
      model: applyPrefill(
        modifyFields(model, { accounts: () => AccountsAsyncData.Success({ data: accounts }) }),
        accounts,
        maybeFromQuery,
      ),
    }),
    FailedFetchAccounts: ({ error }) => ({
      model: modifyFields(model, {
        accounts: (current) =>
          Option.match(AsyncData.getData(current), {
            onNone: () => AccountsAsyncData.Failure({ error }),
            onSome: (data) => AccountsAsyncData.Stale({ data, error }),
          }),
      }),
    }),
    ClickedRetry: () => ({
      model: modifyFields(model, { accounts: () => AccountsAsyncData.Loading() }),
      commands: [FetchAccounts()],
    }),
    ClickedPicker: ({ side }) => ({
      model: modifyFields(model, {
        maybeOpenPicker: (current) => (Option.contains(current, side) ? Option.none() : Option.some(side)),
      }),
    }),
    DismissedPicker: () => ({ model: modifyFields(model, { maybeOpenPicker: () => Option.none() }) }),
    SelectedAccount: ({ side, accountId }) => ({
      model: modifyFields(selectAccount(model, side, accountId), {
        maybeOpenPicker: () => Option.none(),
        maybeSubmitError: () => Option.none(),
      }),
    }),
    ClickedSwap: () =>
      Option.isSome(model.maybeFromId) && Option.isSome(model.maybeToId)
        ? {
            model: modifyFields(model, {
              maybeFromId: () => model.maybeToId,
              maybeToId: () => model.maybeFromId,
              maybeSubmitError: () => Option.none(),
            }),
          }
        : { model },
    ChangedAmount: ({ value }) =>
      model.isSaving
        ? { model }
        : {
            model: modifyFields(model, {
              amount: () => Ui.sanitizeAmountInput(value),
              maybeSubmitError: () => Option.none(),
            }),
          },
    PressedEscape: () =>
      Option.isSome(model.maybeOpenPicker)
        ? { model: modifyFields(model, { maybeOpenPicker: () => Option.none() }) }
        : { model, commands: [NavigateBack()] },
    ClickedSave: () => (Option.isSome(model.maybeOpenPicker) ? { model } : submit(model)),
    ClickedClose: () => ({ model, commands: [NavigateBack()] }),
    SucceededCreateTransfer: () => ({ model, commands: [NavigateBack()] }),
    FailedCreateTransfer: ({ error }) => ({
      model: modifyFields(model, { isSaving: () => false, maybeSubmitError: () => Option.some(error) }),
      commands: [FetchAccounts()],
    }),
    CompletedNavigateBack: () => ({ model }),
  })

// SUBSCRIPTION

export const subscriptions: Subscription.Subscriptions<Model, Message> = Subscription.make<Model, Message>()(
  (entry) => ({
    transferKeyboard: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          AmountEntry.keyboardIntents.pipe(
            // Digits go to the amount box itself; only Enter and Escape apply page-wide.
            Stream.filter((intent) => intent._tag !== 'Key'),
            Stream.map((intent): Message => (intent._tag === 'Submit' ? Message.ClickedSave() : Message.PressedEscape())),
          ),
      },
    ),
  }),
)

// VIEW

/** `chevron.up.chevron.down`, the SF Symbol on the RN picker (not in the shared icon set). */
const chevronUpDown = (h: HtmlBuilder<Message>): Html =>
  h.svg(
    [
      h.Class('ui-icon transfer-picker-chevron'),
      h.ViewBox('0 0 24 24'),
      h.Attribute('width', '20'),
      h.Attribute('height', '20'),
      h.Fill('none'),
      h.Stroke('currentColor'),
      h.StrokeWidth('2.1'),
      h.StrokeLinecap('round'),
      h.StrokeLinejoin('round'),
      h.AriaHidden(true),
    ],
    [h.path([h.D('M7 9l5-5 5 5')]), h.path([h.D('M7 15l5 5 5-5')])],
  )

const checkmark = (h: HtmlBuilder<Message>): Html => Ui.icon(h, 'checkmark', 18)

const menuView = (model: Model, side: PickerSide, maybeSelectedId: Option.Option<string>, h: HtmlBuilder<Message>): ReadonlyArray<Html> => [
  h.div([h.Class('transfer-menu-backdrop'), h.OnClick(Message.DismissedPicker()), h.AriaHidden(true)], []),
  h.div(
    [h.Class('ui-glass ui-glass--strong transfer-menu'), h.Role('menu'), h.AriaLabel(side === 'From' ? 'From account' : 'To account')],
    loadedAccounts(model).map((account) => {
      const isSelected = Option.contains(maybeSelectedId, account.id)
      return h.keyed('button')(
        account.id,
        [
          h.Type('button'),
          h.Role('menuitemradio'),
          h.AriaChecked(isSelected),
          h.Class('transfer-menu-item'),
          h.OnClick(Message.SelectedAccount({ side, accountId: account.id })),
        ],
        [
          h.span([h.Class('transfer-menu-check')], isSelected ? [checkmark(h)] : []),
          h.span(
            [h.Class('transfer-menu-text')],
            [
              h.span([h.Class('transfer-menu-name')], [account.name]),
              h.span([h.Class('transfer-menu-balance ui-tabular')], [formatCurrency(account.balanceCents)]),
            ],
          ),
        ],
      )
    }),
  ),
]

const pickerView = (model: Model, side: PickerSide, h: HtmlBuilder<Message>): Html => {
  const maybeSelectedId = side === 'From' ? model.maybeFromId : model.maybeToId
  const maybeAccount = findAccount(model, maybeSelectedId)
  const isOpen = Option.contains(model.maybeOpenPicker, side)
  const name = Option.match(maybeAccount, { onNone: () => 'No Account Selected', onSome: (account) => account.name })
  const subtitle = Option.match(maybeAccount, {
    onNone: () => 'Please select account',
    onSome: (account) => formatCurrency(account.balanceCents),
  })
  return h.div(
    [h.Class(clsx('transfer-picker', { 'transfer-picker--open': isOpen }))],
    [
      h.button(
        [
          h.Type('button'),
          h.Class('ui-surface ui-pressable transfer-picker-trigger'),
          h.AriaHasPopup('menu'),
          h.AriaExpanded(isOpen),
          h.AriaLabel(`${side}: ${name}, ${subtitle}`),
          h.OnClick(Message.ClickedPicker({ side })),
        ],
        [AmountEntry.accountCardText(h, name, subtitle), chevronUpDown(h)],
      ),
      ...(isOpen ? menuView(model, side, maybeSelectedId, h) : []),
    ],
  )
}

const fieldError = (h: HtmlBuilder<Message>, maybeError: Option.Option<string>): ReadonlyArray<Html> =>
  Option.match(maybeError, {
    onNone: () => [],
    onSome: (error) => [h.span([h.Class('transfer-field-error'), h.Role('alert')], [error])],
  })

const AMOUNT_INPUT_ID = 'transfer-amount'

/** The amount text box: `inputmode="decimal"` brings up the phone's number pad. */
const amountInputView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const maybeError = maybeAmountError(model)
  return h.div(
    [h.Class('transfer-amount')],
    [
      h.label([h.For(AMOUNT_INPUT_ID), h.Class('ui-text-section-label transfer-amount-label')], ['Amount']),
      h.div(
        [h.Class('ui-surface transfer-amount-box'), h.DataAttribute('invalid', String(Option.isSome(maybeError)))],
        [
          h.span([h.Class('transfer-amount-currency'), h.AriaHidden(true)], ['$']),
          h.input([
            h.Id(AMOUNT_INPUT_ID),
            h.Type('text'),
            h.InputMode('decimal'),
            h.Attribute('autocomplete', 'off'),
            h.Attribute('enterkeyhint', 'done'),
            h.Attribute('aria-invalid', String(Option.isSome(maybeError))),
            h.Placeholder('0.00'),
            h.Value(model.amount),
            h.Disabled(model.isSaving),
            h.Class('transfer-amount-input ui-tabular'),
            h.OnInput((value) => Message.ChangedAmount({ value })),
          ]),
        ],
      ),
      h.span([h.Class('ui-amount-error transfer-amount-error'), h.AriaLive('polite')], [Option.getOrElse(maybeError, () => '')]),
    ],
  )
}

const formView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const errors = errorsFor(model)
  // RN shows the To error only once a To account is chosen (i.e. "must be different").
  const maybeToError = Option.isSome(model.maybeToId) ? errors.maybeTo : Option.none()
  return h.form(
    [h.Class('money-body transfer-body'), h.OnSubmit(Message.ClickedSave()), h.Attribute('novalidate', '')],
    [
      amountInputView(model, h),
      h.div(
        [h.Class('transfer-accounts')],
        [
          AmountEntry.labeledSection(h, 'From', [pickerView(model, 'From', h)]),
          h.div(
            [h.Class('transfer-swap')],
            [
              Ui.iconButton(h, {
                onClick: Message.ClickedSwap(),
                icon: 'arrowUpArrowDown',
                label: 'Swap accounts',
                tone: 'Blue',
              }),
            ],
          ),
          h.div(
            [h.Class('transfer-to')],
            [AmountEntry.labeledSection(h, 'To', [pickerView(model, 'To', h), ...fieldError(h, maybeToError)])],
          ),
        ],
      ),
    ],
  )
}

const notEnoughAccountsView = (h: HtmlBuilder<Message>): Html =>
  Ui.emptyState(h, {
    icon: 'arrowUpArrowDown',
    title: 'Nothing to Transfer',
    body: 'You need at least two goals to move money between them.',
    actions: [Ui.pillLink(h, { href: newAccountRouter(), label: 'Create Goal', icon: 'plus', tone: 'Primary' })],
  })

const contentView = (model: Model, h: HtmlBuilder<Message>): Html =>
  AsyncData.match(model.accounts, {
    onIdle: () => Ui.loadingState(h),
    onLoading: () => Ui.loadingState(h),
    onFailure: (error) => Ui.errorState(h, { message: error, maybeRetry: Option.some(Message.ClickedRetry()) }),
    onRefreshing: (accounts) => (accounts.length < 2 ? notEnoughAccountsView(h) : formView(model, h)),
    onStale: ({ data }) => (data.length < 2 ? notEnoughAccountsView(h) : formView(model, h)),
    onSuccess: (accounts) => (accounts.length < 2 ? notEnoughAccountsView(h) : formView(model, h)),
  })

export const view = Submodel.defineView<Model, Message>((model, h): Html =>
  Ui.page(h, {
    header: AmountEntry.navBar(h, {
      title: 'Transfer',
      onClose: Message.ClickedClose(),
      onSubmit: Message.ClickedSave(),
      isSubmitEnabled: canSubmit(model),
      isSaving: model.isSaving,
    }),
    content: [contentView(model, h)],
  }),
)
