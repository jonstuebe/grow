import clsx from 'clsx'
import { Effect, Option, Stream } from 'effect'
import * as Dom from 'foldkit/dom'
import type { Html, HtmlBuilder } from 'foldkit/html'

/**
 * iOS alert and action sheet on the glass material (RN `Alert.alert` and
 * `ActionSheetIOS`), shared by every page so they all look and behave the same:
 *
 * - Render with {@link withDialog}: it puts the dialog over the page and makes
 *   the page `inert` while one is open, so Tab stays inside the dialog.
 * - Clicking the backdrop dismisses (the alert's `onDismiss`, the sheet's Cancel).
 * - Escape dismisses: add {@link escapeKeyStream} to the page's subscriptions
 *   while a dialog is open.
 * - Focus moves to the Cancel button when it opens: run {@link focusDialog}
 *   from a Command when the dialog opens.
 */

export type DialogActionStyle = 'Cancel' | 'Default' | 'Destructive'

export type DialogAction<Message> = {
  label: string
  style: DialogActionStyle
  onClick: Message
  isDisabled?: boolean
}

const actionClass = (style: DialogActionStyle, base: string): string =>
  clsx('ui-pressable', base, {
    [`${base}--cancel`]: style === 'Cancel',
    [`${base}--destructive`]: style === 'Destructive',
  })

const actionButton = <Message>(h: HtmlBuilder<Message>, action: DialogAction<Message>, base: string): Html =>
  h.button(
    [
      h.Type('button'),
      h.Class(actionClass(action.style, base)),
      h.Disabled(action.isDisabled ?? false),
      h.OnClick(action.onClick),
    ],
    [action.label],
  )

const backdrop = <Message>(h: HtmlBuilder<Message>, onDismiss: Message): Html =>
  h.div([h.Class('ui-dialog-backdrop'), h.AriaHidden(true), h.OnClick(onDismiss)], [])

/**
 * Centered iOS alert: title, message, an optional error line, and side-by-side
 * (2) or stacked (3+) capsule buttons.
 */
export const alertDialog = <Message>(
  h: HtmlBuilder<Message>,
  config: {
    id: string
    title: string
    message: string
    actions: ReadonlyArray<DialogAction<Message>>
    onDismiss: Message
    maybeError?: Option.Option<string>
  },
): Html =>
  h.div(
    [h.Class('ui-dialog-layer ui-dialog-layer--center')],
    [
      backdrop(h, config.onDismiss),
      h.div(
        [
          h.Class('ui-glass ui-glass--strong ui-alert'),
          h.Role('alertdialog'),
          h.AriaModal(true),
          h.AriaLabelledBy(`${config.id}-title`),
          h.AriaDescribedBy(`${config.id}-message`),
        ],
        [
          h.h2([h.Id(`${config.id}-title`), h.Class('ui-alert-title')], [config.title]),
          h.p([h.Id(`${config.id}-message`), h.Class('ui-alert-message')], [config.message]),
          ...maybeView(config.maybeError ?? Option.none(), (error) =>
            h.p([h.Class('ui-alert-error'), h.Role('alert')], [error]),
          ),
          h.div(
            [h.Class(clsx('ui-alert-actions', { 'ui-alert-actions--stacked': config.actions.length > 2 }))],
            config.actions.map((action) => actionButton(h, action, 'ui-alert-action')),
          ),
        ],
      ),
    ],
  )

