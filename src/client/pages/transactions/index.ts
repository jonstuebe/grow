import { Array, Clock, Effect, Option, Schema, Stream } from 'effect'
import { AsyncData, Command, Submodel, Subscription, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { back } from 'foldkit/navigation'

import { Account, Transaction } from '../../../shared/entities'
import { formatCurrency } from '../../../shared/format'
import * as Api from '../../api'
import * as Live from '../../live'
import { depositRouter } from '../../route'
import * as Ui from '../../ui'
import {
  type DayGroup,
  type TransactionKind,
  type TransactionLine,
  accountNames,
  confirmationMessage,
  describeTransaction,
  formatSignedAmount,
  formatTime,
  groupByDay,
} from './history'
import './transactions.css'

/**
 * Transactions (`/accounts/:accountId/transactions`), ported from the RN
 * `app/transactions.tsx`: the account's history grouped by day with signed
 * amounts, transfers naming the other account, and delete with confirmation
 * (tap a row, or "Undo" in the header for the newest one, like the RN app).
 * Live updates re-fetch the history when another tab or device writes.
 */

// MODEL

export const TransactionsData = Schema.Struct({
  account: Account,
  transactions: Schema.Array(Transaction),
  /** Active + archived accounts, to name the other side of transfers. */
  knownAccounts: Schema.Array(Account),
  fetchedAt: Schema.Number,
})
export type TransactionsData = typeof TransactionsData.Type

export const TransactionsAsyncData = AsyncData.Schema(TransactionsData, Schema.String)

export const PendingDelete = Schema.Struct({
  transactionId: Schema.String,
  isUndoLast: Schema.Boolean,
  isDeleting: Schema.Boolean,
  maybeError: Schema.Option(Schema.String),
})
export type PendingDelete = typeof PendingDelete.Type

export const Model = Schema.Struct({
  accountId: Schema.String,
  data: TransactionsAsyncData.schema,
  maybePendingDelete: Schema.Option(PendingDelete),
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  ClickedBack: {},
  CompletedNavigateBack: {},
  SucceededFetchTransactions: { accountId: Schema.String, data: TransactionsData },
  FailedFetchTransactions: { accountId: Schema.String, error: Schema.String },
  ReceivedLiveChange: {},
  CompletedFocus: {},
  ClickedRetry: {},
  ClickedTransaction: { transactionId: Schema.String },
  ClickedUndoLast: {},
  ClickedCancelDelete: {},
  ClickedConfirmDelete: {},
  SucceededDeleteTransaction: { transactionId: Schema.String },
  FailedDeleteTransaction: { error: Schema.String },
})
export type Message = typeof Message.Type

// COMMAND

export const NavigateBack = Command.define('NavigateBack', {
  messages: [Message.CompletedNavigateBack],
  execute: back().pipe(Effect.as(Message.CompletedNavigateBack())),
})

export const FetchTransactions = Command.define('FetchTransactions', {
  args: { accountId: Schema.String },
  messages: [Message.SucceededFetchTransactions, Message.FailedFetchTransactions],
  execute: ({ accountId }) =>
    Effect.all(
      [Api.getAccount(accountId), Api.listTransactions(accountId), Api.listAccounts, Api.listArchivedAccounts, Clock.currentTimeMillis],
      { concurrency: 'unbounded' },
    ).pipe(
      Effect.map(([account, transactions, active, archived, fetchedAt]) =>
        Message.SucceededFetchTransactions({
          accountId,
          data: { account, transactions, knownAccounts: [...active, ...archived], fetchedAt },
        }),
      ),
      Effect.catch((error) => Effect.succeed(Message.FailedFetchTransactions({ accountId, error: error.message }))),
      Effect.provide(Api.layer),
    ),
})

export const DeleteTransaction = Command.define('DeleteTransaction', {
  args: { transactionId: Schema.String },
  messages: [Message.SucceededDeleteTransaction, Message.FailedDeleteTransaction],
  execute: ({ transactionId }) =>
    Api.deleteTransaction(transactionId).pipe(
      Effect.map((id) => Message.SucceededDeleteTransaction({ transactionId: id })),
      Effect.catch((error) => Effect.succeed(Message.FailedDeleteTransaction({ error: error.message }))),
      Effect.provide(Api.layer),
    ),
})

export const FocusDialog = Command.define('FocusDialog', {
  messages: [Message.CompletedFocus],
  execute: Ui.focusDialog.pipe(Effect.as(Message.CompletedFocus())),
})

// INIT

export type UpdateReturn = Update.Return<Model, Message>

/** Called by the root every time this route is entered. */
export const init = (params: { accountId: string }): UpdateReturn => ({
  model: { accountId: params.accountId, data: TransactionsAsyncData.Loading(), maybePendingDelete: Option.none() },
  commands: [FetchTransactions({ accountId: params.accountId })],
})

// UPDATE

const newestTransaction = (model: Model): Option.Option<Transaction> =>
  Option.flatMap(AsyncData.getData(model.data), (data) =>
    Array.head([...data.transactions].sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))),
  )

