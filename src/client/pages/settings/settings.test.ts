import { describe, expect, it } from 'vitest'

import { Message, exportFileName, init, update } from '.'

describe('settings', () => {
  it('fetches who is signed in on every visit', () => {
    const start = init()
    expect(start.model.email._tag).toBe('Loading')
    expect(start.model.exportState._tag).toBe('Idle')
    expect(start.commands ?? []).toHaveLength(1)
    const loaded = update(start.model, Message.SucceededFetchMe({ email: 'owner@grow.local' }))
    expect(loaded.model.email).toEqual({ _tag: 'Success', data: 'owner@grow.local' })
    expect(update(start.model, Message.FailedFetchMe({ error: 'Unauthorized' })).model.email._tag).toBe('Failure')
  })

  it('exports once at a time and reports the result', () => {
    const { model } = init()
    const exporting = update(model, Message.ClickedExport())
    expect(exporting.model.exportState._tag).toBe('Exporting')
    expect(exporting.commands ?? []).toHaveLength(1)
    expect(update(exporting.model, Message.ClickedExport()).commands ?? []).toHaveLength(0)

    const exported = update(
      exporting.model,
      Message.SucceededExport({ fileName: 'grow-export-2026-11-30.json', accountCount: 3, transactionCount: 42 }),
    )
    expect(exported.model.exportState).toEqual({
      _tag: 'Exported',
      fileName: 'grow-export-2026-11-30.json',
      accountCount: 3,
      transactionCount: 42,
    })
    expect(update(exporting.model, Message.FailedExport({ error: 'Could not reach the server' })).model.exportState).toEqual({
      _tag: 'Failed',
      error: 'Could not reach the server',
    })
    // Exporting again after a result is allowed.
    expect(update(exported.model, Message.ClickedExport()).commands ?? []).toHaveLength(1)
  })

  it('names the file grow-export-YYYY-MM-DD.json in local time', () => {
    expect(exportFileName(new Date(2026, 0, 5, 23, 59))).toBe('grow-export-2026-01-05.json')
    expect(exportFileName(new Date(2026, 10, 30, 0, 1))).toBe('grow-export-2026-11-30.json')
  })
})
