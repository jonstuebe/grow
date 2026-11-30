import { Effect, Match, Option, Schema } from 'effect'
import { AsyncData, Command, Submodel, Subscription, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { back } from 'foldkit/navigation'

import type { ExportDocument } from '../../../shared/api'
import * as Api from '../../api'
import { archivedRouter, importRouter } from '../../route'
import * as Ui from '../../ui'
import './settings.css'

/**
 * Settings (`/settings`): who you're signed in as, export (download a
 * `grow-export-YYYY-MM-DD.json`), and links to Import and Archived. The RN app
 * had no settings screen; this groups the web-only bits in an iOS inset list.
 */

// MODEL

export const MeAsyncData = AsyncData.Schema(Schema.String, Schema.String)

export const ExportState = Schema.Union([
  Schema.TaggedStruct('Idle', {}),
  Schema.TaggedStruct('Exporting', {}),
  Schema.TaggedStruct('Exported', { fileName: Schema.String, accountCount: Schema.Int, transactionCount: Schema.Int }),
  Schema.TaggedStruct('Failed', { error: Schema.String }),
])
export type ExportState = typeof ExportState.Type

export const Model = Schema.Struct({
  email: MeAsyncData.schema,
  exportState: ExportState,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  ClickedBack: {},
  CompletedNavigateBack: {},
  SucceededFetchMe: { email: Schema.String },
  FailedFetchMe: { error: Schema.String },
  ClickedExport: {},
  SucceededExport: { fileName: Schema.String, accountCount: Schema.Int, transactionCount: Schema.Int },
  FailedExport: { error: Schema.String },
})
export type Message = typeof Message.Type

// COMMAND

export const NavigateBack = Command.define('NavigateBack', {
  messages: [Message.CompletedNavigateBack],
  execute: back().pipe(Effect.as(Message.CompletedNavigateBack())),
})

export const FetchMe = Command.define('FetchMe', {
  messages: [Message.SucceededFetchMe, Message.FailedFetchMe],
  execute: Api.getMe.pipe(
    Effect.map(({ email }) => Message.SucceededFetchMe({ email })),
    Effect.catch((error) => Effect.succeed(Message.FailedFetchMe({ error: error.message }))),
    Effect.provide(Api.layer),
  ),
})

const pad = (value: number): string => String(value).padStart(2, '0')

/** `grow-export-2026-11-30.json`, using the person's local date. */
export const exportFileName = (date: Date): string =>
  `grow-export-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.json`

/** Saves `document` as a JSON file via a temporary `<a download>`. */
const downloadDocument = (document: ExportDocument, fileName: string): Effect.Effect<void> =>
  Effect.sync(() => {
    const blob = new Blob([JSON.stringify(document, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = globalThis.document.createElement('a')
    link.href = url
    link.download = fileName
    link.style.display = 'none'
    globalThis.document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })

export const ExportData = Command.define('ExportData', {
  messages: [Message.SucceededExport, Message.FailedExport],
  execute: Api.exportData.pipe(
    Effect.flatMap((document) => {
      const fileName = exportFileName(new Date(document.exportedAt))
      return downloadDocument(document, fileName).pipe(
        Effect.as(
          Message.SucceededExport({
            fileName,
            accountCount: document.accounts.length,
            transactionCount: document.transactions.length,
          }),
        ),
      )
    }),
    Effect.catch((error) => Effect.succeed(Message.FailedExport({ error: error.message }))),
    Effect.provide(Api.layer),
  ),
})

// INIT

export type UpdateReturn = Update.Return<Model, Message>

/** Called by the root every time this route is entered. */
export const init = (): UpdateReturn => ({
  model: { email: MeAsyncData.Loading(), exportState: { _tag: 'Idle' } },
  commands: [FetchMe()],
})

// UPDATE

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    ClickedBack: () => ({ model, commands: [NavigateBack()] }),
    CompletedNavigateBack: () => ({ model }),
    SucceededFetchMe: ({ email }) => ({ model: { ...model, email: MeAsyncData.Success({ data: email }) } }),
    FailedFetchMe: ({ error }) => ({ model: { ...model, email: MeAsyncData.Failure({ error }) } }),
    ClickedExport: () =>
      model.exportState._tag === 'Exporting'
        ? { model }
        : { model: { ...model, exportState: { _tag: 'Exporting' } }, commands: [ExportData()] },
    SucceededExport: ({ fileName, accountCount, transactionCount }) => ({
      model: { ...model, exportState: { _tag: 'Exported', fileName, accountCount, transactionCount } },
    }),
    FailedExport: ({ error }) => ({ model: { ...model, exportState: { _tag: 'Failed', error } } }),
  })

// SUBSCRIPTION

export const subscriptions: Subscription.Subscriptions<Model, Message> = Subscription.make<Model, Message>()(() => ({}))

// VIEW

/** Person glyph (not in the shared icon set). */
const personIcon = (h: HtmlBuilder<Message>): Html =>
  h.svg(
    [
      h.Class('ui-icon'),
      h.ViewBox('0 0 24 24'),
      h.Attribute('width', '18'),
      h.Attribute('height', '18'),
      h.Fill('none'),
      h.Stroke('currentColor'),
      h.StrokeWidth('2.1'),
      h.StrokeLinecap('round'),
      h.StrokeLinejoin('round'),
      h.AriaHidden(true),
    ],
    [h.path([h.D('M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z')]), h.path([h.D('M4.5 20.5c.8-3.6 3.9-6 7.5-6s6.7 2.4 7.5 6')])],
  )

type RowConfig = {
  icon: Ui.IconName | 'person'
  tint: 'blue' | 'green' | 'gray'
  label: string
  detail?: Html | undefined
}

const rowContent = (h: HtmlBuilder<Message>, config: RowConfig, trailing: ReadonlyArray<Html>): ReadonlyArray<Html> => [
  h.span([h.Class(`settings-row-icon settings-row-icon--${config.tint}`)], [config.icon === 'person' ? personIcon(h) : Ui.icon(h, config.icon, 18)]),
  h.span(
    [h.Class('settings-row-text')],
    [h.span([h.Class('ui-text-body')], [config.label]), ...(config.detail === undefined ? [] : [config.detail])],
  ),
  ...trailing,
]

const chevron = (h: HtmlBuilder<Message>): Html => h.span([h.Class('settings-row-chevron')], [Ui.icon(h, 'chevronRight', 16)])

const linkRow = (h: HtmlBuilder<Message>, href: string, config: RowConfig): Html =>
  h.a([h.Href(href), h.Class('settings-row ui-pressable')], rowContent(h, config, [chevron(h)]))

const exportDetail = (state: ExportState, h: HtmlBuilder<Message>): Option.Option<Html> =>
  Match.value(state).pipe(
    Match.tagsExhaustive({
      Idle: () => Option.none<Html>(),
      Exporting: () => Option.some(h.span([h.Class('ui-text-footnote ui-text-secondary')], ['Preparing your file…'])),
      Exported: ({ fileName, accountCount, transactionCount }) =>
        Option.some(
          h.span(
            [h.Class('ui-text-footnote ui-text-secondary'), h.Role('status')],
            [`Saved ${fileName} · ${accountCount} accounts, ${transactionCount} transactions`],
          ),
        ),
      Failed: ({ error }) => Option.some(h.span([h.Class('ui-text-footnote ui-text-danger'), h.Role('alert')], [error])),
    }),
  )

const exportRow = (state: ExportState, h: HtmlBuilder<Message>): Html => {
  const isExporting = state._tag === 'Exporting'
  return h.button(
    [
      h.Type('button'),
      h.Class('settings-row ui-pressable'),
      h.Disabled(isExporting),
      h.AriaBusy(isExporting),
      h.OnClick(Message.ClickedExport()),
    ],
    rowContent(
      h,
      { icon: 'squareAndArrowUp', tint: 'blue', label: 'Export Data', detail: Option.getOrUndefined(exportDetail(state, h)) },
      [isExporting ? h.span([h.Class('settings-row-spinner')], [Ui.spinner(h)]) : chevron(h)],
    ),
  )
}

const group = (h: HtmlBuilder<Message>, label: string, rows: ReadonlyArray<Html>, footer?: string): Html =>
  h.section(
    [h.Class('settings-group'), h.AriaLabel(label)],
    [
      h.div([h.Class('settings-group-label')], [Ui.sectionLabel(h, label)]),
      h.div([h.Class('ui-glass settings-list')], rows),
      ...(footer === undefined ? [] : [h.p([h.Class('ui-text-footnote ui-text-secondary settings-footer')], [footer])]),
    ],
  )

const accountRow = (model: Model, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class('settings-row settings-row--static')],
    rowContent(
      h,
      {
        icon: 'person',
        tint: 'gray',
        label: 'Signed in as',
        detail: AsyncData.match(model.email, {
          onIdle: () => h.span([h.Class('ui-text-footnote ui-text-secondary')], ['…']),
          onLoading: () => h.span([h.Class('ui-text-footnote ui-text-secondary')], ['…']),
          onRefreshing: (email) => h.span([h.Class('ui-text-footnote ui-text-secondary settings-email')], [email]),
          onFailure: (error) => h.span([h.Class('ui-text-footnote ui-text-danger')], [error]),
          onStale: ({ data }) => h.span([h.Class('ui-text-footnote ui-text-secondary settings-email')], [data]),
          onSuccess: (email) => h.span([h.Class('ui-text-footnote ui-text-secondary settings-email')], [email]),
        }),
      },
      [],
    ),
  )

export const view = Submodel.defineView<Model, Message>((model, h): Html =>
  Ui.page(h, {
    header: Ui.largeTitleHeader(h, {
      title: 'Settings',
      leading: [Ui.iconButton(h, { onClick: Message.ClickedBack(), icon: 'chevronLeft', label: 'Back' })],
    }),
    content: [
      group(h, 'Account', [accountRow(model, h)]),
      group(
        h,
        'Data',
        [
          exportRow(model.exportState, h),
          linkRow(h, importRouter(), { icon: 'squareAndArrowDown', tint: 'green', label: 'Import Backup' }),
          linkRow(h, archivedRouter(), { icon: 'archivebox', tint: 'gray', label: 'Archived' }),
        ],
        'Exports include every account and transaction. Import a Grow export or a backup from the previous app.',
      ),
    ],
  }),
)