const openConfirm = (model: Model, transactionId: string, isUndoLast: boolean): UpdateReturn => ({
  model: {
    ...model,
    maybePendingDelete: Option.some({ transactionId, isUndoLast, isDeleting: false, maybeError: Option.none() }),
  },
  commands: [FocusDialog()],
})

/** Closes a confirmation whose transaction is gone (deleted elsewhere), unless its delete is running. */
const dropMissingPending = (
  maybePending: Option.Option<PendingDelete>,
  data: TransactionsData,
): Option.Option<PendingDelete> =>
  Option.filter(
    maybePending,
    (pending) => pending.isDeleting || data.transactions.some((transaction) => transaction.id === pending.transactionId),
  )

const modifyPending = (model: Model, f: (pending: PendingDelete) => PendingDelete): Model => ({
  ...model,
  maybePendingDelete: Option.map(model.maybePendingDelete, f),
})

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    ClickedBack: () => ({ model, commands: [NavigateBack()] }),
    CompletedNavigateBack: () => ({ model }),
    // A late response for another account (the person navigated on) is dropped.
    SucceededFetchTransactions: ({ accountId, data }) =>
      accountId !== model.accountId
        ? { model }
        : {
            model: {
              ...model,
              data: TransactionsAsyncData.Success({ data }),
              maybePendingDelete: dropMissingPending(model.maybePendingDelete, data),
            },
          },
    FailedFetchTransactions: ({ accountId, error }) =>
      accountId !== model.accountId
        ? { model }
        : {
            model: {
              ...model,
              data: Option.match(AsyncData.getData(model.data), {
                onNone: () => TransactionsAsyncData.Failure({ error }),
                onSome: (data) => TransactionsAsyncData.Stale({ data, error }),
              }),
            },
          },
    // Another tab or device wrote: re-fetch quietly, keeping what's on screen.
    ReceivedLiveChange: () => ({ model, commands: [FetchTransactions({ accountId: model.accountId })] }),
    CompletedFocus: () => ({ model }),
    ClickedRetry: () => ({
      model: { ...model, data: TransactionsAsyncData.Loading() },
      commands: [FetchTransactions({ accountId: model.accountId })],
    }),
    ClickedTransaction: ({ transactionId }) => openConfirm(model, transactionId, false),
    ClickedUndoLast: () =>
      Option.match(newestTransaction(model), {
        onNone: () => ({ model }),
        onSome: (transaction) => openConfirm(model, transaction.id, true),
      }),
    ClickedCancelDelete: () =>
      Option.exists(model.maybePendingDelete, (pending) => pending.isDeleting)
        ? { model }
        : { model: { ...model, maybePendingDelete: Option.none() } },
    ClickedConfirmDelete: () =>
      Option.match(model.maybePendingDelete, {
        onNone: () => ({ model }),
        onSome: (pending) =>
          pending.isDeleting
            ? { model }
            : {
                model: modifyPending(model, (current) => ({ ...current, isDeleting: true, maybeError: Option.none() })),
                commands: [DeleteTransaction({ transactionId: pending.transactionId })],
              },
      }),
    SucceededDeleteTransaction: ({ transactionId }) => ({
      model: {
        ...model,
        maybePendingDelete: Option.none(),
        data: Option.match(AsyncData.getData(model.data), {
          onNone: () => TransactionsAsyncData.Loading(),
          onSome: (data) =>
            TransactionsAsyncData.Refreshing({
              data: { ...data, transactions: data.transactions.filter((transaction) => transaction.id !== transactionId) },
            }),
        }),
      },
      commands: [FetchTransactions({ accountId: model.accountId })],
    }),
    FailedDeleteTransaction: ({ error }) => ({
      model: modifyPending(model, (current) => ({ ...current, isDeleting: false, maybeError: Option.some(error) })),
    }),
  })

