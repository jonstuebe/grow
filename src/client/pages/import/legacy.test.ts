import { Result } from 'effect'
import { beforeEach, describe, expect, it } from 'vitest'

import { parseImportFile } from './document'
import FAKE_BACKUP_JSON from './fixtures/rn-test-backup.db.json?raw'
import SAMPLE_BACKUP_JSON from './fixtures/sample-backup.db.json?raw'
import {
  type LegacyBackupData,
  type LegacyItem,
  calculateAdjustmentAmount,
  calculateAdjustmentCents,
  calculateBalanceFromTransactions,
  convertLegacyItemForDb,
  dollarsToCents,
  getItemsArray,
  getTransactionTimestamp,
  legacyAccountId,
  legacyAdjustmentId,
  LEGACY_FALLBACK_TIMESTAMP,
  assertUniqueIds,
  legacyBackupToExportDocument,
  legacyTransactionId,
  parseLegacyBackup,
} from './legacy'

/**
 * Port of the RN app's `db/import.test.ts` (same fake backup, same expected
 * values), with the preview assertions moved to cents, plus tests for the
 * web-only conversion to an ExportDocument (stable ids, idempotence).
 */

const FALLBACK = 1_750_000_000_000

const EXPECTED = {
  accounts: {
    emergencyFund: {
      name: 'Emergency Fund',
      originalTransactionCount: 34,
      // +1 adjustment transaction (curAmount doesn't match sum)
      transactionCount: 35,
      balance: 5000,
      hasGoal: true,
      goalAmount: 25000,
    },
    newLaptop: {
      name: 'New Laptop',
      originalTransactionCount: 3,
      transactionCount: 4,
      balance: 1200,
      hasGoal: true,
      goalAmount: 2000,
    },
    vacationFund: {
      name: 'vacation fund',
      originalTransactionCount: 3,
      transactionCount: 3,
      balance: 750,
      hasGoal: true,
      goalAmount: 5000,
    },
  },
  totalAccounts: 3,
  // 35 + 4 + 3 = 42 (including 2 adjustment transactions)
  totalTransactions: 42,
  totalAmount: 6950,
}

const previewOf = (text: string, fileName = 'backup.db.json') => {
  const result = parseImportFile({ text, fileName, lastModified: FALLBACK })
  if (Result.isFailure(result)) throw new Error(result.failure)
  return result.success
}

const item = (overrides: Partial<LegacyItem>): LegacyItem => ({
  id: 'test',
  name: 'Test',
  curAmount: 0,
  goal: false,
  goalAmount: null,
  transactions: [],
  ...overrides,
})

