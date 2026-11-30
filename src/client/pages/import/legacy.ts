import {
  type AccountRow,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  type ExportDocument,
  type TransactionRow,
} from '../../../shared/api'
import type { Cents } from '../../../shared/money'

/**
 * Legacy Grow backup (`.db.json`, from the pre-SQLite "grow-local" app) →
 * {@link ExportDocument}. Ported from the RN app's `db/import-parser.ts` and the
 * adjustment logic in `db/import.ts`, with three changes for the web:
 *
 * 1. Everything is converted to **integer cents** (the RN app used decimal.js).
 * 2. Ids are **stable**, derived from the legacy ids (`legacy:<item>`,
 *    `legacy:<item>:tx:<txn>`, each part URI-encoded so no two inputs give the
 *    same id), and every timestamp comes from the backup itself, never the
 *    clock or the file's mtime, so importing the same backup twice (even a
 *    re-downloaded copy) is a no-op on the server (all `unchanged`). The RN app
 *    minted fresh UUIDs, so a second import duplicated everything.
 * 3. Parsing is stricter (every item and transaction is checked, not just the
 *    first) and tolerates superjson encodings (ISO date strings, Maps as
 *    `[key, value]` pairs), which is how the old app wrote `Date`s and `Map`s.
 */

// LEGACY TYPES (from grow-local)

/** Legacy transaction from the old app. `amount` is float dollars. */
export interface LegacyTransaction {
  id: string
  type: 'withdrawal' | 'deposit'
  amount: number
  date: Date | number | string
}

/** Legacy item (account) from the old app. Money is float dollars. */
export interface LegacyItem {
  id: string
  name: string
  /** The balance the old app tracked. Authoritative: an adjustment reconciles it with the transactions. */
  curAmount: number
  /** Unused legacy flag; `goalAmount` decides whether a goal is enabled. */
  goal: boolean
  /** Dollars; `null`/missing means no goal. */
  goalAmount?: number | null
  transactions: Array<LegacyTransaction>
}

export interface LegacyBackupData {
  items: Map<string, LegacyItem> | Record<string, LegacyItem>
}

// MONEY

/**
 * Float dollars → integer cents. Rounds to the nearest cent, so binary noise
 * (`0.29 * 100 = 28.999…`) never leaks a fractional cent into the document.
 */
export const dollarsToCents = (dollars: number): Cents => Math.round(dollars * 100)

/** A goal is enabled when `goalAmount` is a number (not null or missing). Matches RN. */
export const hasGoalEnabled = (item: LegacyItem): boolean => typeof item.goalAmount === 'number'

// PARSING

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

const isLegacyItem = (value: unknown): value is LegacyItem =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  typeof value.name === 'string' &&
  typeof value.curAmount === 'number' &&
  Array.isArray(value.transactions)

