import { Schema } from 'effect'

import { Account, Cents, Millis, Transaction, TransactionType } from './entities'

/**
 * THE API CONTRACT. Shared by `worker/` (encodes responses, decodes requests)
 * and `src/client/api.ts` (encodes requests, decodes responses).
 *
 * Conventions:
 * - All bodies are JSON. All money is integer cents (`*Cents`).
 * - Every success response is a JSON object (never a bare array).
 * - Every error response is {@link ApiErrorBody} with the matching HTTP status.
 * - Times are epoch milliseconds.
 */

// PATHS

/** URL builders for every endpoint. Use these instead of string literals. */
export const ApiPath = {
  me: '/api/me',
  accounts: '/api/accounts',
  archivedAccounts: '/api/accounts/archived',
  account: (id: string) => `/api/accounts/${encodeURIComponent(id)}`,
  archiveAccount: (id: string) => `/api/accounts/${encodeURIComponent(id)}/archive`,
  unarchiveAccount: (id: string) => `/api/accounts/${encodeURIComponent(id)}/unarchive`,
  accountTransactions: (id: string) => `/api/accounts/${encodeURIComponent(id)}/transactions`,
  summary: '/api/summary',
  transactions: '/api/transactions',
  transaction: (id: string) => `/api/transactions/${encodeURIComponent(id)}`,
  import: '/api/import',
  export: '/api/export',
  live: '/api/live',
} as const

// ERRORS

export const ApiErrorCode = Schema.Literals([
  'BadRequest',
  'ValidationError',
  'Unauthorized',
  'NotFound',
  'Conflict',
  'NotImplemented',
  'InternalError',
])
export type ApiErrorCode = typeof ApiErrorCode.Type

/** HTTP status for each error code. */
export const apiErrorStatus: Record<ApiErrorCode, number> = {
  BadRequest: 400,
  ValidationError: 422,
  Unauthorized: 401,
  NotFound: 404,
  Conflict: 409,
  NotImplemented: 501,
  InternalError: 500,
}

/**
 * Error body for every non-2xx response. `message` is user-presentable
 * (matches the RN app's validation copy, e.g. "Insufficient funds").
 * `field` names the request field at fault when there is one.
 */
export const ApiErrorBody = Schema.Struct({
  error: Schema.Struct({
    code: ApiErrorCode,
    message: Schema.String,
    field: Schema.optionalKey(Schema.String),
  }),
})
export type ApiErrorBody = typeof ApiErrorBody.Type

/** User-facing validation messages. Clients may show these verbatim. */
export const ValidationMessage = {
  nameRequired: 'Please enter a name',
  targetRequired: 'Please enter a goal amount',
  amountRequired: 'Amount must be greater than 0',
  insufficientFunds: 'Insufficient funds',
  sameAccount: 'From and To accounts must be different',
  selectAccount: 'Please select an account',
  accountArchived: 'This account is archived',
} as const

// ME

/** GET /api/me — who the Worker thinks you are. */
export const MeResponse = Schema.Struct({ email: Schema.String })
export type MeResponse = typeof MeResponse.Type

// ACCOUNTS

/** GET /api/accounts (active, newest first) and GET /api/accounts/archived (most recently archived first). */
export const AccountsResponse = Schema.Struct({ accounts: Schema.Array(Account) })
export type AccountsResponse = typeof AccountsResponse.Type

/** GET/PATCH /api/accounts/:id, POST /api/accounts, POST .../archive, POST .../unarchive. */
export const AccountResponse = Schema.Struct({ account: Account })
export type AccountResponse = typeof AccountResponse.Type

/**
 * POST /api/accounts. `name` is trimmed and must be non-empty. When
 * `goalEnabled` is true `targetCents` must be > 0; when false it may be 0.
 * `initialBalanceCents` > 0 creates a deposit dated at creation time.
 * Responds 201 with {@link AccountResponse}.
 */
export const CreateAccountRequest = Schema.Struct({
  name: Schema.String,
  targetCents: Cents,
  goalEnabled: Schema.Boolean,
  initialBalanceCents: Schema.optionalKey(Cents),
})
export type CreateAccountRequest = typeof CreateAccountRequest.Type

/** PATCH /api/accounts/:id. Omitted keys are unchanged. Same rules as create. */
export const UpdateAccountRequest = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  targetCents: Schema.optionalKey(Cents),
  goalEnabled: Schema.optionalKey(Schema.Boolean),
})
export type UpdateAccountRequest = typeof UpdateAccountRequest.Type

