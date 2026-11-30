import { Data, Effect, Layer, Option, Schema } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { Http } from 'foldkit'

import {
  AccountResponse,
  AccountsResponse,
  ApiErrorBody,
  type ApiErrorCode,
  ApiPath,
  CreateAccountRequest,
  CreateTransactionRequest,
  DeletedResponse,
  ExportDocument,
  ImportResult,
  MeResponse,
  SummaryResponse,
  TransactionResponse,
  TransactionsResponse,
  UpdateAccountRequest,
} from '../shared/api'
import type { Account, Transaction } from '../shared/entities'

/**
 * Typed client for every endpoint in `src/shared/api.ts`.
 *
 * Every function returns an `Effect` that needs `HttpClient` and fails with
 * {@link ApiRequestError}. Use them inside a `Command.define` `execute`, then
 * `Effect.provide(Api.layer)` and catch into a `Failed*` Message:
 *
 * ```ts
 * const FetchAccount = Command.define('FetchAccount', {
 *   args: { accountId: Schema.String },
 *   messages: [Message.SucceededFetchAccount, Message.FailedFetchAccount],
 *   execute: ({ accountId }) =>
 *     Api.getAccount(accountId).pipe(
 *       Effect.map(account => Message.SucceededFetchAccount({ account })),
 *       Effect.catch(error => Effect.succeed(Message.FailedFetchAccount({ error: error.message }))),
 *       Effect.provide(Api.layer),
 *     ),
 * })
 * ```
 */

// ERRORS

/**
 * Any failed API call. `code` is the server's {@link ApiErrorCode}, or
 * `'NetworkError'` / `'DecodeError'` for client-side failures. `message` is
 * safe to show to the person. `maybeField` names the request field at fault.
 */
export class ApiRequestError extends Data.TaggedError('ApiRequestError')<{
  readonly code: ApiErrorCode | 'NetworkError' | 'DecodeError'
  readonly status: number
  readonly message: string
  readonly maybeField: Option.Option<string>
}> {}

// DEV USER
//
// In local dev the Worker identifies you by `?as=<email>` / `x-dev-user`. Open
// the app at `/?as=spouse@grow.local` once; the value is remembered for the
// tab (sessionStorage) and sent as `x-dev-user` on every API call, so client
// side navigation (which drops the query string) keeps the same identity.
// In production the Worker ignores the header entirely.

const DEV_USER_STORAGE_KEY = 'grow.devUser'

/** Reads (and remembers) the dev identity override, if any. */
export const readDevUser: Effect.Effect<Option.Option<string>> = Effect.sync(() => {
  try {
    const fromUrl = new URL(globalThis.location.href).searchParams.get('as')
    if (fromUrl !== null && fromUrl !== '') {
      globalThis.sessionStorage.setItem(DEV_USER_STORAGE_KEY, fromUrl)
      return Option.some(fromUrl)
    }
    return Option.fromNullishOr(globalThis.sessionStorage.getItem(DEV_USER_STORAGE_KEY))
  } catch {
    return Option.none()
  }
})

/** `HttpClient` for API calls: Foldkit's fetch layer + the dev identity header. */
export const layer = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    return HttpClient.mapRequestEffect(client, (request) =>
      readDevUser.pipe(
        Effect.map((maybeDevUser) =>
          Option.match(maybeDevUser, {
            onNone: () => request,
            onSome: (email) => HttpClientRequest.setHeader(request, 'x-dev-user', email),
          }),
        ),
      ),
    )
  }),
).pipe(Layer.provide(Http.layer))

// CORE

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE'

const decodeErrorBody = Schema.decodeUnknownOption(ApiErrorBody)

