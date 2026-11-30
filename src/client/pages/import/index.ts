import { Array, Effect, Match, Option, Result, Schema } from 'effect'
import { Command, File, Submodel, Subscription, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { back, pushUrl } from 'foldkit/navigation'

import { ImportResult } from '../../../shared/api'
import { formatCurrency } from '../../../shared/format'
import * as Api from '../../api'
import { homeRouter } from '../../route'
import * as Ui from '../../ui'
import { ImportPreview, parseImportFile } from './document'
import './import.css'

/**
 * Import (`/import`), ported from the RN `app/import.tsx`: choose a file
 * (picker, or drag and drop on desktop) → preview → confirm → result.
 * Accepts the legacy `.db.json` backup (converted client-side, see
 * `legacy.ts`) and the web app's own export.
 */

// MODEL

export const ImportState = Schema.Union([
  Schema.TaggedStruct('Idle', { isDragging: Schema.Boolean }),
  Schema.TaggedStruct('Reading', {}),
  Schema.TaggedStruct('Previewing', { preview: ImportPreview }),
  Schema.TaggedStruct('Importing', { preview: ImportPreview }),
  Schema.TaggedStruct('Imported', { result: ImportResult }),
  Schema.TaggedStruct('Failed', { message: Schema.String }),
])
export type ImportState = typeof ImportState.Type

export const Model = Schema.Struct({ state: ImportState })
export type Model = typeof Model.Type

const idle = (isDragging = false): ImportState => ({ _tag: 'Idle', isDragging })

// MESSAGE

export const Message = defineMessageUnion({
  ClickedBack: {},
  CompletedNavigateBack: {},
  ChoseFiles: { files: Schema.Array(File.File) },
  EnteredDropZone: {},
  LeftDropZone: {},
  SucceededReadFile: { text: Schema.String, fileName: Schema.String, lastModified: Schema.Number },
  FailedReadFile: { error: Schema.String },
  ClickedImport: {},
  SucceededImport: { result: ImportResult },
  FailedImport: { error: Schema.String },
  ClickedChooseDifferentFile: {},
  ClickedDone: {},
  CompletedNavigateHome: {},
})
export type Message = typeof Message.Type

// COMMAND

export const NavigateBack = Command.define('NavigateBack', {
  messages: [Message.CompletedNavigateBack],
  execute: back().pipe(Effect.as(Message.CompletedNavigateBack())),
})

export const NavigateHome = Command.define('NavigateHome', {
  messages: [Message.CompletedNavigateHome],
  execute: pushUrl(homeRouter()).pipe(Effect.as(Message.CompletedNavigateHome())),
})

export const ReadFile = Command.define('ReadFile', {
  args: { file: File.File },
  messages: [Message.SucceededReadFile, Message.FailedReadFile],
  execute: ({ file }) =>
    File.readAsText(file).pipe(
      Effect.map((text) =>
        Message.SucceededReadFile({ text, fileName: File.name(file), lastModified: file.lastModified }),
      ),
      Effect.catch(() => Effect.succeed(Message.FailedReadFile({ error: 'Could not read file' }))),
    ),
})

export const ImportDocument = Command.define('ImportDocument', {
  args: { preview: ImportPreview },
  messages: [Message.SucceededImport, Message.FailedImport],
  execute: ({ preview }) =>
    Api.importData(preview.document).pipe(
      Effect.map((result) => Message.SucceededImport({ result })),
      Effect.catch((error) => Effect.succeed(Message.FailedImport({ error: error.message }))),
      Effect.provide(Api.layer),
    ),
})

// INIT

export type UpdateReturn = Update.Return<Model, Message>

/** Called by the root every time this route is entered. */
export const init = (): UpdateReturn => ({ model: { state: idle() } })

// UPDATE

const withState = (state: ImportState): Model => ({ state })

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    ClickedBack: () => ({ model, commands: [NavigateBack()] }),
    CompletedNavigateBack: () => ({ model }),
    ChoseFiles: ({ files }) =>
      Option.match(Array.head(files), {
        onNone: () => ({ model: withState(idle()) }),
        onSome: (file) => ({ model: withState({ _tag: 'Reading' }), commands: [ReadFile({ file })] }),
      }),
    EnteredDropZone: () => ({
      model: model.state._tag === 'Idle' ? withState(idle(true)) : model,
    }),
    LeftDropZone: () => ({
      model: model.state._tag === 'Idle' ? withState(idle(false)) : model,
    }),
    SucceededReadFile: (file) => ({
      model: withState(
        Result.match(parseImportFile(file), {
          onSuccess: (preview): ImportState => ({ _tag: 'Previewing', preview }),
          onFailure: (message): ImportState => ({ _tag: 'Failed', message }),
        }),
      ),
    }),
    FailedReadFile: ({ error }) => ({ model: withState({ _tag: 'Failed', message: error }) }),
    ClickedImport: () =>
      model.state._tag === 'Previewing'
        ? {
            model: withState({ _tag: 'Importing', preview: model.state.preview }),
            commands: [ImportDocument({ preview: model.state.preview })],
          }
        : { model },
    SucceededImport: ({ result }) => ({ model: withState({ _tag: 'Imported', result }) }),
    FailedImport: ({ error }) => ({ model: withState({ _tag: 'Failed', message: error }) }),
    ClickedChooseDifferentFile: () => ({ model: withState(idle()) }),
    ClickedDone: () => ({ model, commands: [NavigateHome()] }),
    CompletedNavigateHome: () => ({ model }),
  })