/** DELETE /api/accounts/:id and DELETE /api/transactions/:id. */
export const DeletedResponse = Schema.Struct({ id: Schema.String })
export type DeletedResponse = typeof DeletedResponse.Type

/**
 * GET /api/summary. `totalBalanceCents` is the sum of the balances of active
 * (non-archived) accounts, transfers included.
 */
export const SummaryResponse = Schema.Struct({
  totalBalanceCents: Cents,
  activeAccountCount: Schema.Int,
  archivedAccountCount: Schema.Int,
})
export type SummaryResponse = typeof SummaryResponse.Type

// TRANSACTIONS

/** GET /api/accounts/:id/transactions — newest first, transfers in both directions. */
export const TransactionsResponse = Schema.Struct({ transactions: Schema.Array(Transaction) })
export type TransactionsResponse = typeof TransactionsResponse.Type

/** POST /api/transactions → 201. */
export const TransactionResponse = Schema.Struct({ transaction: Transaction })
export type TransactionResponse = typeof TransactionResponse.Type

/**
 * POST /api/transactions. Server-side validation (all 422 ValidationError
 * unless noted):
 * - `amountCents` > 0
 * - account (and destination) must exist (404) and be active
 * - withdrawal / transfer: `amountCents` <= source balance ("Insufficient funds")
 * - transfer: `relatedAccountId` (destination) != `accountId` (source)
 */
export const CreateTransactionRequest = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('deposit'),
    accountId: Schema.String,
    amountCents: Cents,
  }),
  Schema.Struct({
    type: Schema.Literal('withdrawal'),
    accountId: Schema.String,
    amountCents: Cents,
  }),
  Schema.Struct({
    type: Schema.Literal('transfer'),
    accountId: Schema.String,
    relatedAccountId: Schema.String,
    amountCents: Cents,
  }),
])
export type CreateTransactionRequest = typeof CreateTransactionRequest.Type

// IMPORT / EXPORT

/** One `accounts` table row, exactly as stored (snake_case, cents, 0/1). */
export const AccountRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  target_amount: Cents,
  goal_enabled: Schema.Literals([0, 1]),
  archived_at: Schema.NullOr(Millis),
  created_at: Millis,
  updated_at: Millis,
})
export type AccountRow = typeof AccountRow.Type

/** One `transactions` table row, exactly as stored. `amount` is positive cents. */
export const TransactionRow = Schema.Struct({
  id: Schema.String,
  account_id: Schema.String,
  amount: Cents,
  type: TransactionType,
  related_account_id: Schema.NullOr(Schema.String),
  created_at: Millis,
  updated_at: Millis,
})
export type TransactionRow = typeof TransactionRow.Type

export const EXPORT_FORMAT = 'grow-export'
export const EXPORT_VERSION = 1

/**
 * GET /api/export returns this; POST /api/import accepts it.
 *
 * Import is atomic (all rows or none) and idempotent by `id`: a row whose id
 * is new is inserted; an existing row is overwritten only when the incoming
 * `updated_at` is newer (last-write-wins), otherwise left unchanged.
 * Re-importing the same document is a no-op. Every transaction must reference
 * an account present in the document or already stored, otherwise the whole
 * import is rejected (422). Balances are not checked on import.
 *
 * To import a legacy (pre-SQLite) Grow backup, convert it to this document on
 * the client first (port `db/import-parser.ts` from the RN app).
 */
export const ExportDocument = Schema.Struct({
  format: Schema.Literal(EXPORT_FORMAT),
  version: Schema.Literal(EXPORT_VERSION),
  exportedAt: Millis,
  accounts: Schema.Array(AccountRow),
  transactions: Schema.Array(TransactionRow),
})
export type ExportDocument = typeof ExportDocument.Type

const ImportCounts = Schema.Struct({
  inserted: Schema.Int,
  updated: Schema.Int,
  unchanged: Schema.Int,
})

/** POST /api/import → 200. */
export const ImportResult = Schema.Struct({
  accounts: ImportCounts,
  transactions: ImportCounts,
})
export type ImportResult = typeof ImportResult.Type

// LIVE

/*
 * GET /api/live — WebSocket upgrade; the server sends
 * `{ "type": "changed", "at": <epoch ms> }` after every successful write; the
 * client may send "ping" (answered "pong"). See worker/live.ts and
 * src/client/live.ts.
 */
