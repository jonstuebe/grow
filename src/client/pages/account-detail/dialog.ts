import clsx from 'clsx'
import { Effect, Option, Stream } from 'effect'
import * as Dom from 'foldkit/dom'
import type { Html, HtmlBuilder } from 'foldkit/html'

import './dialog.css'

/**
 * iOS alert and action sheet built from the glass material, shared by the
 * account pages (`/new`, `/accounts/:id`, `/archived`). Ported from the RN
 * `Alert.alert` calls. Render them as the last child of the page; while one
 * is open, add {@link escapeKeyStream} to the page's subscriptions so Escape
 * dismisses it, and {@link beforeUnloadStream} for unsaved-changes guards.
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
  h.div([h.Class('account-detail-dialog-backdrop'), h.AriaHidden(true), h.OnClick(onDismiss)], [])

/** Centered iOS alert: title, message, and side-by-side (2) or stacked (3+) pill buttons. */
export const alertDialog = <Message>(
  h: HtmlBuilder<Message>,
  config: {
    id: string
    title: string
    message: string
    actions: ReadonlyArray<DialogAction<Message>>
    onDismiss: Message
  },
): Html =>
  h.div(
    [h.Class('account-detail-dialog-layer account-detail-dialog-layer--center')],
    [
      backdrop(h, config.onDismiss),
      h.div(
        [
          h.Class('ui-glass ui-glass--strong account-detail-alert'),
          h.Role('alertdialog'),
          h.AriaModal(true),
          h.AriaLabelledBy(`${config.id}-title`),
          h.AriaDescribedBy(`${config.id}-message`),
        ],
        [
          h.h2([h.Id(`${config.id}-title`), h.Class('account-detail-alert-title')], [config.title]),
          h.p([h.Id(`${config.id}-message`), h.Class('account-detail-alert-message')], [config.message]),
          h.div(
            [
              h.Class(
                clsx('account-detail-alert-actions', {
                  'account-detail-alert-actions--stacked': config.actions.length > 2,
                }),
              ),
            ],
            config.actions.map((action) => actionButton(h, action, 'account-detail-alert-action')),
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
    [h.Class('account-detail-dialog-layer account-detail-dialog-layer--bottom')],
    [
      backdrop(h, config.cancel.onClick),
      h.div(
        [
          h.Class('account-detail-sheet'),
          h.Role('dialog'),
          h.AriaModal(true),
          h.AriaLabelledBy(`${config.id}-title`),
          h.AriaDescribedBy(`${config.id}-message`),
        ],
        [
          h.div(
            [h.Class('ui-glass ui-glass--strong account-detail-sheet-group')],
            [
              h.div(
                [h.Class('account-detail-sheet-header')],
                [
                  h.h2([h.Id(`${config.id}-title`), h.Class('account-detail-sheet-title')], [config.title]),
                  h.p([h.Id(`${config.id}-message`), h.Class('account-detail-sheet-message')], [config.message]),
                ],
              ),
              ...config.actions.map((action) => actionButton(h, action, 'account-detail-sheet-action')),
            ],
          ),
          h.div(
            [h.Class('ui-glass ui-glass--strong account-detail-sheet-group')],
            [actionButton(h, { ...config.cancel, style: 'Cancel' }, 'account-detail-sheet-action')],
          ),
        ],
      ),
    ],
  )

// STREAMS (for page subscriptions)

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

export const maybeView = <A>(maybe: Option.Option<A>, f: (value: A) => Html): ReadonlyArray<Html> =>
  Option.match(maybe, { onNone: () => [], onSome: (value) => [f(value)] })

/** Moves keyboard focus to the open dialog's Cancel button. Never fails. */
export const focusCancel: Effect.Effect<void> = Dom.focus(
  '.account-detail-alert-action--cancel, .account-detail-sheet-action--cancel',
).pipe(Effect.ignore)
