import { Effect, Option, Schema } from 'effect'
import { Command, Runtime, Subscription, Update } from 'foldkit'
import type { Document, Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { UrlRequest, load, pushUrl } from 'foldkit/navigation'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'
import { Url, toString as urlToString } from 'foldkit/url'

import * as AccountDetail from './pages/account-detail'
import * as Archived from './pages/archived'
import * as Deposit from './pages/deposit'
import * as Home from './pages/home'
import * as Import from './pages/import'
import * as NewAccount from './pages/new-account'
import * as Settings from './pages/settings'
import * as Transactions from './pages/transactions'
import * as Transfer from './pages/transfer'
import * as Withdraw from './pages/withdraw'
import { AppRoute, homeRouter, urlToAppRoute } from './route'
import * as Ui from './ui'

/**
 * ROOT. Owns routing and nothing else: on every URL change it builds a fresh
 * Model for the matching page with that page's `init`, and forwards page
 * Messages to that page's `update`. Pages never import each other or this
 * file; they navigate with `<a href>` (route builders in `route.ts`) or
 * `pushUrl` / `back` Commands of their own.
 *
 * Adding a page = add a route in `route.ts`, a variant to `Page`, a
 * `Got*Message`, a fold, and a branch in `initPage` / `pageView`. Changing a
 * page's internals never touches this file.
 */

// MODEL

export const Page = defineTaggedUnion({
  Home: { model: Home.Model },
  NewAccount: { model: NewAccount.Model },
  AccountDetail: { model: AccountDetail.Model },
  Archived: { model: Archived.Model },
  Deposit: { model: Deposit.Model },
  Withdraw: { model: Withdraw.Model },
  Transfer: { model: Transfer.Model },
  Transactions: { model: Transactions.Model },
  Import: { model: Import.Model },
  Settings: { model: Settings.Model },
  NotFound: { path: Schema.String },
})
export type Page = typeof Page.Type

export const Model = Schema.Struct({
  route: AppRoute,
  page: Page,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  CompletedNavigateInternal: {},
  CompletedLoadExternal: {},
  ClickedLink: { request: UrlRequest },
  ChangedUrl: { url: Url },
  GotHomeMessage: { message: Home.Message },
  GotNewAccountMessage: { message: NewAccount.Message },
  GotAccountDetailMessage: { message: AccountDetail.Message },
  GotArchivedMessage: { message: Archived.Message },
  GotDepositMessage: { message: Deposit.Message },
  GotWithdrawMessage: { message: Withdraw.Message },
  GotTransferMessage: { message: Transfer.Message },
  GotTransactionsMessage: { message: Transactions.Message },
  GotImportMessage: { message: Import.Message },
  GotSettingsMessage: { message: Settings.Message },
})
export type Message = typeof Message.Type

// COMMAND

const NavigateInternal = Command.define('NavigateInternal', {
  args: { url: Schema.String },
  messages: [Message.CompletedNavigateInternal],
  execute: ({ url }) => pushUrl(url).pipe(Effect.as(Message.CompletedNavigateInternal())),
})

const LoadExternal = Command.define('LoadExternal', {
  args: { href: Schema.String },
  messages: [Message.CompletedLoadExternal],
  execute: ({ href }) => load(href).pipe(Effect.as(Message.CompletedLoadExternal())),
})

// INIT

type UpdateReturn = Update.Return<Model, Message>

const initPage = (route: AppRoute): UpdateReturn =>
  AppRoute.match<UpdateReturn>(route, {
    Home: () =>
      Update.foldChildInit(Home.init(), {
        toParentModel: (model) => ({ route, page: Page.Home({ model }) }),
        toParentMessage: (message) => Message.GotHomeMessage({ message }),
      }),
    NewAccount: () =>
      Update.foldChildInit(NewAccount.init(), {
        toParentModel: (model) => ({ route, page: Page.NewAccount({ model }) }),
        toParentMessage: (message) => Message.GotNewAccountMessage({ message }),
      }),
    AccountDetail: ({ accountId }) =>
      Update.foldChildInit(AccountDetail.init({ accountId }), {
        toParentModel: (model) => ({ route, page: Page.AccountDetail({ model }) }),
        toParentMessage: (message) => Message.GotAccountDetailMessage({ message }),
      }),
    Archived: () =>
      Update.foldChildInit(Archived.init(), {
        toParentModel: (model) => ({ route, page: Page.Archived({ model }) }),
        toParentMessage: (message) => Message.GotArchivedMessage({ message }),
      }),
    Deposit: ({ accountId }) =>
      Update.foldChildInit(Deposit.init({ accountId }), {
        toParentModel: (model) => ({ route, page: Page.Deposit({ model }) }),
        toParentMessage: (message) => Message.GotDepositMessage({ message }),
      }),
    Withdraw: ({ accountId }) =>
      Update.foldChildInit(Withdraw.init({ accountId }), {
        toParentModel: (model) => ({ route, page: Page.Withdraw({ model }) }),
        toParentMessage: (message) => Message.GotWithdrawMessage({ message }),
      }),
    Transfer: () =>
      Update.foldChildInit(Transfer.init(), {
        toParentModel: (model) => ({ route, page: Page.Transfer({ model }) }),
        toParentMessage: (message) => Message.GotTransferMessage({ message }),
      }),
    Transactions: ({ accountId }) =>
      Update.foldChildInit(Transactions.init({ accountId }), {
        toParentModel: (model) => ({ route, page: Page.Transactions({ model }) }),
        toParentMessage: (message) => Message.GotTransactionsMessage({ message }),
      }),
    Import: () =>
      Update.foldChildInit(Import.init(), {
        toParentModel: (model) => ({ route, page: Page.Import({ model }) }),
        toParentMessage: (message) => Message.GotImportMessage({ message }),
      }),
    Settings: () =>
      Update.foldChildInit(Settings.init(), {
        toParentModel: (model) => ({ route, page: Page.Settings({ model }) }),
        toParentMessage: (message) => Message.GotSettingsMessage({ message }),
      }),
    NotFound: ({ path }) => ({ model: { route, page: Page.NotFound({ path }) } }),
  })

export const init: Runtime.RoutingApplicationInit<Model, Message> = (url: Url) => initPage(urlToAppRoute(url))

// UPDATE

const foldHome = Update.foldChild({
  update: Home.update,
  read: (model: Model) => (model.page._tag === 'Home' ? Option.some(model.page.model) : Option.none()),
  write: (model, nextHome) => modifyFields(model, { page: () => Page.Home({ model: nextHome }) }),
  toParentMessage: (message) => Message.GotHomeMessage({ message }),
})

const foldNewAccount = Update.foldChild({
  update: NewAccount.update,
  read: (model: Model) => (model.page._tag === 'NewAccount' ? Option.some(model.page.model) : Option.none()),
  write: (model, nextNewAccount) => modifyFields(model, { page: () => Page.NewAccount({ model: nextNewAccount }) }),
  toParentMessage: (message) => Message.GotNewAccountMessage({ message }),
})

const foldAccountDetail = Update.foldChild({
  update: AccountDetail.update,
  read: (model: Model) => (model.page._tag === 'AccountDetail' ? Option.some(model.page.model) : Option.none()),
  write: (model, nextAccountDetail) =>
    modifyFields(model, { page: () => Page.AccountDetail({ model: nextAccountDetail }) }),
  toParentMessage: (message) => Message.GotAccountDetailMessage({ message }),
})

const foldArchived = Update.foldChild({
  update: Archived.update,
  read: (model: Model) => (model.page._tag === 'Archived' ? Option.some(model.page.model) : Option.none()),
  write: (model, nextArchived) => modifyFields(model, { page: () => Page.Archived({ model: nextArchived }) }),
  toParentMessage: (message) => Message.GotArchivedMessage({ message }),
})

const foldDeposit = Update.foldChild({
  update: Deposit.update,
  read: (model: Model) => (model.page._tag === 'Deposit' ? Option.some(model.page.model) : Option.none()),
  write: (model, nextDeposit) => modifyFields(model, { page: () => Page.Deposit({ model: nextDeposit }) }),
  toParentMessage: (message) => Message.GotDepositMessage({ message }),
})

const foldWithdraw = Update.foldChild({
  update: Withdraw.update,
  read: (model: Model) => (model.page._tag === 'Withdraw' ? Option.some(model.page.model) : Option.none()),
  write: (model, nextWithdraw) => modifyFields(model, { page: () => Page.Withdraw({ model: nextWithdraw }) }),
  toParentMessage: (message) => Message.GotWithdrawMessage({ message }),
})

const foldTransfer = Update.foldChild({
  update: Transfer.update,
  read: (model: Model) => (model.page._tag === 'Transfer' ? Option.some(model.page.model) : Option.none()),
  write: (model, nextTransfer) => modifyFields(model, { page: () => Page.Transfer({ model: nextTransfer }) }),
  toParentMessage: (message) => Message.GotTransferMessage({ message }),
})

const foldTransactions = Update.foldChild({
  update: Transactions.update,
  read: (model: Model) => (model.page._tag === 'Transactions' ? Option.some(model.page.model) : Option.none()),
  write: (model, nextTransactions) =>
    modifyFields(model, { page: () => Page.Transactions({ model: nextTransactions }) }),
  toParentMessage: (message) => Message.GotTransactionsMessage({ message }),
})

const foldImport = Update.foldChild({
  update: Import.update,
  read: (model: Model) => (model.page._tag === 'Import' ? Option.some(model.page.model) : Option.none()),
  write: (model, nextImport) => modifyFields(model, { page: () => Page.Import({ model: nextImport }) }),
  toParentMessage: (message) => Message.GotImportMessage({ message }),
})

const foldSettings = Update.foldChild({
  update: Settings.update,
  read: (model: Model) => (model.page._tag === 'Settings' ? Option.some(model.page.model) : Option.none()),
  write: (model, nextSettings) => modifyFields(model, { page: () => Page.Settings({ model: nextSettings }) }),
  toParentMessage: (message) => Message.GotSettingsMessage({ message }),
})

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    CompletedNavigateInternal: () => ({ model }),
    CompletedLoadExternal: () => ({ model }),
    ClickedLink: ({ request }) =>
      UrlRequest.match<UpdateReturn>(request, {
        Internal: ({ url }) => ({ model, commands: [NavigateInternal({ url: urlToString(url) })] }),
        External: ({ href }) => ({ model, commands: [LoadExternal({ href })] }),
      }),
    ChangedUrl: ({ url }) => initPage(urlToAppRoute(url)),
    GotHomeMessage: ({ message }) => foldHome(model, message),
    GotNewAccountMessage: ({ message }) => foldNewAccount(model, message),
    GotAccountDetailMessage: ({ message }) => foldAccountDetail(model, message),
    GotArchivedMessage: ({ message }) => foldArchived(model, message),
    GotDepositMessage: ({ message }) => foldDeposit(model, message),
    GotWithdrawMessage: ({ message }) => foldWithdraw(model, message),
    GotTransferMessage: ({ message }) => foldTransfer(model, message),
    GotTransactionsMessage: ({ message }) => foldTransactions(model, message),
    GotImportMessage: ({ message }) => foldImport(model, message),
    GotSettingsMessage: ({ message }) => foldSettings(model, message),
  })