describe('import (RN db/import.test.ts port)', () => {
  describe('parseLegacyBackup', () => {
    it('should parse backup data', () => {
      const result = parseLegacyBackup(FAKE_BACKUP_JSON)
      expect(result).toBeDefined()
      expect(result.items).toBeDefined()
    })

    it('should extract all accounts from backup', () => {
      const items = getItemsArray(parseLegacyBackup(FAKE_BACKUP_JSON))
      expect(items).toHaveLength(EXPECTED.totalAccounts)
      const accountNames = items.map((entry) => entry.name)
      expect(accountNames).toContain('Emergency Fund')
      expect(accountNames).toContain('New Laptop')
      expect(accountNames).toContain('vacation fund')
    })

    it('should preserve account goal settings', () => {
      const items = getItemsArray(parseLegacyBackup(FAKE_BACKUP_JSON))
      const emergencyFund = items.find((entry) => entry.name === 'Emergency Fund')
      expect(emergencyFund?.goal).toBe(false)
      expect(emergencyFund?.goalAmount).toBe(25000)
      const vacationFund = items.find((entry) => entry.name === 'vacation fund')
      expect(vacationFund?.goal).toBe(true)
      expect(vacationFund?.goalAmount).toBe(5000)
    })

    it('should preserve all transactions with correct types', () => {
      const items = getItemsArray(parseLegacyBackup(FAKE_BACKUP_JSON))
      const emergencyFund = items.find((entry) => entry.name === 'Emergency Fund')
      expect(emergencyFund?.transactions).toHaveLength(EXPECTED.accounts.emergencyFund.originalTransactionCount)
      const firstTxn = emergencyFund?.transactions[0]
      expect(firstTxn?.type).toBe('deposit')
      expect(firstTxn?.amount).toBe(500)
      expect(getTransactionTimestamp(firstTxn?.date ?? 0)).toBe(1700000000000)
    })

    it('should throw error for invalid JSON', () => {
      expect(() => parseLegacyBackup('invalid json')).toThrow('Failed to parse backup: the file is not valid JSON')
    })

    it('should throw error for empty object', () => {
      expect(() => parseLegacyBackup('{}')).toThrow('Backup file contains no items')
    })

    it('rejects a backup whose later items are malformed (RN only checked the first)', () => {
      const text = JSON.stringify({ json: { a: item({ id: 'a' }), b: { id: 'b', name: 'Broken' } } })
      expect(() => parseLegacyBackup(text)).toThrow("items don't match expected structure")
    })

    it('rejects transactions with an unknown type or bad date, naming the account', () => {
      const badType = JSON.stringify({ json: { a: item({ name: 'Car', transactions: [{ id: 't', type: 'refund' as 'deposit', amount: 1, date: 1 }] }) } })
      expect(() => parseLegacyBackup(badType)).toThrow('transaction 1 of "Car" has unknown type "refund"')
      const badDate = JSON.stringify({ json: { a: item({ name: 'Car', transactions: [{ id: 't', type: 'deposit', amount: 1, date: 'soon' }] }) } })
      expect(() => parseLegacyBackup(badDate)).toThrow('has an invalid date')
    })
  })

  describe('preview (getImportPreview → parseImportFile)', () => {
    let preview: ReturnType<typeof previewOf>

    beforeEach(() => {
      preview = previewOf(FAKE_BACKUP_JSON)
    })

    it('should return correct account count', () => {
      expect(preview.accountCount).toBe(EXPECTED.totalAccounts)
      expect(preview.source).toBe('Legacy')
    })

    it('should return correct total transaction count', () => {
      expect(preview.transactionCount).toBe(EXPECTED.totalTransactions)
    })

    it('should return correct total amount across all accounts', () => {
      const total = preview.accounts.reduce((sum, account) => sum + account.balanceCents, 0)
      expect(total).toBe(EXPECTED.totalAmount * 100)
    })

    it('should return preview for each account', () => {
      expect(preview.accounts).toHaveLength(EXPECTED.totalAccounts)
      const emergencyFund = preview.accounts.find((account) => account.name === 'Emergency Fund')
      expect(emergencyFund?.goalEnabled).toBe(EXPECTED.accounts.emergencyFund.hasGoal)
      expect(emergencyFund?.targetCents).toBe(EXPECTED.accounts.emergencyFund.goalAmount * 100)
      expect(emergencyFund?.transactionCount).toBe(EXPECTED.accounts.emergencyFund.transactionCount)
      const vacation = preview.accounts.find((account) => account.name === 'vacation fund')
      expect(vacation?.goalEnabled).toBe(EXPECTED.accounts.vacationFund.hasGoal)
      expect(vacation?.targetCents).toBe(EXPECTED.accounts.vacationFund.goalAmount * 100)
    })

    it('should use curAmount for every account balance (the adjustment reconciles it)', () => {
      const balance = (name: string) => preview.accounts.find((account) => account.name === name)?.balanceCents
      expect(balance('vacation fund')).toBe(EXPECTED.accounts.vacationFund.balance * 100)
      // Not the sum of transactions, which would be negative.
      expect(balance('New Laptop')).toBe(EXPECTED.accounts.newLaptop.balance * 100)
      expect(balance('Emergency Fund')).toBe(EXPECTED.accounts.emergencyFund.balance * 100)
    })
  })

  describe('parseLegacyBackup - edge cases', () => {
    it('should handle backup with single account', () => {
      const items = getItemsArray(
        parseLegacyBackup(`{"json":{"abc123":{"id":"abc123","name":"Test","curAmount":100,"goal":false,"goalAmount":0,"transactions":[]}}}`),
      )
      expect(items).toHaveLength(1)
      expect(items[0]?.name).toBe('Test')
    })

    it('should handle account with no transactions', () => {
      const text = `{"json":{"abc123":{"id":"abc123","name":"Empty Account","curAmount":0,"goal":true,"goalAmount":5000,"transactions":[]}}}`
      expect(getItemsArray(parseLegacyBackup(text))[0]?.transactions).toHaveLength(0)
      const emptyPreview = previewOf(text)
      expect(emptyPreview.transactionCount).toBe(0)
      expect(emptyPreview.accounts[0]?.balanceCents).toBe(0)
    })

    it('should handle transaction dates as timestamps', () => {
      const text = `{"json":{"abc123":{"id":"abc123","name":"Test","curAmount":100,"goal":false,"goalAmount":0,"transactions":[{"id":"txn1","type":"deposit","amount":100,"date":1700000000000}]}}}`
      const txn = getItemsArray(parseLegacyBackup(text))[0]?.transactions[0]
      expect(getTransactionTimestamp(txn?.date ?? 0)).toBe(1700000000000)
    })

    it('should handle accounts without goalAmount field (no goal)', () => {
      const text = `{"json":{"abc123":{"id":"abc123","name":"No Goal Amount","curAmount":100,"goal":false,"transactions":[]}}}`
      expect(getItemsArray(parseLegacyBackup(text))[0]?.goalAmount).toBeUndefined()
      expect(previewOf(text).accounts[0]?.goalEnabled).toBe(false)
    })

    it('should handle accounts with goalAmount: null (no goal)', () => {
      const text = `{"json":{"abc123":{"id":"abc123","name":"Null Goal Amount","curAmount":100,"goal":true,"goalAmount":null,"transactions":[]}}}`
      expect(getItemsArray(parseLegacyBackup(text))[0]?.goalAmount).toBeNull()
      expect(previewOf(text).accounts[0]?.goalEnabled).toBe(false)
    })

    it('accepts a bare record and a single bare item', () => {
      expect(getItemsArray(parseLegacyBackup(JSON.stringify({ a: item({ id: 'a' }) })))).toHaveLength(1)
      expect(getItemsArray(parseLegacyBackup(JSON.stringify(item({ id: 'solo', name: 'Solo' }))))[0]?.name).toBe('Solo')
    })

    it('accepts superjson encodings: a Map as [key, value] pairs and ISO date strings', () => {
      const text = JSON.stringify({
        json: [['a', item({ id: 'a', curAmount: 10, transactions: [{ id: 't', type: 'deposit', amount: 10, date: '2023-11-14T22:13:20.000Z' }] })]],
        meta: { values: { 'a.transactions.0.date': ['Date'] } },
      })
      const items = getItemsArray(parseLegacyBackup(text))
      expect(items).toHaveLength(1)
      expect(getTransactionTimestamp(items[0]?.transactions[0]?.date ?? 0)).toBe(1700000000000)
    })
  })

  describe('getItemsArray', () => {
    it('should convert Record to array', () => {
      const data: LegacyBackupData = {
        items: { id1: item({ id: 'id1', name: 'Account 1', curAmount: 100 }), id2: item({ id: 'id2', name: 'Account 2', goalAmount: 500 }) },
      }
      expect(getItemsArray(data).map((entry) => entry.name).sort()).toEqual(['Account 1', 'Account 2'])
    })

    it('should handle Map type', () => {
      const data: LegacyBackupData = { items: new Map([['id1', item({ id: 'id1', name: 'Account 1' })]]) }
      const items = getItemsArray(data)
      expect(items).toHaveLength(1)
      expect(items[0]?.name).toBe('Account 1')
    })
  })

  describe('getTransactionTimestamp', () => {
    it('should return timestamp for Date object', () => {
      expect(getTransactionTimestamp(new Date(1700000000000))).toBe(1700000000000)
    })

    it('should return number as-is for number timestamp', () => {
      expect(getTransactionTimestamp(1700000000000)).toBe(1700000000000)
    })

    it('parses ISO strings', () => {
      expect(getTransactionTimestamp('2023-11-14T22:13:20.000Z')).toBe(1700000000000)
    })
  })

  describe('calculateBalanceFromTransactions', () => {
    it('should sum deposits and subtract withdrawals', () => {
      expect(
        calculateBalanceFromTransactions([
          { id: '1', type: 'deposit', amount: 100, date: 1000 },
          { id: '2', type: 'withdrawal', amount: 30, date: 2000 },
          { id: '3', type: 'deposit', amount: 50, date: 3000 },
        ]),
      ).toBe(120)
    })

    it('should return 0 for empty transactions', () => {
      expect(calculateBalanceFromTransactions([])).toBe(0)
    })

    it('should handle negative balance', () => {
      expect(
        calculateBalanceFromTransactions([
          { id: '1', type: 'deposit', amount: 50, date: 1000 },
          { id: '2', type: 'withdrawal', amount: 100, date: 2000 },
        ]),
      ).toBe(-50)
    })
  })

  describe('calculateAdjustmentAmount', () => {
    const deposit50 = [{ id: '1', type: 'deposit' as const, amount: 50, date: 1000 }]

    it('should return positive adjustment when curAmount > calculated balance', () => {
      expect(calculateAdjustmentAmount(item({ curAmount: 100, transactions: deposit50 }))).toBe(50)
      expect(calculateAdjustmentCents(item({ curAmount: 100, transactions: deposit50 }))).toBe(5000)
    })

    it('should return negative adjustment when curAmount < calculated balance', () => {
      expect(calculateAdjustmentAmount(item({ curAmount: 30, transactions: deposit50 }))).toBe(-20)
      expect(calculateAdjustmentCents(item({ curAmount: 30, transactions: deposit50 }))).toBe(-2000)
    })

    it('should return 0 when curAmount matches calculated balance', () => {
      expect(calculateAdjustmentAmount(item({ curAmount: 50, transactions: deposit50 }))).toBe(0)
    })

    it('should return 0 for tiny floating point differences', () => {
      expect(calculateAdjustmentAmount(item({ curAmount: 50.0001, transactions: deposit50 }))).toBe(0)
      expect(calculateAdjustmentCents(item({ curAmount: 50.0001, transactions: deposit50 }))).toBe(0)
    })

    it('computes cents exactly where float dollars drift (0.1 + 0.2)', () => {
      const transactions = [
        { id: '1', type: 'deposit' as const, amount: 0.1, date: 1 },
        { id: '2', type: 'deposit' as const, amount: 0.2, date: 2 },
      ]
      expect(calculateAdjustmentCents(item({ curAmount: 0.3, transactions }))).toBe(0)
    })

    it('should calculate correct adjustment for Emergency Fund account', () => {
      const emergencyFund = getItemsArray(parseLegacyBackup(FAKE_BACKUP_JSON)).find((entry) => entry.name === 'Emergency Fund')
      if (emergencyFund === undefined) throw new Error('missing fixture account')
      const adjustment = calculateAdjustmentAmount(emergencyFund)
      expect(calculateBalanceFromTransactions(emergencyFund.transactions) + adjustment).toBeCloseTo(emergencyFund.curAmount, 2)
    })

    it('should calculate zero adjustment for vacation fund (already balanced)', () => {
      const vacation = getItemsArray(parseLegacyBackup(FAKE_BACKUP_JSON)).find((entry) => entry.name === 'vacation fund')
      if (vacation === undefined) throw new Error('missing fixture account')
      expect(calculateAdjustmentAmount(vacation)).toBe(0)
    })
  })

  describe('convertLegacyItemForDb', () => {
    it('should convert item with goal enabled', () => {
      const result = convertLegacyItemForDb(
        item({
          name: 'Test Account',
          curAmount: 100.25,
          goal: true,
          goalAmount: 500.5,
          transactions: [{ id: 'txn1', type: 'deposit', amount: 100.25, date: 1700000000000 }],
        }),
      )
      expect(result.name).toBe('Test Account')
      expect(result.goalEnabled).toBe(true)
      expect(result.targetAmountCents).toBe(50050)
      expect(result.transactions).toHaveLength(1)
      expect(result.transactions[0]).toEqual({ amountCents: 10025, type: 'deposit', timestamp: 1700000000000 })
    })

    it('should set targetAmountCents to 0 when goalAmount is null', () => {
      const result = convertLegacyItemForDb(item({ curAmount: 100, goalAmount: null }))
      expect(result.goalEnabled).toBe(false)
      expect(result.targetAmountCents).toBe(0)
    })

    it('should enable goal when goalAmount has a value (regardless of goal boolean)', () => {
      const result = convertLegacyItemForDb(item({ curAmount: 100, goal: false, goalAmount: 5000 }))
      expect(result.goalEnabled).toBe(true)
      expect(result.targetAmountCents).toBe(500000)
    })

    it('should handle Date objects in transactions', () => {
      const result = convertLegacyItemForDb(
        item({ curAmount: -50, transactions: [{ id: 'txn1', type: 'withdrawal', amount: 50, date: new Date(1700000000000) }] }),
      )
      expect(result.transactions).toHaveLength(1)
      expect(result.transactions[0]?.timestamp).toBe(1700000000000)
      expect(result.transactions[0]?.type).toBe('withdrawal')
    })

    it('should correctly convert backup emergency fund account with adjustment', () => {
      const emergencyFund = getItemsArray(parseLegacyBackup(FAKE_BACKUP_JSON)).find((entry) => entry.name === 'Emergency Fund')
      if (emergencyFund === undefined) throw new Error('missing fixture account')
      const result = convertLegacyItemForDb(emergencyFund)
      expect(result.goalEnabled).toBe(EXPECTED.accounts.emergencyFund.hasGoal)
      expect(result.targetAmountCents).toBe(EXPECTED.accounts.emergencyFund.goalAmount * 100)
      expect(result.transactions).toHaveLength(EXPECTED.accounts.emergencyFund.transactionCount)
      expect(result.transactions[0]?.type).toBe('deposit')
      expect(result.transactions[0]?.timestamp).toBe(1700000000000 - 1)
      expect(result.transactions[1]).toEqual({ amountCents: 50000, type: 'deposit', timestamp: 1700000000000 })
    })

    it('should correctly convert backup vacation fund account (no adjustment needed)', () => {
      const vacation = getItemsArray(parseLegacyBackup(FAKE_BACKUP_JSON)).find((entry) => entry.name === 'vacation fund')
      if (vacation === undefined) throw new Error('missing fixture account')
      const result = convertLegacyItemForDb(vacation)
      expect(result.goalEnabled).toBe(true)
      expect(result.targetAmountCents).toBe(500000)
      expect(result.transactions).toHaveLength(EXPECTED.accounts.vacationFund.transactionCount)
      result.transactions.forEach((transaction) => expect(transaction.type).toBe('deposit'))
    })
  })

  describe('backup data integrity', () => {
    it('should preserve exact transaction amounts without floating point errors', () => {
      const vacation = getItemsArray(parseLegacyBackup(FAKE_BACKUP_JSON)).find((entry) => entry.name === 'vacation fund')
      expect(vacation?.transactions.map((transaction) => transaction.amount)).toEqual([250, 300, 200])
    })

    it('should correctly identify all transaction types', () => {
      getItemsArray(parseLegacyBackup(FAKE_BACKUP_JSON)).forEach((entry) =>
        entry.transactions.forEach((transaction) => expect(['deposit', 'withdrawal']).toContain(transaction.type)),
      )
    })

    it('should have valid timestamps for all transactions', () => {
      getItemsArray(parseLegacyBackup(FAKE_BACKUP_JSON)).forEach((entry) =>
        entry.transactions.forEach((transaction) => {
          const timestamp = getTransactionTimestamp(transaction.date)
          expect(timestamp).toBeGreaterThan(946684800000)
        }),
      )
    })
  })
})

