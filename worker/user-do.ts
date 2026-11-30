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
      WHEN t.type = 'deposit' THEN t.amount
      WHEN t.type = 'withdrawal' THEN -t.amount
      WHEN t.type = 'transfer' AND t.account_id = a.id THEN -t.amount
      WHEN t.type = 'transfer' AND t.related_account_id = a.id THEN t.amount
      ELSE 0
    END
  ) FROM transactions t
  WHERE t.account_id = a.id OR t.related_account_id = a.id),
  0
)`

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
    const segments = url.pathname.split('/').filter((segment) => segment !== '').map(decodeURIComponent)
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
      const document = await decodeJsonBody(request, ExportDocument)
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
  }

  private createAccount(input: CreateAccountRequest): Account {
    this.validateAccountFields(input.name, input.goalEnabled, input.targetCents)
    const initialBalance = input.initialBalanceCents ?? 0
    if (initialBalance < 0) {
      throw new ApiError('ValidationError', ValidationMessage.amountRequired, 'initialBalanceCents')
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

  private setArchived(id: string, archived: boolean): Account {
    this.requireAccount(id)
    const now = Date.now()
    this.sql.exec(
      'UPDATE accounts SET archived_at = ?, updated_at = ? WHERE id = ?',
      archived ? now : null,
      now,
      id,
    )
    return this.requireAccount(id)
  }

  private deleteAccount(id: string): void {
    this.requireAccount(id)
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM transactions WHERE account_id = ?', id)
      this.sql.exec(
        'UPDATE transactions SET related_account_id = NULL, updated_at = ? WHERE related_account_id = ?',
        Date.now(),
        id,
      )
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
    const id = crypto.randomUUID()
    const now = Date.now()
    this.ctx.storage.transactionSync(() => {
      const source = this.requireActiveAccount(input.accountId, 'accountId')
      const relatedAccountId = input.type === 'transfer' ? input.relatedAccountId : null
      if (input.type === 'transfer') {
        if (input.relatedAccountId === input.accountId) {
          throw new ApiError('ValidationError', ValidationMessage.sameAccount, 'relatedAccountId')
        }
        this.requireActiveAccount(input.relatedAccountId, 'relatedAccountId')
      }
      if (input.type !== 'deposit' && input.amountCents > source.balanceCents) {
        throw new ApiError('ValidationError', ValidationMessage.insufficientFunds, 'amountCents')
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

  private deleteTransaction(id: string): void {
    const existing = this.first<{ id: string }>('SELECT id FROM transactions WHERE id = ?', id)
    if (existing === undefined) {
      throw new ApiError('NotFound', 'Transaction not found')
    }
    this.sql.exec('DELETE FROM transactions WHERE id = ?', id)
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
    const documentAccountIds = new Set(document.accounts.map((account) => account.id))
    const accountExists = (id: string): boolean =>
      documentAccountIds.has(id) || this.first('SELECT id FROM accounts WHERE id = ?', id) !== undefined

    document.transactions.forEach((transaction) => {
      if (transaction.amount <= 0) {
        throw new ApiError('ValidationError', `Transaction ${transaction.id} has a non-positive amount`, 'transactions')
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
    })

    return result
  }
}
