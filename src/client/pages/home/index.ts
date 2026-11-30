import { Array, Effect, Option, Schema, Stream } from 'effect'
import { AsyncData, Command, Submodel, Subscription, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { modifyFields } from 'foldkit/struct'

import { SummaryResponse } from '../../../shared/api'
import { Account } from '../../../shared/entities'
import { formatCurrency } from '../../../shared/format'
import * as Api from '../../api'
import * as Live from '../../live'
import {
  accountDetailRouter,
  archivedRouter,
  depositRouter,
  importRouter,
  newAccountRouter,
  settingsRouter,
  transferRouter,
  withdrawRouter,
} from '../../route'
import * as Ui from '../../ui'

/**
 * Home (`/`): active accounts with progress, total balance, and the toolbar.
 * THE REFERENCE PAGE: copy its shape (Model with AsyncData, Fetch Command via
 * `Api.*` + `Api.layer`, `Submodel.defineView`, `Ui.page`) for other pages.
 */

// MODEL

export const HomeData = Schema.Struct({
  accounts: Schema.Array(Account),
  summary: SummaryResponse,
})
export type HomeData = typeof HomeData.Type

export const HomeAsyncData = AsyncData.Schema(HomeData, Schema.String)

export const Model = Schema.Struct({
  data: HomeAsyncData.schema,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  SucceededFetchHome: { data: HomeData },
  FailedFetchHome: { error: Schema.String },
  ClickedRetry: {},
  ReceivedLiveChange: {},
})
export type Message = typeof Message.Type

// COMMAND

export const FetchHome = Command.define('FetchHome', {
  messages: [Message.SucceededFetchHome, Message.FailedFetchHome],
  execute: Effect.all([Api.listAccounts, Api.getSummary], { concurrency: 'unbounded' }).pipe(
    Effect.map(([accounts, summary]) => Message.SucceededFetchHome({ data: { accounts, summary } })),
    Effect.catch((error) => Effect.succeed(Message.FailedFetchHome({ error: error.message }))),
    Effect.provide(Api.layer),
  ),
})

// INIT

export type UpdateReturn = Update.Return<Model, Message>

/** Called by the root every time `/` is entered, so data is always fresh. */
export const init = (): UpdateReturn => ({
  model: { data: HomeAsyncData.Loading() },
  commands: [FetchHome()],
})

// UPDATE

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    SucceededFetchHome: ({ data }) => ({
      model: modifyFields(model, { data: () => HomeAsyncData.Success({ data }) }),
    }),
    FailedFetchHome: ({ error }) => ({
      model: modifyFields(model, {
        data: (current) =>
          Option.match(AsyncData.getData(current), {
            onNone: () => HomeAsyncData.Failure({ error }),
            onSome: (data) => HomeAsyncData.Stale({ data, error }),
          }),
      }),
    }),
    ClickedRetry: () => ({
      model: modifyFields(model, { data: () => HomeAsyncData.Loading() }),
      commands: [FetchHome()],
    }),
    // Another tab or device wrote: re-fetch quietly, keeping what's on screen.
    ReceivedLiveChange: () => ({ model, commands: [FetchHome()] }),
  })

// SUBSCRIPTION

/**
 * Streams this page listens to (keyboard, timers, live updates). The root
 * lifts them and runs them only while this page is shown. Keys are global
 * across pages, so prefix each with the page name (e.g. `homeKeyboard`).
 */
export const subscriptions: Subscription.Subscriptions<Model, Message> = Subscription.make<Model, Message>()(
  (entry) => ({
    homeLive: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () => Live.changes.pipe(Stream.map(() => Message.ReceivedLiveChange())),
      },
    ),
  }),
)

// VIEW

const settingsLink = (h: HtmlBuilder<Message>): Html =>
  Ui.iconLink(h, { href: settingsRouter(), icon: 'gear', label: 'Settings' })

/** What the root tells the view: the account open beside the sidebar on wide screens, if any. */
export type ViewInputs = Readonly<{ maybeSelectedAccountId: Option.Option<string> }>