const request = <Response extends Schema.Codec<unknown, unknown, never, never>>(
  method: Method,
  path: string,
  responseSchema: Response,
  body: Option.Option<unknown> = Option.none(),
): Effect.Effect<Response['Type'], ApiRequestError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const base = HttpClientRequest.make(method)(path, {
      headers: { accept: 'application/json' },
    })
    const httpRequest = Option.match(body, {
      onNone: () => base,
      onSome: (json) => HttpClientRequest.bodyJsonUnsafe(base, json),
    })
    const response = yield* client.execute(httpRequest).pipe(
      Effect.mapError(
        () =>
          new ApiRequestError({
            code: 'NetworkError',
            status: 0,
            message: 'Could not reach the server',
            maybeField: Option.none(),
          }),
      ),
    )
    const json = yield* response.json.pipe(Effect.orElseSucceed((): unknown => null))

    if (response.status >= 400) {
      return yield* Option.match(decodeErrorBody(json), {
        onNone: () =>
          Effect.fail(
            new ApiRequestError({
              code: 'InternalError',
              status: response.status,
              message: `Request failed (${response.status})`,
              maybeField: Option.none(),
            }),
          ),
        onSome: ({ error }) =>
          Effect.fail(
            new ApiRequestError({
              code: error.code,
              status: response.status,
              message: error.message,
              maybeField: Option.fromNullishOr(error.field),
            }),
          ),
      })
    }

    return yield* Schema.decodeUnknownEffect(responseSchema)(json).pipe(
      Effect.mapError(
        (cause) =>
          new ApiRequestError({
            code: 'DecodeError',
            status: response.status,
            message: `Unexpected response from ${path}: ${String(cause)}`,
            maybeField: Option.none(),
          }),
      ),
    )
  })

const withBody = <S extends Schema.Codec<unknown, unknown, never, never>>(schema: S, value: S['Type']) =>
  Option.some(Schema.encodeSync(schema)(value))

// ENDPOINTS

/** GET /api/me */
export const getMe = request('GET', ApiPath.me, MeResponse)

/** GET /api/accounts — active accounts, newest first. */
export const listAccounts: Effect.Effect<ReadonlyArray<Account>, ApiRequestError, HttpClient.HttpClient> =
  request('GET', ApiPath.accounts, AccountsResponse).pipe(Effect.map(({ accounts }) => accounts))

/** GET /api/accounts/archived — most recently archived first. */
export const listArchivedAccounts: Effect.Effect<ReadonlyArray<Account>, ApiRequestError, HttpClient.HttpClient> =
  request('GET', ApiPath.archivedAccounts, AccountsResponse).pipe(Effect.map(({ accounts }) => accounts))

/** GET /api/accounts/:id */
export const getAccount = (id: string) =>
  request('GET', ApiPath.account(id), AccountResponse).pipe(Effect.map(({ account }) => account))

/** GET /api/summary */
export const getSummary = request('GET', ApiPath.summary, SummaryResponse)

/** POST /api/accounts */
export const createAccount = (input: CreateAccountRequest) =>
  request('POST', ApiPath.accounts, AccountResponse, withBody(CreateAccountRequest, input)).pipe(
    Effect.map(({ account }) => account),
  )

/** PATCH /api/accounts/:id */
export const updateAccount = (id: string, input: UpdateAccountRequest) =>
  request('PATCH', ApiPath.account(id), AccountResponse, withBody(UpdateAccountRequest, input)).pipe(
    Effect.map(({ account }) => account),
  )

/** POST /api/accounts/:id/archive */
export const archiveAccount = (id: string) =>
  request('POST', ApiPath.archiveAccount(id), AccountResponse).pipe(Effect.map(({ account }) => account))

/** POST /api/accounts/:id/unarchive */
export const unarchiveAccount = (id: string) =>
  request('POST', ApiPath.unarchiveAccount(id), AccountResponse).pipe(Effect.map(({ account }) => account))

/** DELETE /api/accounts/:id — also deletes its transactions. */
export const deleteAccount = (id: string) =>
  request('DELETE', ApiPath.account(id), DeletedResponse).pipe(Effect.map(({ id: deletedId }) => deletedId))

/** GET /api/accounts/:id/transactions — newest first, transfers in both directions. */
export const listTransactions = (accountId: string): Effect.Effect<ReadonlyArray<Transaction>, ApiRequestError, HttpClient.HttpClient> =>
  request('GET', ApiPath.accountTransactions(accountId), TransactionsResponse).pipe(
    Effect.map(({ transactions }) => transactions),
  )

/** POST /api/transactions — deposit, withdrawal, or transfer. */
export const createTransaction = (input: CreateTransactionRequest) =>
  request('POST', ApiPath.transactions, TransactionResponse, withBody(CreateTransactionRequest, input)).pipe(
    Effect.map(({ transaction }) => transaction),
  )

/** DELETE /api/transactions/:id */
export const deleteTransaction = (id: string) =>
  request('DELETE', ApiPath.transaction(id), DeletedResponse).pipe(Effect.map(({ id: deletedId }) => deletedId))

/** GET /api/export */
export const exportData = request('GET', ApiPath.export, ExportDocument)

/** POST /api/import */
export const importData = (document: ExportDocument) =>
  request('POST', ApiPath.import, ImportResult, withBody(ExportDocument, document))
