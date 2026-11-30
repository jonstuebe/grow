import { Array, Effect, Option, Schema, Stream } from 'effect'
import { AsyncData, Command, Submodel, Subscription, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { back } from 'foldkit/navigation'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import { Account } from '../../../shared/entities'
import * as Api from '../../api'
import * as Live from '../../live'
import { accountDetailRouter, homeRouter } from '../../route'
import * as Ui from '../../ui'

import './archived.css'

/**
 * Archived (`/archived`), ported from RN `app/archived.tsx`: archived
 * accounts, most recently archived first, each with Restore (alert, RN copy)
 * and Delete (action sheet). Rows open the account's page (read-only there).
 */

// MODEL

export const ArchivedAsyncData = AsyncData.Schema(Schema.Array(Account), Schema.String)

export const Confirmation = defineTaggedUnion({
  ConfirmRestore: { account: Account },
  ConfirmDelete: { account: Account },
})
export type Confirmation = typeof Confirmation.Type

export const Model = Schema.Struct({
  accounts: ArchivedAsyncData.schema,
  maybeConfirmation: Schema.Option(Confirmation),
  maybePendingId: Schema.Option(Schema.String),
  maybeActionError: Schema.Option(Schema.String),
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  SucceededFetchArchived: { accounts: Schema.Array(Account) },
  FailedFetchArchived: { error: Schema.String },
  ClickedRetry: {},
  ClickedBack: {},
  ClickedRestore: { account: Account },
  ClickedDelete: { account: Account },
  ConfirmedRestore: {},
  ConfirmedDelete: {},
  DismissedConfirmation: {},
  SucceededRemoveAccount: { id: Schema.String },
  FailedMutation: { error: Schema.String },
  CompletedNavigate: {},
  CompletedFocus: {},
  ReceivedLiveChange: {},
})
export type Message = typeof Message.Type

// COMMAND

export const FetchArchived = Command.define('FetchArchived', {
  messages: [Message.SucceededFetchArchived, Message.FailedFetchArchived],
  execute: Api.listArchivedAccounts.pipe(
    Effect.map((accounts) => Message.SucceededFetchArchived({ accounts })),
    Effect.catch((error) => Effect.succeed(Message.FailedFetchArchived({ error: error.message }))),
    Effect.provide(Api.layer),
  ),
})

export const RestoreAccount = Command.define('RestoreAccount', {
  args: { id: Schema.String },
  messages: [Message.SucceededRemoveAccount, Message.FailedMutation],
  execute: ({ id }) =>
    Api.unarchiveAccount(id).pipe(
      Effect.as(Message.SucceededRemoveAccount({ id })),
      Effect.catch((error) => Effect.succeed(Message.FailedMutation({ error: error.message }))),
      Effect.provide(Api.layer),
    ),
})

export const DeleteAccount = Command.define('DeleteAccount', {
  args: { id: Schema.String },
  messages: [Message.SucceededRemoveAccount, Message.FailedMutation],
  execute: ({ id }) =>
    Api.deleteAccount(id).pipe(
      Effect.as(Message.SucceededRemoveAccount({ id })),
      Effect.catch((error) => Effect.succeed(Message.FailedMutation({ error: error.message }))),
      Effect.provide(Api.layer),
    ),
})

export const NavigateBack = Command.define('NavigateBack', {
  messages: [Message.CompletedNavigate],
  execute: back().pipe(Effect.as(Message.CompletedNavigate())),
})

export const FocusDialog = Command.define('FocusDialog', {
  messages: [Message.CompletedFocus],
  execute: Ui.focusDialog.pipe(Effect.as(Message.CompletedFocus())),
})

// INIT

export type UpdateReturn = Update.Return<Model, Message>

export const initialModel: Model = {
  accounts: ArchivedAsyncData.Loading(),
  maybeConfirmation: Option.none(),
  maybePendingId: Option.none(),
  maybeActionError: Option.none(),
}

/** Called by the root every time this route is entered. */
export const init = (): UpdateReturn => ({ model: initialModel, commands: [FetchArchived()] })

// UPDATE

const confirm = (model: Model, confirmation: Confirmation): UpdateReturn =>
  Option.isSome(model.maybePendingId)
    ? { model }
    : {
        model: modifyFields(model, {
          maybeConfirmation: () => Option.some(confirmation),
          maybeActionError: () => Option.none(),
        }),
        commands: [FocusDialog()],
      }

const start = (model: Model, tag: Confirmation['_tag']): UpdateReturn =>
  Option.match(
    Option.filter(model.maybeConfirmation, (confirmation) => confirmation._tag === tag),
    {
      onNone: () => ({ model }),
      onSome: ({ account }) => ({
        model: modifyFields(model, {
          maybeConfirmation: () => Option.none(),
          maybePendingId: () => Option.some(account.id),
        }),
        commands: [tag === 'ConfirmRestore' ? RestoreAccount({ id: account.id }) : DeleteAccount({ id: account.id })],
      }),
    },
  )

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    SucceededFetchArchived: ({ accounts }) => ({
      model: modifyFields(model, { accounts: () => ArchivedAsyncData.Success({ data: accounts }) }),
    }),
    FailedFetchArchived: ({ error }) => ({
      model: modifyFields(model, {
        accounts: (current) =>
          Option.match(AsyncData.getData(current), {
            onNone: () => ArchivedAsyncData.Failure({ error }),
            onSome: (data) => ArchivedAsyncData.Stale({ data, error }),
          }),
      }),
    }),
    ClickedRetry: () => ({
      model: modifyFields(model, { accounts: () => ArchivedAsyncData.Loading() }),
      commands: [FetchArchived()],
    }),
    ClickedBack: () => ({ model, commands: [NavigateBack()] }),
    ClickedRestore: ({ account }) => confirm(model, Confirmation.ConfirmRestore({ account })),
    ClickedDelete: ({ account }) => confirm(model, Confirmation.ConfirmDelete({ account })),
    ConfirmedRestore: () => start(model, 'ConfirmRestore'),
    ConfirmedDelete: () => start(model, 'ConfirmDelete'),
    DismissedConfirmation: () => ({ model: modifyFields(model, { maybeConfirmation: () => Option.none() }) }),
    SucceededRemoveAccount: ({ id }) => ({
      model: modifyFields(model, {
        maybePendingId: () => Option.none(),
        accounts: (current) =>
          Option.match(AsyncData.getData(current), {
            onNone: () => current,
            onSome: (accounts) =>
              ArchivedAsyncData.Success({ data: Array.filter(accounts, (account) => account.id !== id) }),
          }),
      }),
    }),
    FailedMutation: ({ error }) => ({
      model: modifyFields(model, { maybePendingId: () => Option.none(), maybeActionError: () => Option.some(error) }),
    }),
    CompletedNavigate: () => ({ model }),
    CompletedFocus: () => ({ model }),
    // Another tab or device wrote: re-fetch quietly, keeping what's on screen.
    ReceivedLiveChange: () => ({ model, commands: [FetchArchived()] }),
  })

