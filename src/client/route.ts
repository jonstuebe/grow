import { Schema, pipe } from 'effect'
import { Route } from 'foldkit'
import { defineRouteUnion, literal, slash, string } from 'foldkit/route'

/**
 * Every URL the client understands. Each route maps 1:1 to a page module in
 * `src/client/pages/<folder>/`. Build hrefs with the `*Router` functions
 * (e.g. `depositRouter({ accountId })`), never by hand.
 */
export const AppRoute = defineRouteUnion({
  Home: {},
  NewAccount: {},
  Archived: {},
  Transfer: {},
  Import: {},
  Settings: {},
  AccountDetail: { accountId: Schema.String },
  Deposit: { accountId: Schema.String },
  Withdraw: { accountId: Schema.String },
  Transactions: { accountId: Schema.String },
  NotFound: { path: Schema.String },
})
export type AppRoute = typeof AppRoute.Type

/** `/` */
export const homeRouter = pipe(Route.root, Route.mapTo(AppRoute.Home))
/** `/new` */
export const newAccountRouter = pipe(literal('new'), Route.mapTo(AppRoute.NewAccount))
/** `/archived` */
export const archivedRouter = pipe(literal('archived'), Route.mapTo(AppRoute.Archived))
/** `/transfer` */
export const transferRouter = pipe(literal('transfer'), Route.mapTo(AppRoute.Transfer))
/** `/import` */
export const importRouter = pipe(literal('import'), Route.mapTo(AppRoute.Import))
/** `/settings` */
export const settingsRouter = pipe(literal('settings'), Route.mapTo(AppRoute.Settings))
/** `/accounts/:accountId` */
export const accountDetailRouter = pipe(
  literal('accounts'),
  slash(string('accountId')),
  Route.mapTo(AppRoute.AccountDetail),
)
/** `/accounts/:accountId/deposit` */
export const depositRouter = pipe(
  literal('accounts'),
  slash(string('accountId')),
  slash(literal('deposit')),
  Route.mapTo(AppRoute.Deposit),
)
/** `/accounts/:accountId/withdraw` */
export const withdrawRouter = pipe(
  literal('accounts'),
  slash(string('accountId')),
  slash(literal('withdraw')),
  Route.mapTo(AppRoute.Withdraw),
)
/** `/accounts/:accountId/transactions` */
export const transactionsRouter = pipe(
  literal('accounts'),
  slash(string('accountId')),
  slash(literal('transactions')),
  Route.mapTo(AppRoute.Transactions),
)

const routeParser = Route.oneOf(
  depositRouter,
  withdrawRouter,
  transactionsRouter,
  accountDetailRouter,
  newAccountRouter,
  archivedRouter,
  transferRouter,
  importRouter,
  settingsRouter,
  homeRouter,
)

export const urlToAppRoute = Route.parseUrlWithFallback(routeParser, AppRoute.NotFound)