// SUBSCRIPTION

export const subscriptions: Subscription.Subscriptions<Model, Message> = Subscription.make<Model, Message>()(() => ({}))

// VIEW

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`

const ACCEPT = '.json,.db.json,application/json'

const filePickerLabel = (h: HtmlBuilder<Message>, config: { label: string; isPrimary: boolean }): Html =>
  h.label(
    [
      h.Class(
        config.isPrimary
          ? 'ui-glass ui-pressable ui-pill ui-pill--primary import-picker'
          : 'ui-glass ui-pressable ui-pill ui-pill--full import-picker',
      ),
    ],
    [
      h.input([
        h.Type('file'),
        h.Accept(ACCEPT),
        h.Class('import-file-input'),
        h.OnFileChange((files) => Message.ChoseFiles({ files })),
      ]),
      ...(config.isPrimary ? [Ui.icon(h, 'squareAndArrowDown', 20)] : []),
      h.span([h.Class('import-picker-label')], [config.label]),
    ],
  )

const idleView = (isDragging: boolean, h: HtmlBuilder<Message>): Html =>
  h.div(
    [
      h.Class(isDragging ? 'import-drop import-drop--active' : 'import-drop'),
      h.OnDragEnter(Message.EnteredDropZone()),
      h.OnDragLeave(Message.LeftDropZone()),
      h.AllowDrop(),
      h.OnDropFiles((files) => Message.ChoseFiles({ files })),
    ],
    [
      h.div([h.Class('import-hero-icon import-hero-icon--blue')], [Ui.icon(h, 'squareAndArrowDown', 56)]),
      h.h2([h.Class('ui-text-title2 import-heading')], ['Import from Grow']),
      h.p(
        [h.Class('ui-text-body ui-text-secondary import-copy')],
        ['Select a backup file (.db.json) from the previous version of the app, or a Grow export, to import your accounts and transactions.'],
      ),
      filePickerLabel(h, { label: 'Select File', isPrimary: true }),
      h.p([h.Class('ui-text-footnote ui-text-secondary import-drop-hint')], [isDragging ? 'Drop to read the file' : 'or drop a file here']),
    ],
  )

const busyView = (label: string, h: HtmlBuilder<Message>): Html =>
  h.div([h.Class('ui-center'), h.AriaLive('polite')], [Ui.spinner(h), h.p([h.Class('ui-text-body ui-text-secondary import-copy')], [label])])

/** SF Symbols `checkmark.circle.fill` look-alike. */
const checkBadge = (h: HtmlBuilder<Message>, size: 'Regular' | 'Large'): Html =>
  h.div(
    [h.Class(size === 'Large' ? 'import-check-badge import-check-badge--large' : 'import-check-badge')],
    [Ui.icon(h, 'checkmark', size === 'Large' ? 34 : 26)],
  )

const statRow = (h: HtmlBuilder<Message>, label: string, value: string): Html =>
  h.div(
    [h.Class('import-stat')],
    [h.span([h.Class('ui-text-body ui-text-secondary')], [label]), h.span([h.Class('ui-text-headline ui-tabular')], [value])],
  )

const previewAccountView = (account: ImportPreview['accounts'][number], h: HtmlBuilder<Message>): Html =>
  h.keyed('div')(
    account.id,
    [h.Class('ui-glass ui-glass-card import-account')],
    [
      h.div(
        [h.Class('import-account-text')],
        [
          h.span([h.Class('ui-text-headline import-account-name')], [account.name]),
          h.span(
            [h.Class('ui-text-footnote ui-text-secondary ui-tabular')],
            [
              [
                ...(account.goalEnabled ? [`Goal: ${formatCurrency(account.targetCents)}`] : []),
                plural(account.transactionCount, 'transaction'),
                ...(account.isArchived ? ['Archived'] : []),
              ].join(' · '),
            ],
          ),
        ],
      ),
      h.span([h.Class('ui-text-body ui-text-secondary ui-tabular')], [formatCurrency(account.balanceCents)]),
    ],
  )

const previewView = (preview: ImportPreview, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class('import-preview')],
    [
      h.div(
        [h.Class('import-preview-head')],
        [
          checkBadge(h, 'Regular'),
          h.h2([h.Class('ui-text-title3 import-heading')], ['Ready to Import']),
          h.p(
            [h.Class('ui-text-footnote ui-text-secondary import-file-name')],
            [`${preview.fileName} · ${preview.source === 'Legacy' ? 'Grow backup' : 'Grow export'}`],
          ),
        ],
      ),
      h.div([h.Class('ui-glass ui-glass-card import-stats')], [
        statRow(h, 'Accounts', String(preview.accountCount)),
        statRow(h, 'Transactions', String(preview.transactionCount)),
      ]),
      h.section(
        [h.Class('import-section'), h.AriaLabel('Accounts to import')],
        [
          h.div([h.Class('import-section-label')], [Ui.sectionLabel(h, 'Accounts to import')]),
          ...preview.accounts.map((account) => previewAccountView(account, h)),
        ],
      ),
      h.p(
        [h.Class('ui-text-footnote ui-text-secondary import-note')],
        ['Importing the same file again won’t create duplicates.'],
      ),
      h.div(
        [h.Class('import-actions')],
        [
          Ui.pillButton(h, {
            onClick: Message.ClickedImport(),
            label: `Import ${plural(preview.accountCount, 'Account')}`,
            tone: 'Primary',
            isFullWidth: true,
          }),
          Ui.pillButton(h, { onClick: Message.ClickedChooseDifferentFile(), label: 'Select Different File', isFullWidth: true }),
        ],
      ),
    ],
  )

/** "Successfully imported 3 accounts and 42 transactions." with updated/unchanged detail. */
export const importResultSummary = (result: ImportResult): string => {
  const accounts = result.accounts.inserted + result.accounts.updated
  const transactions = result.transactions.inserted + result.transactions.updated
  if (accounts === 0 && transactions === 0) {
    return 'Everything in this file was already imported. Nothing changed.'
  }
  return `Successfully imported ${plural(accounts, 'account')} and ${plural(transactions, 'transaction')}.`
}

const resultView = (result: ImportResult, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class('ui-center'), h.Role('status')],
    [
      checkBadge(h, 'Large'),
      h.h2([h.Class('ui-text-title2 import-heading')], ['Import Complete!']),
      h.p([h.Class('ui-text-body ui-text-secondary import-copy')], [importResultSummary(result)]),
      h.div([h.Class('ui-glass ui-glass-card import-stats import-result-stats')], [
        h.div(
          [h.Class('import-result-grid')],
          [
            h.span([], []),
            h.span([h.Class('ui-text-footnote ui-text-secondary')], ['Accounts']),
            h.span([h.Class('ui-text-footnote ui-text-secondary')], ['Transactions']),
            ...(['inserted', 'updated', 'unchanged'] as const).flatMap((key) => [
              h.span([h.Class('ui-text-body ui-text-secondary')], [key === 'inserted' ? 'New' : key === 'updated' ? 'Updated' : 'Unchanged']),
              h.span([h.Class('ui-text-headline ui-tabular')], [String(result.accounts[key])]),
              h.span([h.Class('ui-text-headline ui-tabular')], [String(result.transactions[key])]),
            ]),
          ],
        ),
      ]),
      h.div([h.Class('import-result-actions')], [
        Ui.pillButton(h, { onClick: Message.ClickedDone(), label: 'Done', tone: 'Primary', isFullWidth: true }),
      ]),
    ],
  )

const failedView = (message: string, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class('ui-center'), h.Role('alert')],
    [
      h.div([h.Class('import-hero-icon import-hero-icon--red')], [Ui.icon(h, 'exclamationmark', 56)]),
      h.h2([h.Class('ui-text-title2 import-heading')], ['Import Failed']),
      h.p([h.Class('ui-text-body ui-text-secondary import-copy')], [message]),
      Ui.pillButton(h, { onClick: Message.ClickedChooseDifferentFile(), label: 'Try Again' }),
    ],
  )

export const view = Submodel.defineView<Model, Message>((model, h): Html => {
  const content = Match.value(model.state).pipe(
    Match.tagsExhaustive({
      Idle: ({ isDragging }) => idleView(isDragging, h),
      Reading: () => busyView('Reading file…', h),
      Previewing: ({ preview }) => previewView(preview, h),
      Importing: () => busyView('Importing data…', h),
      Imported: ({ result }) => resultView(result, h),
      Failed: ({ message }) => failedView(message, h),
    }),
  )
  return Ui.page(h, {
    header: Ui.navBar(h, {
      title: 'Import Backup',
      leading: [Ui.iconButton(h, { onClick: Message.ClickedBack(), icon: 'xmark', label: 'Close' })],
    }),
    content: [content],
  })
})