// SUBSCRIPTION

export const subscriptions: Subscription.Subscriptions<Model, Message> = Subscription.make<Model, Message>()(
  (entry) => ({
    archivedLive: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () => Live.changes.pipe(Stream.map(() => Message.ReceivedLiveChange())),
      },
    ),
    archivedEscape: entry(
      { hasDialog: Schema.Boolean },
      {
        modelToDependencies: (model) => ({ hasDialog: Option.isSome(model.maybeConfirmation) }),
        dependenciesToStream: ({ hasDialog }) =>
          hasDialog ? Ui.escapeKeyStream(Message.DismissedConfirmation()) : Stream.empty,
      },
    ),
  }),
)

// VIEW

type H = HtmlBuilder<Message>

const rowView = (account: Account, maybePendingId: Option.Option<string>, h: H): Html => {
  const isBusy = Option.isSome(maybePendingId)
  const isPending = Option.contains(maybePendingId, account.id)
  return h.keyed('div')(
    account.id,
    [h.Class('ui-account-line archived-row'), h.DataAttribute('pending', String(isPending))],
    [
      Ui.accountRow(h, { account, href: accountDetailRouter({ accountId: account.id }) }),
      Ui.iconButton(h, {
        onClick: Message.ClickedRestore({ account }),
        icon: 'arrowUturnBackward',
        label: `Restore ${account.name}`,
        tone: 'Blue',
        size: 'Large',
        isDisabled: isBusy,
      }),
      Ui.iconButton(h, {
        onClick: Message.ClickedDelete({ account }),
        icon: 'trash',
        label: `Delete ${account.name}`,
        tone: 'Red',
        size: 'Large',
        isDisabled: isBusy,
      }),
    ],
  )
}