const accountLineView = (account: Account, viewInputs: ViewInputs, h: HtmlBuilder<Message>): Html =>
  h.keyed('div')(
    account.id,
    [h.Class('ui-account-line')],
    [
      Ui.accountRow(h, {
        account,
        href: accountDetailRouter({ accountId: account.id }),
        isSelected: Option.contains(viewInputs.maybeSelectedAccountId, account.id),
      }),
      Ui.iconLink(h, {
        href: withdrawRouter({ accountId: account.id }),
        icon: 'minus',
        label: `Withdraw from ${account.name}`,
        tone: 'Red',
        size: 'Large',
      }),
      Ui.iconLink(h, {
        href: depositRouter({ accountId: account.id }),
        icon: 'plus',
        label: `Deposit to ${account.name}`,
        tone: 'Blue',
        size: 'Large',
      }),
    ],
  )

const emptyView = (h: HtmlBuilder<Message>): Html =>
  Ui.emptyState(h, {
    icon: 'leaf',
    title: 'Start Growing',
    body: 'Create your first savings goal to begin tracking your progress.',
    actions: [
      Ui.pillLink(h, { href: newAccountRouter(), label: 'Create Goal', icon: 'plus', tone: 'Primary' }),
      Ui.pillLink(h, { href: importRouter(), label: 'Import Backup', icon: 'squareAndArrowDown' }),
    ],
  })

const accountsView = (data: HomeData, viewInputs: ViewInputs, h: HtmlBuilder<Message>): Html =>
  Array.match(data.accounts, {
    onEmpty: () => emptyView(h),
    onNonEmpty: (accounts) =>
      h.section([h.Class('ui-list'), h.AriaLabel('Accounts')], Array.map(accounts, (account) => accountLineView(account, viewInputs, h))),
  })

const toolbarView = (maybeData: Option.Option<HomeData>, h: HtmlBuilder<Message>): Html => {
  const activeCount = Option.match(maybeData, { onNone: () => 0, onSome: (data) => data.summary.activeAccountCount })
  const archivedCount = Option.match(maybeData, { onNone: () => 0, onSome: (data) => data.summary.archivedAccountCount })
  return Ui.bottomToolbar(h, {
    leading: [
      ...(activeCount >= 2 ? [Ui.iconLink(h, { href: transferRouter(), icon: 'arrowUpArrowDown', label: 'Transfer' })] : []),
      ...(archivedCount > 0 ? [Ui.iconLink(h, { href: archivedRouter(), icon: 'archivebox', label: 'Archived' })] : []),
    ],
    trailing: [Ui.iconLink(h, { href: newAccountRouter(), icon: 'plus', label: 'New Goal' })],
  })
}

const headerView = (maybeData: Option.Option<HomeData>, h: HtmlBuilder<Message>): Html =>
  Option.match(
    Option.filter(maybeData, (data) => Array.isReadonlyArrayNonEmpty(data.accounts)),
    {
      onNone: () => Ui.largeTitleHeader(h, { title: 'Grow', trailing: [settingsLink(h)] }),
      onSome: (data) =>
        Ui.largeTitleHeader(h, {
          title: formatCurrency(data.summary.totalBalanceCents),
          subtitle: 'Total savings',
          trailing: [settingsLink(h)],
        }),
    },
  )

export const view = Submodel.defineView<Model, Message, ViewInputs>((model, viewInputs, h): Html => {
  const maybeData = AsyncData.getData(model.data)
  const content = AsyncData.match(model.data, {
    onIdle: () => Ui.loadingState(h),
    onLoading: () => Ui.loadingState(h),
    onRefreshing: (data) => accountsView(data, viewInputs, h),
    onFailure: (error) => Ui.errorState(h, { message: error, maybeRetry: Option.some(Message.ClickedRetry()) }),
    onStale: ({ data }) => accountsView(data, viewInputs, h),
    onSuccess: (data) => accountsView(data, viewInputs, h),
  })
  return Ui.page(h, {
    header: headerView(maybeData, h),
    content: [content],
    toolbar: toolbarView(maybeData, h),
  })
})
