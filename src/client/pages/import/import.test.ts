import { Result } from 'effect'
import { describe, expect, it } from 'vitest'

import type { ExportDocument } from '../../../shared/api'
import { parseImportFile } from './document'
import SAMPLE_BACKUP_JSON from './fixtures/sample-backup.db.json?raw'
import { Message, type Model, importResultSummary, init, update } from '.'

const exportDocument: ExportDocument = {
  format: 'grow-export',
  version: 1,
  exportedAt: 1_760_000_000_000,
  accounts: [
    { id: 'a', name: 'Car', target_amount: 500000, goal_enabled: 1, archived_at: null, created_at: 1, updated_at: 1 },
    { id: 'b', name: 'Old', target_amount: 0, goal_enabled: 0, archived_at: 9, created_at: 2, updated_at: 9 },
  ],
  transactions: [
    { id: 't1', account_id: 'a', amount: 10000, type: 'deposit', related_account_id: null, created_at: 3, updated_at: 3 },
    { id: 't2', account_id: 'a', amount: 2500, type: 'transfer', related_account_id: 'b', created_at: 4, updated_at: 4 },
    { id: 't3', account_id: 'b', amount: 500, type: 'withdrawal', related_account_id: null, created_at: 5, updated_at: 5 },
  ],
}

const read = (text: string, fileName = 'file.json') => Message.SucceededReadFile({ text, fileName, lastModified: 1_750_000_000_000 })

describe('parseImportFile', () => {
  it('recognises a web export and previews balances including transfers', () => {
    const result = parseImportFile({ text: JSON.stringify(exportDocument), fileName: 'grow-export.json', lastModified: 0 })
    if (Result.isFailure(result)) throw new Error(result.failure)
    expect(result.success.source).toBe('Export')
    expect(result.success.document).toEqual(exportDocument)
    expect(result.success.accounts).toEqual([
      expect.objectContaining({ id: 'a', balanceCents: 7500, transactionCount: 2, goalEnabled: true, isArchived: false }),
      expect.objectContaining({ id: 'b', balanceCents: 2000, transactionCount: 2, goalEnabled: false, isArchived: true }),
    ])
  })

  it('rejects a damaged export and non-JSON files with readable messages', () => {
    const damaged = parseImportFile({ text: JSON.stringify({ ...exportDocument, version: 2 }), fileName: 'x', lastModified: 0 })
    expect(Result.isFailure(damaged) && damaged.failure).toBe('This Grow export is damaged or from a newer version of the app.')
    const notJson = parseImportFile({ text: 'hello', fileName: 'x', lastModified: 0 })
    expect(Result.isFailure(notJson) && notJson.failure).toMatch(/not valid JSON/)
    const unrelated = parseImportFile({ text: '[1,2,3]', fileName: 'x', lastModified: 0 })
    expect(Result.isFailure(unrelated) && unrelated.failure).toMatch(/^Failed to parse backup/)
  })
})

describe('import update (RN app/import.tsx state machine)', () => {
  const idle: Model = init().model

  it('starts idle and reads the first chosen file', () => {
    expect(idle.state).toEqual({ _tag: 'Idle', isDragging: false })
    const file = new File(['{}'], 'grow.db.json', { type: 'application/json' })
    const chose = update(idle, Message.ChoseFiles({ files: [file] }))
    expect(chose.model.state._tag).toBe('Reading')
    expect(chose.commands ?? []).toHaveLength(1)
    expect(update(idle, Message.ChoseFiles({ files: [] })).model.state._tag).toBe('Idle')
  })

  it('highlights the drop zone only while idle', () => {
    const entered = update(idle, Message.EnteredDropZone()).model
    expect(entered.state).toEqual({ _tag: 'Idle', isDragging: true })
    expect(update(entered, Message.LeftDropZone()).model.state).toEqual({ _tag: 'Idle', isDragging: false })
    const reading: Model = { state: { _tag: 'Reading' } }
    expect(update(reading, Message.EnteredDropZone()).model).toBe(reading)
  })

  it('previews a legacy backup, imports it, and shows the result', () => {
    const previewing = update({ state: { _tag: 'Reading' } }, read(SAMPLE_BACKUP_JSON, 'grow.db.json')).model
    if (previewing.state._tag !== 'Previewing') throw new Error(`expected Previewing, got ${previewing.state._tag}`)
    expect(previewing.state.preview.accountCount).toBe(6)
    expect(previewing.state.preview.fileName).toBe('grow.db.json')

    const importing = update(previewing, Message.ClickedImport())
    expect(importing.model.state._tag).toBe('Importing')
    expect(importing.commands ?? []).toHaveLength(1)
    // A second click while importing does nothing.
    expect(update(importing.model, Message.ClickedImport()).commands ?? []).toHaveLength(0)

    const result = { accounts: { inserted: 6, updated: 0, unchanged: 0 }, transactions: { inserted: 64, updated: 0, unchanged: 0 } }
    const done = update(importing.model, Message.SucceededImport({ result }))
    expect(done.model.state).toEqual({ _tag: 'Imported', result })
    expect(update(done.model, Message.ClickedDone()).commands ?? []).toHaveLength(1)
  })

  it('shows parse, read and server errors, and "Try Again" returns to idle', () => {
    const parseError = update({ state: { _tag: 'Reading' } }, read('{}')).model
    expect(parseError.state).toEqual({ _tag: 'Failed', message: 'Failed to parse backup: Backup file contains no items' })
    expect(update(idle, Message.FailedReadFile({ error: 'Could not read file' })).model.state).toEqual({
      _tag: 'Failed',
      message: 'Could not read file',
    })
    expect(update(idle, Message.FailedImport({ error: 'Transaction x references unknown account y' })).model.state._tag).toBe('Failed')
    expect(update(parseError, Message.ClickedChooseDifferentFile()).model.state).toEqual({ _tag: 'Idle', isDragging: false })
  })

  it('ignores Import when there is nothing to import', () => {
    expect(update(idle, Message.ClickedImport()).model).toBe(idle)
  })
})

describe('importResultSummary', () => {
  it('counts inserted + updated, and says when nothing changed (re-import)', () => {
    expect(
      importResultSummary({ accounts: { inserted: 1, updated: 0, unchanged: 0 }, transactions: { inserted: 3, updated: 1, unchanged: 0 } }),
    ).toBe('Successfully imported 1 account and 4 transactions.')
    expect(
      importResultSummary({ accounts: { inserted: 0, updated: 0, unchanged: 3 }, transactions: { inserted: 0, updated: 0, unchanged: 42 } }),
    ).toBe('Everything in this file was already imported. Nothing changed.')
  })
})