const emptyView = (h: H): Html =>
  h.div(
    [h.Class('archived-empty')],
    [
      Ui.emptyState(h, {
        icon: 'archivebox',
        title: 'No Archived Accounts',
        body: 'Accounts you archive will show up here.',
        actions: [Ui.pillLink(h, { href: homeRouter(), label: 'Back to Accounts' })],
      }),
    ],
  )

const listView = (model: Model, accounts: ReadonlyArray<Account>, h: H): Html =>
  Array.match(accounts, {
    onEmpty: () => emptyView(h),
    onNonEmpty: (nonEmpty) =>
      h.section(
        [h.Class('ui-list'), h.AriaLabel('Archived accounts')],
        [
          ...Ui.maybeView(model.maybeActionError, (error) =>
            h.div([h.Class('archived-error')], [Ui.fieldError(h, { message: error })]),
          ),
          ...Array.map(nonEmpty, (account) => rowView(account, model.maybePendingId, h)),
        ],
      ),
  })

const confirmationView = (confirmation: Confirmation, h: H): Html =>
  Confirmation.match(confirmation, {
    ConfirmRestore: ({ account }) =>
      Ui.alertDialog(h, {
        id: 'archived-restore',
        title: 'Restore Account',
        message: `Are you sure you want to restore "${account.name}"? This will move it back to your accounts list.`,
        actions: [
          { label: 'Cancel', style: 'Cancel', onClick: Message.DismissedConfirmation() },
          { label: 'Restore', style: 'Default', onClick: Message.ConfirmedRestore() },
        ],
        onDismiss: Message.DismissedConfirmation(),
      }),
    ConfirmDelete: ({ account }) =>
      Ui.actionSheet(h, {
        id: 'archived-delete',
        title: `Delete "${account.name}"?`,
        message: 'This account and its transactions will be permanently deleted. This can’t be undone.',
        actions: [{ label: 'Delete Account', style: 'Destructive', onClick: Message.ConfirmedDelete() }],
        cancel: { label: 'Cancel', style: 'Cancel', onClick: Message.DismissedConfirmation() },
      }),
  })

export const view = Submodel.defineView<Model, Message>((model, h): Html => {
  const content = AsyncData.match(model.accounts, {
    onIdle: () => Ui.loadingState(h),
    onLoading: () => Ui.loadingState(h),
    onRefreshing: (accounts) => listView(model, accounts, h),
    onFailure: (error) => Ui.errorState(h, { message: error, maybeRetry: Option.some(Message.ClickedRetry()) }),
    onStale: ({ data }) => listView(model, data, h),
    onSuccess: (accounts) => listView(model, accounts, h),
  })
  return Ui.withDialog(h, {
    className: 'archived',
    page: Ui.page(h, {
        header: Ui.largeTitleHeader(h, {
          title: 'Archived',
          leading: [Ui.iconButton(h, { onClick: Message.ClickedBack(), icon: 'chevronLeft', label: 'Back' })],
        }),
        content: [content],
      }),
    maybeDialog: Option.map(model.maybeConfirmation, (confirmation) => confirmationView(confirmation, h)),
  })
})
