import { DurableObject } from 'cloudflare:workers'
import { Option } from 'effect'

import {
  AccountResponse,
  AccountsResponse,
  type AccountRow,
  ApiPath,
  CreateAccountRequest,
  CreateTransactionRequest,
  DeletedResponse,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  ExportDocument,
  ImportResult,
  SummaryResponse,
  TransactionResponse,
  type TransactionRow,
  TransactionsResponse,
  UpdateAccountRequest,
  ValidationMessage,
} from '../src/shared/api'
import type { Account, Transaction } from '../src/shared/entities'
import { MAX_INPUT_CENTS } from '../src/shared/money'
import { ApiError, apiErrorToResponse, decodeJsonBody, errorResponse, jsonResponse } from './http'
import { acceptLiveSocket, broadcastChanged, closeLiveSocket, onLiveMessage } from './live'

// SCHEMA
//
// Ported from grow-sqlite db/migrations/20260101120000_initial_schema.sql.
// Money columns are integer cents. Timestamps are epoch ms set by this code
// (the RN CURRENT_TIMESTAMP trigger is intentionally dropped).

const SCHEMA_VERSION = 1

const MIGRATIONS: ReadonlyArray<string> = [
  `CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    target_amount INTEGER NOT NULL,
    goal_enabled INTEGER NOT NULL DEFAULT 1,
    archived_at INTEGER DEFAULT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_accounts_created ON accounts(created_at);
  CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL,
    amount INTEGER NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('deposit', 'withdrawal', 'transfer')),
    related_account_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    FOREIGN KEY (related_account_id) REFERENCES accounts(id) ON DELETE SET NULL
  );
  CREATE INDEX IF NOT EXISTS idx_transactions_account ON transactions(account_id);
  CREATE INDEX IF NOT EXISTS idx_transactions_related ON transactions(related_account_id);
  CREATE INDEX IF NOT EXISTS idx_transactions_created ON transactions(created_at);`,
]

const BALANCE_SQL = `COALESCE(
  (SELECT SUM(
    CASE
      WHEN t.type = 'deposit' AND t.account_id = a.id THEN t.amount
      WHEN t.type = 'withdrawal' AND t.account_id = a.id THEN -t.amount
      WHEN t.type = 'transfer' AND t.account_id = a.id THEN -t.amount
      WHEN t.type = 'transfer' AND t.related_account_id = a.id THEN t.amount
      ELSE 0
    END
  ) FROM transactions t
  WHERE t.account_id = a.id OR t.related_account_id = a.id),
  0
)`

/** Error messages for rules that only the server enforces. */
const ServerMessage = {
  negativeBalance: 'This would make the balance negative',
  amountTooLarge: 'Amount is too large',
  balanceTooLarge: 'This would make the balance too large',
  importTooLarge: 'Import file is too large (5 MB max)',
} as const

/** Largest import body accepted, in bytes. */
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024

/** Balances must stay exactly representable as JS numbers. */
const MAX_BALANCE_CENTS = Number.MAX_SAFE_INTEGER

type AccountWithBalanceRow = AccountRow & { balance: number }

const rowToAccount = (row: AccountWithBalanceRow): Account => ({
  id: row.id,
  name: row.name,
  targetCents: row.target_amount,
  goalEnabled: row.goal_enabled === 1,
  archivedAt: Option.fromNullishOr(row.archived_at),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  balanceCents: row.balance,
})