// SUBSCRIPTION

/** Every page's subscriptions, each running only while its page is shown. */
export const subscriptions = Subscription.aggregate(
  Subscription.lift(Home.subscriptions)<Model, Message>({
    read: (model) => (model.page._tag === 'Home' ? Option.some(model.page.model) : Option.none()),
    toParentMessage: (message) => Message.GotHomeMessage({ message }),
  }),
  Subscription.lift(NewAccount.subscriptions)<Model, Message>({
    read: (model) => (model.page._tag === 'NewAccount' ? Option.some(model.page.model) : Option.none()),
    toParentMessage: (message) => Message.GotNewAccountMessage({ message }),
  }),
  Subscription.lift(AccountDetail.subscriptions)<Model, Message>({
    read: (model) => (model.page._tag === 'AccountDetail' ? Option.some(model.page.model) : Option.none()),
    toParentMessage: (message) => Message.GotAccountDetailMessage({ message }),
  }),
  Subscription.lift(Archived.subscriptions)<Model, Message>({
    read: (model) => (model.page._tag === 'Archived' ? Option.some(model.page.model) : Option.none()),
    toParentMessage: (message) => Message.GotArchivedMessage({ message }),
  }),
  Subscription.lift(Deposit.subscriptions)<Model, Message>({
    read: (model) => (model.page._tag === 'Deposit' ? Option.some(model.page.model) : Option.none()),
    toParentMessage: (message) => Message.GotDepositMessage({ message }),
  }),
  Subscription.lift(Withdraw.subscriptions)<Model, Message>({
    read: (model) => (model.page._tag === 'Withdraw' ? Option.some(model.page.model) : Option.none()),
    toParentMessage: (message) => Message.GotWithdrawMessage({ message }),
  }),
  Subscription.lift(Transfer.subscriptions)<Model, Message>({
    read: (model) => (model.page._tag === 'Transfer' ? Option.some(model.page.model) : Option.none()),
    toParentMessage: (message) => Message.GotTransferMessage({ message }),
  }),
  Subscription.lift(Transactions.subscriptions)<Model, Message>({
    read: (model) => (model.page._tag === 'Transactions' ? Option.some(model.page.model) : Option.none()),
    toParentMessage: (message) => Message.GotTransactionsMessage({ message }),
  }),
  Subscription.lift(Import.subscriptions)<Model, Message>({
    read: (model) => (model.page._tag === 'Import' ? Option.some(model.page.model) : Option.none()),
    toParentMessage: (message) => Message.GotImportMessage({ message }),
  }),
  Subscription.lift(Settings.subscriptions)<Model, Message>({
    read: (model) => (model.page._tag === 'Settings' ? Option.some(model.page.model) : Option.none()),
    toParentMessage: (message) => Message.GotSettingsMessage({ message }),
  }),
)