// SUBSCRIPTION

/** Live updates, and Escape cancels the delete confirmation while it is open. */
export const subscriptions: Subscription.Subscriptions<Model, Message> = Subscription.make<Model, Message>()(
  (entry) => ({
    transactionsLive: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () => Live.changes.pipe(Stream.map(() => Message.ReceivedLiveChange())),
      },
    ),
    transactionsEscape: entry(
      { isConfirming: Schema.Boolean },
      {
        modelToDependencies: (model) => ({ isConfirming: Option.isSome(model.maybePendingDelete) }),
        dependenciesToStream: ({ isConfirming }) =>
          isConfirming ? Ui.escapeKeyStream(Message.ClickedCancelDelete()) : Stream.empty,
      },
    ),
  }),
)

// VIEW

const ARROW_PATHS: Record<TransactionKind, ReadonlyArray<string>> = {
  Deposit: ['M12 6.5v11', 'M7.5 13l4.5 4.5 4.5-4.5'],
  Withdrawal: ['M12 17.5v-11', 'M7.5 11L12 6.5 16.5 11'],
  TransferIn: ['M6.5 9h11', 'M14 5.5L17.5 9 14 12.5', 'M17.5 15h-11', 'M10 11.5L6.5 15l3.5 3.5'],
  TransferOut: ['M6.5 9h11', 'M14 5.5L17.5 9 14 12.5', 'M17.5 15h-11', 'M10 11.5L6.5 15l3.5 3.5'],
}

const kindClass = (kind: TransactionKind): string =>
  kind === 'Deposit' ? 'deposit' : kind === 'Withdrawal' ? 'withdrawal' : 'transfer'

/** SF Symbols `arrow.down.circle.fill` / `arrow.up…` / `arrow.left.arrow.right…` look-alike. */
const kindIcon = (h: HtmlBuilder<Message>, kind: TransactionKind): Html =>
  h.span(
    [h.Class(`transactions-icon transactions-icon--${kindClass(kind)}`)],
    [
      h.svg(
        [
          h.ViewBox('0 0 24 24'),
          h.Attribute('width', '18'),
          h.Attribute('height', '18'),
          h.Fill('none'),
          h.Stroke('currentColor'),
          h.StrokeWidth('2.4'),
          h.StrokeLinecap('round'),
          h.StrokeLinejoin('round'),
          h.AriaHidden(true),
        ],
        ARROW_PATHS[kind].map((d) => h.path([h.D(d)])),
      ),
    ],
  )

const lineView = (line: TransactionLine, h: HtmlBuilder<Message>): Html =>
  h.keyed('li')(
    line.transaction.id,
    [h.Class('transactions-item')],
    [
      h.button(
        [
          h.Type('button'),
          h.Class('transactions-row ui-pressable'),
          h.AriaLabel(`${line.title}, ${formatSignedAmount(line.signedCents)}, ${formatTime(line.transaction.createdAt)}. Delete…`),
          h.OnClick(Message.ClickedTransaction({ transactionId: line.transaction.id })),
        ],
        [
          kindIcon(h, line.kind),
          h.span(
            [h.Class('transactions-row-text')],
            [
              h.span([h.Class('ui-text-body transactions-row-title')], [line.title]),
              h.span([h.Class('ui-text-footnote ui-text-secondary ui-tabular')], [formatTime(line.transaction.createdAt)]),
            ],
          ),
          h.span(
            [
              h.Class(
                `ui-text-headline ui-tabular transactions-amount ${line.signedCents >= 0 ? 'transactions-amount--in' : 'transactions-amount--out'}`,
              ),
            ],
            [formatSignedAmount(line.signedCents)],
          ),
        ],
      ),
    ],
  )

const groupView = (group: DayGroup, h: HtmlBuilder<Message>): Html =>
  h.keyed('section')(
    group.key,
    [h.Class('transactions-group'), h.AriaLabel(group.label)],
    [
      Ui.sectionHeader(h, group.label),
      h.ul([h.Class('ui-surface transactions-list')], group.lines.map((line) => lineView(line, h))),
    ],
  )

