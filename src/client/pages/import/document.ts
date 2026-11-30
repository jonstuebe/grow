import { Result, Schema } from 'effect'

import { EXPORT_FORMAT, ExportDocument } from '../../../shared/api'
import type { Cents } from '../../../shared/money'
import { assertUniqueIds, legacyBackupToExportDocument, parseLegacyBackup } from './legacy'

/**
 * Turns the text of a chosen file into the {@link ExportDocument} we POST to
 * `/api/import`, plus a preview. Accepts the web app's own export
 * (`format: "grow-export"`) and the legacy RN-era backup (`.db.json`).
 */

export const ImportSource = Schema.Literals(['Export', 'Legacy'])
export type ImportSource = typeof ImportSource.Type

export const PreviewAccount = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  balanceCents: Schema.Int,
  goalEnabled: Schema.Boolean,
  targetCents: Schema.Int,
  isArchived: Schema.Boolean,
  transactionCount: Schema.Int,
})
export type PreviewAccount = typeof PreviewAccount.Type

export const ImportPreview = Schema.Struct({
  source: ImportSource,
  fileName: Schema.String,
  accountCount: Schema.Int,
  transactionCount: Schema.Int,
  accounts: Schema.Array(PreviewAccount),
  document: ExportDocument,
})
export type ImportPreview = typeof ImportPreview.Type

const balanceOf = (document: ExportDocument, accountId: string): Cents =>
  document.transactions.reduce((total, transaction) => {
    if (transaction.type === 'deposit') return transaction.account_id === accountId ? total + transaction.amount : total
    if (transaction.type === 'withdrawal') return transaction.account_id === accountId ? total - transaction.amount : total
    if (transaction.account_id === accountId) return total - transaction.amount
    return transaction.related_account_id === accountId ? total + transaction.amount : total
  }, 0)

const countFor = (document: ExportDocument, accountId: string): number =>
  document.transactions.filter(
    (transaction) => transaction.account_id === accountId || transaction.related_account_id === accountId,
  ).length

/** Preview of what a document will import: per-account balance (cents) and transaction count. */
export const previewDocument = (document: ExportDocument, source: ImportSource, fileName: string): ImportPreview => ({
  source,
  fileName,
  accountCount: document.accounts.length,
  transactionCount: document.transactions.length,
  accounts: document.accounts.map((account) => ({
    id: account.id,
    name: account.name,
    balanceCents: balanceOf(document, account.id),
    goalEnabled: account.goal_enabled === 1,
    targetCents: account.target_amount,
    isArchived: account.archived_at !== null,
    transactionCount: countFor(document, account.id),
  })),
  document,
})

const decodeExport = Schema.decodeUnknownResult(ExportDocument)

const isExportShaped = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && 'format' in value && value.format === EXPORT_FORMAT

/**
 * Parses a chosen file. Returns a user-presentable error on the left.
 * `lastModified` (the file's mtime) is accepted for the page's convenience but
 * never used for row timestamps: a re-downloaded copy of the same backup must
 * convert to the same rows, or its import would overwrite later edits.
 */
export const parseImportFile = (input: {
  text: string
  fileName: string
  lastModified: number
}): Result.Result<ImportPreview, string> => {
  let json: unknown
  try {
    json = JSON.parse(input.text)
  } catch {
    return Result.fail("This file isn't a Grow backup: it is not valid JSON.")
  }

  if (isExportShaped(json)) {
    return decodeExport(json).pipe(
      Result.mapError(() => 'This Grow export is damaged or from a newer version of the app.'),
      Result.flatMap((document) => {
        try {
          assertUniqueIds(document)
          return Result.succeed(previewDocument(document, 'Export', input.fileName))
        } catch (error) {
          return Result.fail(error instanceof Error ? error.message : 'This Grow export is damaged.')
        }
      }),
    )
  }

  try {
    const legacy = parseLegacyBackup(input.text)
    const document = legacyBackupToExportDocument(legacy)
    return Result.succeed(previewDocument(document, 'Legacy', input.fileName))
  } catch (error) {
    return Result.fail(error instanceof Error ? error.message : 'Failed to read backup file')
  }
}