// VIEW

const routeTitle = (route: AppRoute): string =>
  AppRoute.match(route, {
    Home: () => 'Grow',
    NewAccount: () => 'New Goal · Grow',
    AccountDetail: () => 'Account · Grow',
    Archived: () => 'Archived · Grow',
    Deposit: () => 'Deposit · Grow',
    Withdraw: () => 'Withdraw · Grow',
    Transfer: () => 'Transfer · Grow',
    Transactions: () => 'Transactions · Grow',
    Import: () => 'Import · Grow',
    Settings: () => 'Settings · Grow',
    NotFound: () => 'Not Found · Grow',
  })

const notFoundView = (path: string, h: HtmlBuilder<Message>): Html =>
  Ui.page(h, {
    header: Ui.largeTitleHeader(h, { title: 'Not Found' }),
    content: [
      Ui.emptyState(h, {
        icon: 'exclamationmark',
        title: 'Nothing here',
        body: `There is no page at ${path}.`,
        actions: [Ui.pillLink(h, { href: homeRouter(), label: 'Go Home', tone: 'Primary' })],
      }),
    ],
  })

const pageView = (page: Page, h: HtmlBuilder<Message>): Html =>
  Page.match(page, {
    Home: ({ model }) =>
      h.submodel({ slotId: 'home', model, view: Home.view, toParentMessage: (message) => Message.GotHomeMessage({ message }) }),
    NewAccount: ({ model }) =>
      h.submodel({
        slotId: 'new-account',
        model,
        view: NewAccount.view,
        toParentMessage: (message) => Message.GotNewAccountMessage({ message }),
      }),
    AccountDetail: ({ model }) =>
      h.submodel({
        slotId: 'account-detail',
        model,
        view: AccountDetail.view,
        toParentMessage: (message) => Message.GotAccountDetailMessage({ message }),
      }),
    Archived: ({ model }) =>
      h.submodel({
        slotId: 'archived',
        model,
        view: Archived.view,
        toParentMessage: (message) => Message.GotArchivedMessage({ message }),
      }),
    Deposit: ({ model }) =>
      h.submodel({
        slotId: 'deposit',
        model,
        view: Deposit.view,
        toParentMessage: (message) => Message.GotDepositMessage({ message }),
      }),
    Withdraw: ({ model }) =>
      h.submodel({
        slotId: 'withdraw',
        model,
        view: Withdraw.view,
        toParentMessage: (message) => Message.GotWithdrawMessage({ message }),
      }),
    Transfer: ({ model }) =>
      h.submodel({
        slotId: 'transfer',
        model,
        view: Transfer.view,
        toParentMessage: (message) => Message.GotTransferMessage({ message }),
      }),
    Transactions: ({ model }) =>
      h.submodel({
        slotId: 'transactions',
        model,
        view: Transactions.view,
        toParentMessage: (message) => Message.GotTransactionsMessage({ message }),
      }),
    Import: ({ model }) =>
      h.submodel({
        slotId: 'import',
        model,
        view: Import.view,
        toParentMessage: (message) => Message.GotImportMessage({ message }),
      }),
    Settings: ({ model }) =>
      h.submodel({
        slotId: 'settings',
        model,
        view: Settings.view,
        toParentMessage: (message) => Message.GotSettingsMessage({ message }),
      }),
    NotFound: ({ path }) => notFoundView(path, h),
  })

export const view = (model: Model, h: HtmlBuilder<Message>): Document => ({
  title: routeTitle(model.route),
  body: h.div([h.Class('ui-app')], [pageView(model.page, h)]),
})
