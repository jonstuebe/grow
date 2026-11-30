import clsx from 'clsx'
import { Effect, Option, Queue, Stream } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { back, replaceUrl } from 'foldkit/navigation'

import * as Ui from '../../ui'

import './amount-entry.css'

/**
 * Pieces shared by the three money-movement pages (deposit, withdraw,
 * transfer), which are the same screen shape in the RN app: ✕ / ✓ nav buttons,
 * a big "AMOUNT" display, an account card, and the numeric keypad pinned to the
 * bottom. Classes here are prefixed `money-` because all three pages use them.
 */

// KEYBOARD

/** What a physical key press means on an amount-entry page. */
export type KeyboardIntent =
  | { readonly _tag: 'Key'; readonly key: Ui.KeypadKey }
  | { readonly _tag: 'Submit' }
  | { readonly _tag: 'Cancel' }

const isEditableTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')

/** Pure mapping from a `KeyboardEvent.key` to an intent (tested). */
export const keyboardIntentFromKey = (key: string): Option.Option<KeyboardIntent> => {
  if (key === 'Enter') {
    return Option.some({ _tag: 'Submit' })
  }
  if (key === 'Escape') {
    return Option.some({ _tag: 'Cancel' })
  }
  return Option.map(Ui.keypadKeyFromKeyboard(key), (keypadKey) => ({ _tag: 'Key' as const, key: keypadKey }))
}

/**
 * Document keydowns as intents: digits, `.`/`,`, Backspace/Delete, Enter,
 * Escape. Ignores modified keys (so ⌘1 etc. keep working) and typing in form
 * fields. Handled keys get `preventDefault()` synchronously, inside the
 * listener (a `Stream.map` runs too late), so Enter on a focused keypad button
 * submits instead of also "clicking" that key.
 */
export const keyboardIntents: Stream.Stream<KeyboardIntent> = Stream.callback<KeyboardIntent>((queue) => {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || isEditableTarget(event.target)) {
      return
    }
    Option.match(keyboardIntentFromKey(event.key), {
      onNone: () => undefined,
      onSome: (intent) => {
        event.preventDefault()
        Queue.offerUnsafe(queue, intent)
      },
    })
  }
  return Effect.acquireRelease(
    Effect.sync(() => document.addEventListener('keydown', onKeyDown)),
    () => Effect.sync(() => document.removeEventListener('keydown', onKeyDown)),
  )
})

// NAVIGATION

/**
 * Close the screen like the RN modal's `router.back()`: go back in history so
 * the previous page re-inits with fresh balances. If this page was opened
 * directly (no in-app history), replace it with `fallbackUrl` instead.
 */
export const navigateBackOr = (fallbackUrl: string): Effect.Effect<void> =>
  Effect.suspend(() => (globalThis.history.length > 1 ? back() : replaceUrl(fallbackUrl)))

// VIEW

/** ✕ (close) and ✓ (submit) nav bar, like the RN modal screens. */
export const navBar = <Message>(
  h: HtmlBuilder<Message>,
  config: { title: string; onClose: Message; onSubmit: Message; isSubmitEnabled: boolean; isSaving: boolean },
): Html =>
  h.div(
    [h.Class('money-nav')],
    [
      Ui.navBar(h, {
        leading: [Ui.iconButton(h, { onClick: config.onClose, icon: 'xmark', label: 'Cancel' })],
        trailing: [
          Ui.iconButton(h, {
            onClick: config.onSubmit,
            icon: 'checkmark',
            label: config.isSaving ? 'Saving…' : config.title,
            tone: 'Primary',
            isDisabled: !config.isSubmitEnabled,
          }),
        ],
      }),
    ],
  )

export type BalanceTone = 'Blue' | 'Red'

/** Account summary card ("DEPOSIT TO" + name / balance, optional NEW BALANCE). */
export const accountCard = <Message>(
  h: HtmlBuilder<Message>,
  config: {
    name: string
    subtitle: string
    maybeNewBalance: Option.Option<{ readonly value: string; readonly tone: BalanceTone }>
  },
): Html =>
  h.div(
    [h.Class('money-account-card')],
    [accountCardText(h, config.name, config.subtitle), ...newBalanceView(h, config.maybeNewBalance)],
  )

export const accountCardText = <Message>(h: HtmlBuilder<Message>, name: string, subtitle: string): Html =>
  h.div(
    [h.Class('money-account-text')],
    [
      h.span([h.Class('money-account-name')], [name]),
      h.span([h.Class('money-account-subtitle ui-tabular')], [subtitle]),
    ],
  )

const newBalanceView = <Message>(
  h: HtmlBuilder<Message>,
  maybeNewBalance: Option.Option<{ readonly value: string; readonly tone: BalanceTone }>,
): ReadonlyArray<Html> =>
  Option.match(maybeNewBalance, {
    onNone: () => [],
    onSome: ({ value, tone }) => [
      h.div(
        [h.Class('money-new-balance')],
        [
          Ui.sectionLabel(h, 'New Balance'),
          h.span(
            [h.Class(clsx('money-new-balance-value ui-tabular', { 'money-new-balance-value--red': tone === 'Red' }))],
            [value],
          ),
        ],
      ),
    ],
  })

/** Labeled section ("DEPOSIT TO", "FROM"). */
export const labeledSection = <Message>(
  h: HtmlBuilder<Message>,
  label: string,
  children: ReadonlyArray<Html>,
): Html => h.div([h.Class('money-section')], [Ui.sectionLabel(h, label), ...children])

/**
 * Page body: the amount + account content at the top, keypad pinned to the
 * bottom (the RN screens use `justifyContent: "space-between"`).
 */
export const body = <Message>(
  h: HtmlBuilder<Message>,
  config: { top: ReadonlyArray<Html>; onKey: (key: Ui.KeypadKey) => Message },
): Html =>
  h.div(
    [h.Class('money-body')],
    [h.div([h.Class('money-top')], config.top), h.div([h.Class('money-keypad')], [Ui.numericKeypad(h, { onKey: config.onKey })])],
  )