describe('legacyBackupToExportDocument (web)', () => {
  const convert = (text: string) => legacyBackupToExportDocument(parseLegacyBackup(text))

  it('produces a grow-export v1 document of integer cents', () => {
    const document = convert(FAKE_BACKUP_JSON)
    expect(document.format).toBe('grow-export')
    expect(document.version).toBe(1)
    expect(document.accounts).toHaveLength(3)
    expect(document.transactions).toHaveLength(42)
    document.transactions.forEach((transaction) => {
      expect(Number.isInteger(transaction.amount)).toBe(true)
      expect(transaction.amount).toBeGreaterThan(0)
      expect(transaction.related_account_id).toBeNull()
    })
    document.accounts.forEach((account) => expect(Number.isInteger(account.target_amount)).toBe(true))
  })

  it('derives stable ids from the legacy ids', () => {
    const document = convert(FAKE_BACKUP_JSON)
    const emergency = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'
    expect(document.accounts.map((account) => account.id)).toContain(legacyAccountId(emergency))
    const ids = document.transactions.map((transaction) => transaction.id)
    expect(ids).toContain(legacyAdjustmentId(emergency))
    expect(ids).toContain(legacyTransactionId(emergency, 'a0000001-0001-4001-0001-000000000001'))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('is deterministic, so re-importing the same file is idempotent', () => {
    expect(convert(SAMPLE_BACKUP_JSON)).toEqual(convert(SAMPLE_BACKUP_JSON))
    expect(convert(FAKE_BACKUP_JSON)).toEqual(convert(FAKE_BACKUP_JSON))
  })

  it('stamps accounts with their transaction span, or a deterministic fallback when empty', () => {
    const document = convert(FAKE_BACKUP_JSON)
    const vacation = document.accounts.find((account) => account.name === 'vacation fund')
    expect(vacation?.created_at).toBe(1700000000000)
    expect(vacation?.updated_at).toBe(1700200000000)
    const empty = convert(JSON.stringify({ json: { e: item({ id: 'e' }) } }))
    expect(empty.accounts[0]?.created_at).toBe(LEGACY_FALLBACK_TIMESTAMP)
    expect(empty.transactions).toHaveLength(0)
  })

  it('L2: an empty account takes the earliest timestamp in the backup, never the file mtime', () => {
    const text = JSON.stringify({
      json: {
        a: item({ id: 'a', curAmount: 5, transactions: [{ id: 't', type: 'deposit', amount: 5, date: 1_600_000_000_000 }] }),
        e: item({ id: 'e', name: 'Empty' }),
      },
    })
    const empty = convert(text).accounts.find((account) => account.name === 'Empty')
    expect(empty).toMatchObject({ created_at: 1_600_000_000_000, updated_at: 1_600_000_000_000 })
    // A re-downloaded copy (new mtime) converts to exactly the same rows.
    const first = parseImportFile({ text, fileName: 'b.db.json', lastModified: 1_700_000_000_000 })
    const copy = parseImportFile({ text, fileName: 'b.db.json', lastModified: 1_800_000_000_000 })
    if (Result.isFailure(first) || Result.isFailure(copy)) throw new Error('parse failed')
    expect(copy.success.document.accounts).toEqual(first.success.document.accounts)
    expect(copy.success.document.transactions).toEqual(first.success.document.transactions)
  })

  it('L3: ids are unambiguous even when legacy ids contain separators', () => {
    expect(legacyTransactionId('a', 'b-c')).not.toBe(legacyTransactionId('a-b', 'c'))
    expect(legacyTransactionId('a', 'b:c')).not.toBe(legacyTransactionId('a:b', 'c'))
    expect(legacyTransactionId('x', 'adjustment')).not.toBe(legacyAdjustmentId('x'))
    expect(legacyTransactionId('x', 'dup', 2)).not.toBe(legacyTransactionId('x', 'dup:2'))
    const document = convert(
      JSON.stringify({
        json: {
          one: item({ id: 'a', curAmount: 10, transactions: [{ id: 'b-c', type: 'deposit', amount: 5, date: 1 }] }),
          two: item({ id: 'a-b', curAmount: 5, transactions: [{ id: 'c', type: 'deposit', amount: 5, date: 1 }] }),
        },
      }),
    )
    const ids = document.transactions.map((transaction) => transaction.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain(legacyAdjustmentId('a'))
  })

  it('L3: rejects a backup with two items sharing an id', () => {
    const text = JSON.stringify({ json: { one: item({ id: 'same', name: 'One' }), two: item({ id: 'same', name: 'Two' }) } })
    expect(() => convert(text)).toThrow(/two accounts with the same id/)
    const result = parseImportFile({ text, fileName: 'x', lastModified: 0 })
    expect(Result.isFailure(result)).toBe(true)
  })

  it('L3: assertUniqueIds also guards Grow exports', () => {
    const row = { id: 't', account_id: 'a', amount: 1, type: 'deposit' as const, related_account_id: null, created_at: 1, updated_at: 1 }
    expect(() => assertUniqueIds({ accounts: [], transactions: [row, row] })).toThrow(/two transactions/)
    const exportText = JSON.stringify({
      format: 'grow-export',
      version: 1,
      exportedAt: 1,
      accounts: [{ id: 'a', name: 'A', target_amount: 0, goal_enabled: 0, archived_at: null, created_at: 1, updated_at: 1 }],
      transactions: [row, row],
    })
    const result = parseImportFile({ text: exportText, fileName: 'x', lastModified: 0 })
    expect(Result.isFailure(result) && result.failure).toMatch(/two transactions/)
  })

  it('makes duplicate legacy transaction ids unique within an item', () => {
    const transactions = [
      { id: 'dup', type: 'deposit' as const, amount: 5, date: 1 },
      { id: 'dup', type: 'deposit' as const, amount: 6, date: 2 },
    ]
    const document = convert(JSON.stringify({ json: { x: item({ id: 'x', curAmount: 11, transactions }) } }))
    expect(document.transactions.map((transaction) => transaction.id)).toEqual([
      legacyTransactionId('x', 'dup'),
      legacyTransactionId('x', 'dup', 2),
    ])
  })

  it('scopes transaction ids by item so equal legacy ids in two items do not collide', () => {
    const transactions = [{ id: 'same', type: 'deposit' as const, amount: 5, date: 1 }]
    const document = convert(
      JSON.stringify({ json: { a: item({ id: 'a', curAmount: 5, transactions }), b: item({ id: 'b', curAmount: 5, transactions }) } }),
    )
    expect(new Set(document.transactions.map((transaction) => transaction.id)).size).toBe(2)
  })

  it('drops $0 transactions and flips negative ones, keeping the balance', () => {
    const transactions = [
      { id: 'z', type: 'deposit' as const, amount: 0, date: 1 },
      { id: 'n', type: 'withdrawal' as const, amount: -4.5, date: 2 },
    ]
    const preview = previewOf(JSON.stringify({ json: { a: item({ id: 'a', curAmount: 4.5, transactions }) } }))
    expect(preview.document.transactions).toEqual([
      expect.objectContaining({ id: legacyTransactionId('a', 'n'), type: 'deposit', amount: 450 }),
    ])
    expect(preview.accounts[0]?.balanceCents).toBe(450)
  })

  it('turns a $0 legacy goal into "no goal" (the web requires a positive target)', () => {
    const document = convert(JSON.stringify({ json: { a: item({ id: 'a', goalAmount: 0 }) } }))
    expect(document.accounts[0]).toMatchObject({ goal_enabled: 0, target_amount: 0 })
  })

  it('rounds float dollars to the nearest cent', () => {
    expect(dollarsToCents(0.29)).toBe(29)
    expect(dollarsToCents(1200.5)).toBe(120050)
    expect(dollarsToCents(19.999)).toBe(2000)
  })

  it('converts the realistic sample backup with curAmount as each balance', () => {
    const legacyItems = getItemsArray(parseLegacyBackup(SAMPLE_BACKUP_JSON))
    const preview = previewOf(SAMPLE_BACKUP_JSON, 'grow.db.json')
    expect(preview.accountCount).toBe(6)
    legacyItems.forEach((legacy) => {
      const account = preview.accounts.find((entry) => entry.id === legacyAccountId(legacy.id))
      expect(account?.balanceCents).toBe(dollarsToCents(legacy.curAmount))
    })
    const bike = preview.accounts.find((account) => account.name === 'New Bike')
    expect(bike).toMatchObject({ goalEnabled: true, targetCents: 120050, transactionCount: 7 })
    const party = preview.accounts.find((account) => account.name === 'Holiday Party')
    expect(party).toMatchObject({ goalEnabled: false, transactionCount: 0, balanceCents: 0 })
  })
})