const emptyView = (data: TransactionsData, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class('ui-center')],
    [
      h.div([h.Class('transactions-empty-icon')], [
        h.svg(
          [
            h.ViewBox('0 0 24 24'),
            h.Attribute('width', '56'),
            h.Attribute('height', '56'),
            h.Fill('none'),
            h.Stroke('currentColor'),
            h.StrokeWidth('1.6'),
            h.StrokeLinecap('round'),
            h.StrokeLinejoin('round'),
            h.AriaHidden(true),
          ],
          [
            h.path([h.D('M3 13.5l2.6-7.2A2 2 0 0 1 7.5 5h9a2 2 0 0 1 1.9 1.3l2.6 7.2')]),
            h.path([h.D('M3 13.5V18a1.5 1.5 0 0 0 1.5 1.5h15A1.5 1.5 0 0 0 21 18v-4.5h-5.5a3.5 3.5 0 0 1-7 0z')]),
          ],
        ),
      ]),
      h.p([h.Class('ui-text-body ui-text-secondary'), h.Style({ margin: '0' })], ['No transactions yet']),
      ...(Option.isNone(data.account.archivedAt)
        ? [
            h.div([h.Class('ui-empty-actions')], [
              Ui.pillLink(h, {
                href: depositRouter({ accountId: data.account.id }),
                label: 'Make a Deposit',
                icon: 'plus',
                tone: 'Primary',
              }),
            ]),
          ]
        : []),
    ],
  )

const historyView = (data: TransactionsData, h: HtmlBuilder<Message>): Html => {
  const groups = groupByDay(data.transactions, data.account.id, accountNames(data.knownAccounts), data.fetchedAt)
  return Array.match(groups, {
    onEmpty: () => emptyView(data, h),
    onNonEmpty: (nonEmpty) => h.div([h.Class('transactions-history')], nonEmpty.map((group) => groupView(group, h))),
  })
}

const confirmView = (model: Model, data: TransactionsData, pending: PendingDelete, h: HtmlBuilder<Message>): Html => {
  const maybeLine = Option.map(
    Array.findFirst(data.transactions, (transaction) => transaction.id === pending.transactionId),
    (transaction) => describeTransaction(transaction, model.accountId, accountNames(data.knownAccounts)),
  )
  return Ui.alertDialog(h, {
    id: 'transactions-delete',
    title: pending.isUndoLast ? 'Undo Last Transaction' : 'Delete Transaction',
    message: Option.match(maybeLine, { onNone: () => 'This action cannot be undone.', onSome: confirmationMessage }),
    maybeError: pending.maybeError,
    actions: [
      { label: 'Cancel', style: 'Cancel', onClick: Message.ClickedCancelDelete(), isDisabled: pending.isDeleting },
      {
        label: pending.isDeleting ? 'Deleting…' : 'Delete',
        style: 'Destructive',
        onClick: Message.ClickedConfirmDelete(),
        isDisabled: pending.isDeleting,
      },
    ],
    onDismiss: Message.ClickedCancelDelete(),
  })
}

export const view = Submodel.defineView<Model, Message>((model, h): Html => {
  const maybeData = AsyncData.getData(model.data)
  const hasTransactions = Option.exists(maybeData, (data) => Array.isReadonlyArrayNonEmpty(data.transactions))
  const content = AsyncData.match(model.data, {
    onIdle: () => Ui.loadingState(h),
    onLoading: () => Ui.loadingState(h),
    onRefreshing: (data) => historyView(data, h),
    onFailure: (error) => Ui.errorState(h, { message: error, maybeRetry: Option.some(Message.ClickedRetry()) }),
    onStale: ({ data }) => historyView(data, h),
    onSuccess: (data) => historyView(data, h),
  })
  const maybeConfirm = Option.flatMap(model.maybePendingDelete, (pending) =>
    Option.map(maybeData, (data) => confirmView(model, data, pending, h)),
  )
  return Ui.withDialog(h, {
    className: 'transactions-root',
    page: Ui.page(h, {
        header: Ui.largeTitleHeader(h, {
          title: 'Transactions',
          ...Option.match(maybeData, {
            onNone: () => ({}),
            onSome: (data) => ({ subtitle: `${data.account.name} · ${formatCurrency(data.account.balanceCents)}` }),
          }),
          leading: [Ui.iconButton(h, { onClick: Message.ClickedBack(), icon: 'chevronLeft', label: 'Back' })],
          trailing: hasTransactions
            ? [Ui.iconButton(h, { onClick: Message.ClickedUndoLast(), icon: 'arrowUturnBackward', label: 'Undo Last Transaction' })]
            : [],
        }),
        content: [content],
      }),
    maybeDialog: maybeConfirm,
  })
})