/** Bottom iOS action sheet: a glass group of actions and a separate Cancel. */
export const actionSheet = <Message>(
  h: HtmlBuilder<Message>,
  config: {
    id: string
    title: string
    message: string
    actions: ReadonlyArray<DialogAction<Message>>
    cancel: DialogAction<Message>
  },
): Html =>
  h.div(
    [h.Class('ui-dialog-layer ui-dialog-layer--bottom')],
    [
      backdrop(h, config.cancel.onClick),
      h.div(
        [
          h.Class('ui-sheet'),
          h.Role('dialog'),
          h.AriaModal(true),
          h.AriaLabelledBy(`${config.id}-title`),
          h.AriaDescribedBy(`${config.id}-message`),
        ],
        [
          h.div(
            [h.Class('ui-glass ui-glass--strong ui-sheet-group')],
            [
              h.div(
                [h.Class('ui-sheet-header')],
                [
                  h.h2([h.Id(`${config.id}-title`), h.Class('ui-sheet-title')], [config.title]),
                  h.p([h.Id(`${config.id}-message`), h.Class('ui-sheet-message')], [config.message]),
                ],
              ),
              ...config.actions.map((action) => actionButton(h, action, 'ui-sheet-action')),
            ],
          ),
          h.div(
            [h.Class('ui-glass ui-glass--strong ui-sheet-group')],
            [actionButton(h, { ...config.cancel, style: 'Cancel' }, 'ui-sheet-action')],
          ),
        ],
      ),
    ],
  )

/** Discard-changes alert copy from RN `useUnsavedChangesWarning`. */
export const discardChangesAlert = <Message>(
  h: HtmlBuilder<Message>,
  config: { id: string; onKeepEditing: Message; onDiscard: Message },
): Html =>
  alertDialog(h, {
    id: config.id,
    title: 'Discard changes?',
    message: 'You have unsaved changes. Are you sure you want to discard them?',
    actions: [
      { label: "Don't leave", style: 'Cancel', onClick: config.onKeepEditing },
      { label: 'Discard', style: 'Destructive', onClick: config.onDiscard },
    ],
    onDismiss: config.onKeepEditing,
  })

/**
 * The page with its dialog (if any) on top. While a dialog is open the page is
 * `inert`, so it can't be clicked, focused or read by a screen reader.
 */
export const withDialog = <Message>(
  h: HtmlBuilder<Message>,
  config: { className?: string; page: Html; maybeDialog: Option.Option<Html> },
): Html => {
  const isOpen = Option.isSome(config.maybeDialog)
  return h.div(
    [h.Class(clsx('ui-dialog-host', config.className))],
    [
      h.div([h.Class('ui-dialog-host-page'), ...(isOpen ? [h.Inert(true)] : [])], [config.page]),
      ...Option.toArray(config.maybeDialog),
    ],
  )
}

export const maybeView = <A>(maybe: Option.Option<A>, f: (value: A) => Html): ReadonlyArray<Html> =>
  Option.match(maybe, { onNone: () => [], onSome: (value) => [f(value)] })

// EFFECTS AND STREAMS (for page commands and subscriptions)

/** Moves keyboard focus to the open dialog's Cancel button. Never fails. */
export const focusDialog: Effect.Effect<void> = Dom.focus('.ui-alert-action--cancel, .ui-sheet-action--cancel').pipe(
  Effect.ignore,
)

/** Emits `message` whenever Escape is pressed. Run it only while a dialog is open. */
export const escapeKeyStream = <Message>(message: Message): Stream.Stream<Message> =>
  Stream.fromEventListener<KeyboardEvent>(document, 'keydown').pipe(
    Stream.filter((event) => event.key === 'Escape'),
    Stream.map(() => message),
  )

/**
 * The web half of RN `useUnsavedChangesWarning`: while it runs, reloading or
 * closing the tab asks the browser's "Leave site?" question. Emits nothing.
 * In-app navigation is guarded by the page itself (the discard alert).
 */
export const beforeUnloadStream = <Message>(): Stream.Stream<Message> =>
  Stream.callback<Message>(() =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const handler = (event: BeforeUnloadEvent): void => {
          event.preventDefault()
          event.returnValue = ''
        }
        globalThis.addEventListener('beforeunload', handler)
        return handler
      }),
      (handler) => Effect.sync(() => globalThis.removeEventListener('beforeunload', handler)),
    ),
  )