/** superjson writes a `Map` as an array of `[key, value]` pairs. */
const isPairArray = (value: unknown): value is Array<[string, unknown]> =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((entry) => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string')

const describeTransactionProblem = (transaction: unknown): string | undefined => {
  if (!isRecord(transaction)) return 'is not an object'
  if (transaction.type !== 'deposit' && transaction.type !== 'withdrawal') return `has unknown type "${String(transaction.type)}"`
  if (typeof transaction.amount !== 'number' || !Number.isFinite(transaction.amount)) return 'has no amount'
  const date = transaction.date
  if (!(typeof date === 'number' || typeof date === 'string' || date instanceof Date)) return 'has no date'
  if (!Number.isFinite(getTransactionTimestamp(date))) return 'has an invalid date'
  return undefined
}

const validateItems = (items: Record<string, unknown>): Record<string, LegacyItem> => {
  const entries = Object.entries(items)
  if (entries.length === 0) {
    throw new Error('Backup file contains no items')
  }
  entries.forEach(([, item]) => {
    if (!isLegacyItem(item)) {
      throw new Error("Invalid backup format: items don't match expected structure")
    }
    item.transactions.forEach((transaction, index) => {
      const problem = describeTransactionProblem(transaction)
      if (problem !== undefined) {
        throw new Error(`Invalid backup format: transaction ${index + 1} of "${item.name}" ${problem}`)
      }
    })
  })
  // Every entry was checked by `isLegacyItem` above.
  return items as Record<string, LegacyItem>
}

/**
 * Parses a legacy backup JSON string. The standard format is
 * `{ json: Record<string, LegacyItem> }` (superjson); a bare record or a single
 * item also work. Throws an `Error` whose message is safe to show.
 */
export const parseLegacyBackup = (jsonString: string): LegacyBackupData => {
  try {
    const rawParsed: unknown = JSON.parse(jsonString)
    const dataToProcess = isRecord(rawParsed) && 'json' in rawParsed ? rawParsed.json : rawParsed

    if (isLegacyItem(dataToProcess)) {
      return { items: validateItems({ [dataToProcess.id]: dataToProcess }) }
    }
    if (isPairArray(dataToProcess)) {
      return { items: validateItems(Object.fromEntries(dataToProcess)) }
    }
    if (isRecord(dataToProcess) && !Array.isArray(dataToProcess)) {
      return { items: validateItems(dataToProcess) }
    }
    throw new Error('Invalid backup format')
  } catch (error) {
    const reason = error instanceof SyntaxError ? 'the file is not valid JSON' : error instanceof Error ? error.message : 'unknown error'
    throw new Error(`Failed to parse backup: ${reason}`)
  }
}

/** Items from backup data, whether stored as a Map or a Record. */
export const getItemsArray = (data: LegacyBackupData): Array<LegacyItem> =>
  data.items instanceof Map ? Array.from(data.items.values()) : Object.values(data.items)

// ADJUSTMENT (db/import-parser.ts)

/** Epoch ms from a `Date`, a number, or an ISO string (superjson's Date encoding). */
export const getTransactionTimestamp = (date: Date | number | string): number => {
  if (date instanceof Date) return date.getTime()
  if (typeof date === 'string') return Date.parse(date)
  return date
}

/** Deposits − withdrawals, in float dollars (kept for parity with the RN tests). */
export const calculateBalanceFromTransactions = (transactions: ReadonlyArray<LegacyTransaction>): number =>
  transactions.reduce((total, transaction) => (transaction.type === 'deposit' ? total + transaction.amount : total - transaction.amount), 0)

/**
 * Dollars to add as an opening deposit (or remove, if negative) so the
 * transactions sum to `curAmount`. 0 when they already agree (within $0.001).
 */
export const calculateAdjustmentAmount = (item: LegacyItem): number => {
  const delta = item.curAmount - calculateBalanceFromTransactions(item.transactions)
  return Math.abs(delta) > 0.001 ? delta : 0
}

/** The same adjustment computed in integer cents, which is what the converter uses. */
export const calculateAdjustmentCents = (item: LegacyItem): Cents =>
  dollarsToCents(item.curAmount) -
  item.transactions.reduce(
    (total, transaction) =>
      transaction.type === 'deposit' ? total + dollarsToCents(transaction.amount) : total - dollarsToCents(transaction.amount),
    0,
  )

// CONVERSION

export interface ConvertedTransaction {
  amountCents: Cents
  type: 'deposit' | 'withdrawal'
  timestamp: number
}

/**
 * Converts one legacy item (RN `convertLegacyItemForDb`). If `curAmount`
 * disagrees with the transactions, an adjustment transaction is placed 1ms
 * before the earliest one. Zero-amount transactions are dropped (the server
 * rejects them; they never moved money) and negative ones flip type.
 */
export const convertLegacyItemForDb = (
  item: LegacyItem,
  fallbackTimestamp: number = Date.now(),
): {
  name: string
  targetAmountCents: Cents
  goalEnabled: boolean
  transactions: Array<ConvertedTransaction>
} => {
  const goalEnabled = hasGoalEnabled(item)
  const targetAmountCents = goalEnabled ? dollarsToCents(item.goalAmount ?? 0) : 0
  const timestamps = item.transactions.map((transaction) => getTransactionTimestamp(transaction.date))
  const earliest = timestamps.length === 0 ? fallbackTimestamp : Math.min(...timestamps)

  const adjustmentCents = calculateAdjustmentCents(item)
  const adjustment: Array<ConvertedTransaction> =
    adjustmentCents === 0
      ? []
      : [{ amountCents: Math.abs(adjustmentCents), type: adjustmentCents > 0 ? 'deposit' : 'withdrawal', timestamp: earliest - 1 }]

  const originals = item.transactions.map(
    (transaction): ConvertedTransaction => ({
      amountCents: dollarsToCents(transaction.amount),
      type: transaction.type,
      timestamp: getTransactionTimestamp(transaction.date),
    }),
  )

  return { name: item.name, targetAmountCents, goalEnabled, transactions: [...adjustment, ...originals] }
}

// IDS
//
// `:` never survives encodeURIComponent, so each part is unambiguous: an item
// id or transaction id containing `-`, `:` or the word `adjustment` can never
// produce another row's id.

const ID_PREFIX = 'legacy'
const encodePart = (part: string): string => encodeURIComponent(part)

/** Stable id of the account made from a legacy item. */
export const legacyAccountId = (itemId: string): string => `${ID_PREFIX}:${encodePart(itemId)}`

/** Stable id of the reconciling adjustment transaction for a legacy item. */
export const legacyAdjustmentId = (itemId: string): string => `${legacyAccountId(itemId)}:adjustment`

/** Stable id of a legacy transaction (scoped by item; duplicates get `:2`, `:3`, … in file order). */
export const legacyTransactionId = (itemId: string, transactionId: string, occurrence = 1): string => {
  const base = `${legacyAccountId(itemId)}:tx:${encodePart(transactionId)}`
  return occurrence <= 1 ? base : `${base}:${occurrence}`
}

/**
 * Timestamp for rows the backup has no date for (an account with no
 * transactions, and its adjustment): the earliest transaction in the whole
 * backup, else a fixed epoch. Deterministic, and old enough that it never
 * wins last-write-wins against edits made after an earlier import.
 */
export const LEGACY_FALLBACK_TIMESTAMP = Date.UTC(2020, 0, 1)

export const legacyFallbackTimestamp = (data: LegacyBackupData): number => {
  const timestamps = getItemsArray(data).flatMap((item) =>
    item.transactions.map((transaction) => getTransactionTimestamp(transaction.date)),
  )
  return timestamps.length === 0 ? LEGACY_FALLBACK_TIMESTAMP : Math.min(...timestamps)
}

/** Throws a presentable error if two rows share an id. */
export const assertUniqueIds = (document: Pick<ExportDocument, 'accounts' | 'transactions'>): void => {
  const check = (rows: ReadonlyArray<{ id: string }>, label: string): void => {
    const seen = new Set<string>()
    rows.forEach((row) => {
      if (seen.has(row.id)) {
        throw new Error(`This backup has two ${label} with the same id (${row.id})`)
      }
      seen.add(row.id)
    })
  }
  check(document.accounts, 'accounts')
  check(document.transactions, 'transactions')
}

const normalizeTransaction = (
  accountId: string,
  id: string,
  type: 'deposit' | 'withdrawal',
  signedFlip: boolean,
  amountCents: Cents,
  timestamp: number,
): TransactionRow => ({
  id,
  account_id: accountId,
  amount: amountCents,
  type: signedFlip ? (type === 'deposit' ? 'withdrawal' : 'deposit') : type,
  related_account_id: null,
  created_at: timestamp,
  updated_at: timestamp,
})

/**
 * Converts a whole legacy backup to an {@link ExportDocument} ready for
 * `POST /api/import`. Every row timestamp comes from the backup (see
 * {@link legacyFallbackTimestamp}), so the result is deterministic for a given
 * backup and re-importing is idempotent. `exportedAt` is metadata only (never
 * stored). Throws if two items share an id.
 */
export const legacyBackupToExportDocument = (
  data: LegacyBackupData,
  options: { exportedAt?: number } = {},
): ExportDocument => {
  const fallbackTimestamp = legacyFallbackTimestamp(data)
  const accounts: Array<AccountRow> = []
  const transactions: Array<TransactionRow> = []

  getItemsArray(data).forEach((item) => {
    const accountId = legacyAccountId(item.id)
    const converted = convertLegacyItemForDb(item, fallbackTimestamp)
    const adjustmentCents = calculateAdjustmentCents(item)
    const seen = new Map<string, number>()

    const rows: Array<TransactionRow> = []
    converted.transactions.forEach((transaction, index) => {
      const isAdjustment = adjustmentCents !== 0 && index === 0
      const legacy = isAdjustment ? undefined : item.transactions[adjustmentCents !== 0 ? index - 1 : index]
      const id = (() => {
        if (legacy === undefined) return legacyAdjustmentId(item.id)
        const occurrence = (seen.get(legacy.id) ?? 0) + 1
        seen.set(legacy.id, occurrence)
        return legacyTransactionId(item.id, legacy.id, occurrence)
      })()
      if (transaction.amountCents === 0) return
      rows.push(
        normalizeTransaction(
          accountId,
          id,
          transaction.type,
          transaction.amountCents < 0,
          Math.abs(transaction.amountCents),
          transaction.timestamp,
        ),
      )
    })

    const times = rows.map((row) => row.created_at)
    const createdAt = times.length === 0 ? fallbackTimestamp : Math.min(...times)
    const updatedAt = times.length === 0 ? fallbackTimestamp : Math.max(...times)
    // The web contract requires a positive target when a goal is enabled; a
    // legacy goal of $0 becomes "no goal".
    const goalEnabled = converted.goalEnabled && converted.targetAmountCents > 0

    accounts.push({
      id: accountId,
      name: item.name.trim() === '' ? 'Untitled' : item.name.trim(),
      target_amount: goalEnabled ? converted.targetAmountCents : 0,
      goal_enabled: goalEnabled ? 1 : 0,
      archived_at: null,
      created_at: createdAt,
      updated_at: updatedAt,
    })
    transactions.push(...rows)
  })

  const document: ExportDocument = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: options.exportedAt ?? fallbackTimestamp,
    accounts,
    transactions,
  }
  assertUniqueIds(document)
  return document
}