const rowToTransaction = (row: TransactionRow): Transaction => ({
  id: row.id,
  accountId: row.account_id,
  amountCents: row.amount,
  type: row.type,
  relatedAccountId: Option.fromNullishOr(row.related_account_id),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

type SqlValue = string | number | null

/**
 * One SQLite-backed Durable Object per person (`idFromName(email)`). Owns the
 * whole `/api/*` surface except `/api/me`. All handlers are synchronous SQL;
 * multi-row writes run inside `ctx.storage.transactionSync`.
 */
export class UserDO extends DurableObject<Env> {
  private readonly sql: SqlStorage

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    ctx.blockConcurrencyWhile(async () => {
      this.migrate()
    })
  }

  private migrate(): void {
    this.sql.exec('CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)')
    const current =
      this.sql
        .exec<{ value: number }>("SELECT value FROM _meta WHERE key = 'schema_version'")
        .toArray()[0]?.value ?? 0
    MIGRATIONS.slice(current).forEach((migration) => {
      this.sql.exec(migration)
    })
    this.sql.exec(
      "INSERT INTO _meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      SCHEMA_VERSION,
    )
  }

  private all<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: Array<SqlValue>): Array<T> {
    return this.sql.exec<T>(query, ...bindings).toArray()
  }

  private first<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: Array<SqlValue>): T | undefined {
    return this.all<T>(query, ...bindings)[0]
  }

  // ROUTER

  override async fetch(request: Request): Promise<Response> {
    try {
      const response = await this.route(request)
      if (request.method !== 'GET' && response.ok) {
        broadcastChanged(this.ctx)
      }
      return response
    } catch (error) {
      return apiErrorToResponse(error)
    }
  }

  private async route(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const segments = decodeSegments(url.pathname)
    if (segments === null) {
      return errorResponse('NotFound', 'Not found')
    }
    const method = request.method.toUpperCase()
    const [api, resource, id, action] = segments

    if (api !== 'api') {
      return errorResponse('NotFound', 'Not found')
    }

    if (resource === 'live' && segments.length === 2) {
      return this.handleLive(request)
    }

    if (resource === 'summary' && segments.length === 2 && method === 'GET') {
      return jsonResponse(SummaryResponse, this.getSummary())
    }

    if (resource === 'export' && segments.length === 2 && method === 'GET') {
      return jsonResponse(ExportDocument, this.exportAll())
    }

    if (resource === 'import' && segments.length === 2 && method === 'POST') {
      const document = await decodeJsonBody(await limitBody(request, MAX_IMPORT_BYTES), ExportDocument)
      return jsonResponse(ImportResult, this.importAll(document))
    }

    if (resource === 'accounts') {
      if (id === undefined) {
        if (method === 'GET') {
          return jsonResponse(AccountsResponse, { accounts: this.listAccounts(false) })
        }
        if (method === 'POST') {
          const input = await decodeJsonBody(request, CreateAccountRequest)
          return jsonResponse(AccountResponse, { account: this.createAccount(input) }, 201)
        }
      } else if (id === 'archived' && action === undefined && method === 'GET') {
        return jsonResponse(AccountsResponse, { accounts: this.listAccounts(true) })
      } else if (action === undefined && segments.length === 3) {
        if (method === 'GET') {
          return jsonResponse(AccountResponse, { account: this.requireAccount(id) })
        }
        if (method === 'PATCH') {
          const input = await decodeJsonBody(request, UpdateAccountRequest)
          return jsonResponse(AccountResponse, { account: this.updateAccount(id, input) })
        }
        if (method === 'DELETE') {
          this.deleteAccount(id)
          return jsonResponse(DeletedResponse, { id })
        }
      } else if (segments.length === 4) {
        if (action === 'archive' && method === 'POST') {
          return jsonResponse(AccountResponse, { account: this.setArchived(id, true) })
        }
        if (action === 'unarchive' && method === 'POST') {
          return jsonResponse(AccountResponse, { account: this.setArchived(id, false) })
        }
        if (action === 'transactions' && method === 'GET') {
          return jsonResponse(TransactionsResponse, { transactions: this.listTransactions(id) })
        }
      }
    }

    if (resource === 'transactions') {
      if (id === undefined && method === 'POST') {
        const input = await decodeJsonBody(request, CreateTransactionRequest)
        return jsonResponse(TransactionResponse, { transaction: this.createTransaction(input) }, 201)
      }
      if (id !== undefined && segments.length === 3 && method === 'DELETE') {
        this.deleteTransaction(id)
        return jsonResponse(DeletedResponse, { id })
      }
    }

    return errorResponse('NotFound', `No route for ${method} ${url.pathname}`)
  }

  /** `GET /api/live`: WebSocket for live updates (see worker/live.ts). */
  private handleLive(request: Request): Response {
    return acceptLiveSocket(this.ctx, request)
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    onLiveMessage(ws, message)
  }

  override webSocketClose(ws: WebSocket, code: number, reason: string): void {
    closeLiveSocket(ws, code, reason)
  }

  // ACCOUNTS

  private findAccount(id: string): Account | undefined {
    const row = this.first<AccountWithBalanceRow>(
      `SELECT a.*, ${BALANCE_SQL} AS balance FROM accounts a WHERE a.id = ?`,
      id,
    )
    return row === undefined ? undefined : rowToAccount(row)
  }

  private requireAccount(id: string, field?: string): Account {
    const account = this.findAccount(id)
    if (account === undefined) {
      throw new ApiError('NotFound', 'Account not found', field)
    }
    return account
  }

  private listAccounts(archived: boolean): Array<Account> {
    const query = archived
      ? `SELECT a.*, ${BALANCE_SQL} AS balance FROM accounts a WHERE a.archived_at IS NOT NULL ORDER BY a.archived_at DESC`
      : `SELECT a.*, ${BALANCE_SQL} AS balance FROM accounts a WHERE a.archived_at IS NULL ORDER BY a.created_at DESC`
    return this.all<AccountWithBalanceRow>(query).map(rowToAccount)
  }

  private getSummary(): SummaryResponse {
    const row = this.first<{ total: number; active: number; archived: number }>(
      `SELECT
        COALESCE(SUM(CASE WHEN a.archived_at IS NULL THEN ${BALANCE_SQL} ELSE 0 END), 0) AS total,
        COALESCE(SUM(CASE WHEN a.archived_at IS NULL THEN 1 ELSE 0 END), 0) AS active,
        COALESCE(SUM(CASE WHEN a.archived_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS archived
      FROM accounts a`,
    )
    return {
      totalBalanceCents: row?.total ?? 0,
      activeAccountCount: row?.active ?? 0,
      archivedAccountCount: row?.archived ?? 0,
    }
  }

  private validateAccountFields(name: string, goalEnabled: boolean, targetCents: number): void {
    if (name.trim() === '') {
      throw new ApiError('ValidationError', ValidationMessage.nameRequired, 'name')
    }
    if (targetCents < 0 || (goalEnabled && targetCents <= 0)) {
      throw new ApiError('ValidationError', ValidationMessage.targetRequired, 'targetCents')
    }
    if (targetCents > MAX_INPUT_CENTS) {
      throw new ApiError('ValidationError', ServerMessage.amountTooLarge, 'targetCents')
    }
  }

  private createAccount(input: CreateAccountRequest): Account {
    this.validateAccountFields(input.name, input.goalEnabled, input.targetCents)
    const initialBalance = input.initialBalanceCents ?? 0
    if (initialBalance < 0) {
      throw new ApiError('ValidationError', ValidationMessage.amountRequired, 'initialBalanceCents')
    }
    if (initialBalance > MAX_INPUT_CENTS) {
      throw new ApiError('ValidationError', ServerMessage.amountTooLarge, 'initialBalanceCents')
    }
    const id = crypto.randomUUID()
    const now = Date.now()
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        `INSERT INTO accounts (id, name, target_amount, goal_enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        id,
        input.name.trim(),
        input.targetCents,
        input.goalEnabled ? 1 : 0,
        now,
        now,
      )
      if (initialBalance > 0) {
        this.sql.exec(
          `INSERT INTO transactions (id, account_id, amount, type, related_account_id, created_at, updated_at)
           VALUES (?, ?, ?, 'deposit', NULL, ?, ?)`,
          crypto.randomUUID(),
          id,
          initialBalance,
          now,
          now,
        )
      }
    })
    return this.requireAccount(id)
  }

  private updateAccount(id: string, input: UpdateAccountRequest): Account {
    const existing = this.requireAccount(id)
    const name = input.name ?? existing.name
    const goalEnabled = input.goalEnabled ?? existing.goalEnabled
    const targetCents = input.targetCents ?? existing.targetCents
    this.validateAccountFields(name, goalEnabled, targetCents)
    this.sql.exec(
      'UPDATE accounts SET name = ?, goal_enabled = ?, target_amount = ?, updated_at = ? WHERE id = ?',
      name.trim(),
      goalEnabled ? 1 : 0,
      targetCents,
      Date.now(),
      id,
    )
    return this.requireAccount(id)
  }

  /** Archive / unarchive. A no-op (archive time unchanged) when already in that state. */
  private setArchived(id: string, archived: boolean): Account {
    const existing = this.requireAccount(id)
    if (Option.isSome(existing.archivedAt) === archived) {
      return existing
    }
    const now = Date.now()
    this.sql.exec(
      'UPDATE accounts SET archived_at = ?, updated_at = ? WHERE id = ?',
      archived ? now : null,
      now,
      id,
    )
    return this.requireAccount(id)
  }

  /**
   * Deletes an account and its own deposits and withdrawals. Transfers that
   * touch it are rewritten so every remaining account keeps its balance and
   * its history stays explained:
   * - transfer out of it → a deposit on the destination;
   * - transfer into it → a withdrawal from the source.
   */
  private deleteAccount(id: string): void {
    this.requireAccount(id)
    const now = Date.now()
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        `UPDATE transactions SET type = 'deposit', account_id = related_account_id, related_account_id = NULL, updated_at = ?
         WHERE type = 'transfer' AND account_id = ? AND related_account_id IS NOT NULL AND related_account_id != ?`,
        now,
        id,
        id,
      )
      this.sql.exec(
        `UPDATE transactions SET type = 'withdrawal', related_account_id = NULL, updated_at = ?
         WHERE type = 'transfer' AND related_account_id = ? AND account_id != ?`,
        now,
        id,
        id,
      )
      this.sql.exec('DELETE FROM transactions WHERE account_id = ?', id)
      // Defensive: no other row should still point here, but never leave a dangling reference.
      this.sql.exec('UPDATE transactions SET related_account_id = NULL, updated_at = ? WHERE related_account_id = ?', now, id)
      this.sql.exec('DELETE FROM accounts WHERE id = ?', id)
    })
  }

  // TRANSACTIONS

  private listTransactions(accountId: string): Array<Transaction> {
    this.requireAccount(accountId)
    return this.all<TransactionRow>(
      `SELECT * FROM transactions
       WHERE account_id = ? OR related_account_id = ?
       ORDER BY created_at DESC, rowid DESC`,
      accountId,
      accountId,
    ).map(rowToTransaction)
  }

  private requireActiveAccount(id: string, field: string): Account {
    const account = this.requireAccount(id, field)
    if (Option.isSome(account.archivedAt)) {
      throw new ApiError('ValidationError', ValidationMessage.accountArchived, field)
    }
    return account
  }

  private createTransaction(input: CreateTransactionRequest): Transaction {
    if (input.amountCents <= 0) {
      throw new ApiError('ValidationError', ValidationMessage.amountRequired, 'amountCents')
    }
    if (input.amountCents > MAX_INPUT_CENTS) {
      throw new ApiError('ValidationError', ServerMessage.amountTooLarge, 'amountCents')
    }
    const id = crypto.randomUUID()
    const now = Date.now()
    this.ctx.storage.transactionSync(() => {
      const source = this.requireActiveAccount(input.accountId, 'accountId')
      const relatedAccountId = input.type === 'transfer' ? input.relatedAccountId : null
      if (input.type === 'transfer') {
        if (input.relatedAccountId === input.accountId) {
          throw new ApiError('ValidationError', ValidationMessage.sameAccount, 'relatedAccountId')
        }
      }
      const destination =
        input.type === 'transfer'
          ? this.requireActiveAccount(input.relatedAccountId, 'relatedAccountId')
          : input.type === 'deposit'
            ? source
            : undefined
      if (input.type !== 'deposit' && input.amountCents > source.balanceCents) {
        throw new ApiError('ValidationError', ValidationMessage.insufficientFunds, 'amountCents')
      }
      if (destination !== undefined && destination.balanceCents + input.amountCents > MAX_BALANCE_CENTS) {
        throw new ApiError('ValidationError', ServerMessage.balanceTooLarge, 'amountCents')
      }
      this.sql.exec(
        `INSERT INTO transactions (id, account_id, amount, type, related_account_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.accountId,
        input.amountCents,
        input.type,
        relatedAccountId,
        now,
        now,
      )
    })
    const row = this.first<TransactionRow>('SELECT * FROM transactions WHERE id = ?', id)
    if (row === undefined) {
      throw new ApiError('InternalError', 'Failed to create transaction')
    }
    return rowToTransaction(row)
  }

  /**
   * Deletes one transaction, refusing (422) when an account it touches is
   * archived or would end up with a negative balance.
   */
  private deleteTransaction(id: string): void {
    this.ctx.storage.transactionSync(() => {
      const existing = this.first<TransactionRow>('SELECT * FROM transactions WHERE id = ?', id)
      if (existing === undefined) {
        throw new ApiError('NotFound', 'Transaction not found')
      }
      const affected = [existing.account_id, existing.related_account_id].flatMap((accountId) =>
        accountId === null ? [] : [accountId],
      )
      const accounts = affected.flatMap((accountId) => {
        const account = this.findAccount(accountId)
        return account === undefined ? [] : [account]
      })
      if (accounts.some((account) => Option.isSome(account.archivedAt))) {
        throw new ApiError('ValidationError', ValidationMessage.accountArchived)
      }
      this.sql.exec('DELETE FROM transactions WHERE id = ?', id)
      // Throwing inside transactionSync rolls the delete back.
      this.assertBalancesNonNegative(affected)
    })
  }

  /** Throws a 422 if any of `accountIds` (or, with none given, any account) has a negative or unsafe balance. */
  private assertBalancesNonNegative(accountIds?: ReadonlyArray<string>, field?: string): void {
    const rows =
      accountIds === undefined
        ? this.all<{ balance: number }>(`SELECT ${BALANCE_SQL} AS balance FROM accounts a`)
        : accountIds.flatMap((accountId) =>
            this.all<{ balance: number }>(`SELECT ${BALANCE_SQL} AS balance FROM accounts a WHERE a.id = ?`, accountId),
          )
    if (rows.some((row) => row.balance < 0)) {
      throw new ApiError('ValidationError', ServerMessage.negativeBalance, field)
    }
    if (rows.some((row) => row.balance > MAX_BALANCE_CENTS)) {
      throw new ApiError('ValidationError', ServerMessage.balanceTooLarge, field)
    }
  }

  // IMPORT / EXPORT

  private exportAll(): ExportDocument {
    return {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exportedAt: Date.now(),
      accounts: this.all<AccountRow>('SELECT * FROM accounts ORDER BY created_at, id'),
      transactions: this.all<TransactionRow>('SELECT * FROM transactions ORDER BY created_at, id'),
    }
  }

  private importAll(document: ExportDocument): ImportResult {
    const result = {
      accounts: { inserted: 0, updated: 0, unchanged: 0 },
      transactions: { inserted: 0, updated: 0, unchanged: 0 },
    }
    const reject = (message: string, field: 'accounts' | 'transactions'): never => {
      throw new ApiError('ValidationError', message, field)
    }
    const documentAccountIds = new Set<string>()
    document.accounts.forEach((account) => {
      if (documentAccountIds.has(account.id)) {
        reject(`Account ${account.id} appears more than once`, 'accounts')
      }
      documentAccountIds.add(account.id)
      if (account.name.trim() === '') {
        reject(`Account ${account.id} has no name`, 'accounts')
      }
      if (account.target_amount < 0 || account.target_amount > MAX_INPUT_CENTS) {
        reject(`Account ${account.id} has an invalid goal amount`, 'accounts')
      }
      if (account.goal_enabled === 1 && account.target_amount <= 0) {
        reject(`Account ${account.id} has a goal but no goal amount`, 'accounts')
      }
    })
    const accountExists = (id: string): boolean =>
      documentAccountIds.has(id) || this.first('SELECT id FROM accounts WHERE id = ?', id) !== undefined

    const documentTransactionIds = new Set<string>()
    document.transactions.forEach((transaction) => {
      if (documentTransactionIds.has(transaction.id)) {
        reject(`Transaction ${transaction.id} appears more than once`, 'transactions')
      }
      documentTransactionIds.add(transaction.id)
      if (transaction.amount <= 0) {
        throw new ApiError('ValidationError', `Transaction ${transaction.id} has a non-positive amount`, 'transactions')
      }
      if (transaction.amount > MAX_INPUT_CENTS) {
        reject(`Transaction ${transaction.id} has an amount that is too large`, 'transactions')
      }
      if (transaction.type !== 'transfer' && transaction.related_account_id !== null) {
        reject(`Transaction ${transaction.id} is a ${transaction.type} but names a second account`, 'transactions')
      }
      if (transaction.type === 'transfer' && transaction.related_account_id === transaction.account_id) {
        reject(`Transaction ${transaction.id} transfers an account to itself`, 'transactions')
      }
      if (!accountExists(transaction.account_id)) {
        throw new ApiError('ValidationError', `Transaction ${transaction.id} references unknown account ${transaction.account_id}`, 'transactions')
      }
      if (transaction.type === 'transfer' && transaction.related_account_id === null) {
        return
      }
      if (transaction.related_account_id !== null && !accountExists(transaction.related_account_id)) {
        throw new ApiError('ValidationError', `Transaction ${transaction.id} references unknown account ${transaction.related_account_id}`, 'transactions')
      }
    })

    this.ctx.storage.transactionSync(() => {
      document.accounts.forEach((account) => {
        const existing = this.first<{ updated_at: number }>('SELECT updated_at FROM accounts WHERE id = ?', account.id)
        if (existing === undefined) {
          this.sql.exec(
            `INSERT INTO accounts (id, name, target_amount, goal_enabled, archived_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            account.id,
            account.name,
            account.target_amount,
            account.goal_enabled,
            account.archived_at,
            account.created_at,
            account.updated_at,
          )
          result.accounts.inserted += 1
        } else if (account.updated_at > existing.updated_at) {
          this.sql.exec(
            `UPDATE accounts SET name = ?, target_amount = ?, goal_enabled = ?, archived_at = ?, created_at = ?, updated_at = ?
             WHERE id = ?`,
            account.name,
            account.target_amount,
            account.goal_enabled,
            account.archived_at,
            account.created_at,
            account.updated_at,
            account.id,
          )
          result.accounts.updated += 1
        } else {
          result.accounts.unchanged += 1
        }
      })

      document.transactions.forEach((transaction) => {
        const existing = this.first<{ updated_at: number }>('SELECT updated_at FROM transactions WHERE id = ?', transaction.id)
        if (existing === undefined) {
          this.sql.exec(
            `INSERT INTO transactions (id, account_id, amount, type, related_account_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            transaction.id,
            transaction.account_id,
            transaction.amount,
            transaction.type,
            transaction.related_account_id,
            transaction.created_at,
            transaction.updated_at,
          )
          result.transactions.inserted += 1
        } else if (transaction.updated_at > existing.updated_at) {
          this.sql.exec(
            `UPDATE transactions SET account_id = ?, amount = ?, type = ?, related_account_id = ?, created_at = ?, updated_at = ?
             WHERE id = ?`,
            transaction.account_id,
            transaction.amount,
            transaction.type,
            transaction.related_account_id,
            transaction.created_at,
            transaction.updated_at,
            transaction.id,
          )
          result.transactions.updated += 1
        } else {
          result.transactions.unchanged += 1
        }
      })

      // Throwing here rolls the whole import back.
      this.assertBalancesNonNegative(undefined, 'transactions')
    })

    return result
  }
}

/** Path segments, percent-decoded; `null` when the encoding is malformed. */
const decodeSegments = (pathname: string): Array<string> | null => {
  try {
    return pathname
      .split('/')
      .filter((segment) => segment !== '')
      .map(decodeURIComponent)
  } catch {
    return null
  }
}

/**
 * Reads the body up front, refusing (413) anything over `maxBytes`, whether
 * declared by Content-Length or discovered while reading. Returns a fresh
 * Request with the same body for {@link decodeJsonBody}.
 */
const limitBody = async (request: Request, maxBytes: number): Promise<Request> => {
  const tooLarge = (): ApiError => new ApiError('BadRequest', ServerMessage.importTooLarge, undefined, 413)
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw tooLarge()
  }
  const reader = request.body?.getReader()
  const chunks: Array<Uint8Array> = []
  let total = 0
  while (reader !== undefined) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw tooLarge()
    }
    chunks.push(value)
  }
  const body = new Uint8Array(total)
  chunks.reduce((offset, chunk) => {
    body.set(chunk, offset)
    return offset + chunk.byteLength
  }, 0)
  return new Request(request.url, { method: request.method, headers: request.headers, body })
}
