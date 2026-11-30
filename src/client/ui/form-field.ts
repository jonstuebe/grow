import { Option } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'

import { icon } from './icons'

/**
 * iOS grouped form rows on glass (RN `components/form-field.tsx`): a label on
 * the left and a right-aligned input (with a clear button) or a switch.
 * Errors render under the row with `role="alert"`.
 */

const errorId = (id: string): string => `${id}-error`

/** A red footnote error line (under a field, or for a whole form). */
export const fieldError = <Message>(h: HtmlBuilder<Message>, config: { id?: string; message: string }): Html =>
  h.p(
    [...(config.id === undefined ? [] : [h.Id(config.id)]), h.Class('ui-field-error'), h.Role('alert')],
    [config.message],
  )

/**
 * A label + right-aligned text input row with a clear button. With
 * `isAmount`, a `$` addon and the decimal keyboard; pass `onFocus` / `onBlur`
 * to swap between the raw and grouped text (`12000` ⇄ `12,000`).
 */
export const textRow = <Message>(
  h: HtmlBuilder<Message>,
  config: {
    id: string
    label: string
    value: string
    placeholder: string
    onInput: (value: string) => Message
    onClear: Message
    maybeError: Option.Option<string>
    isAmount?: boolean
    isDisabled?: boolean
    onFocus?: Message
    onBlur?: Message
  },
): Html => {
  const isAmount = config.isAmount ?? false
  const isDisabled = config.isDisabled ?? false
  const hasError = Option.isSome(config.maybeError)
  return h.div(
    [h.Class('ui-field')],
    [
      h.div(
        [h.Class('ui-glass ui-field-row'), h.DataAttribute('invalid', String(hasError))],
        [
          h.label([h.For(config.id), h.Class('ui-field-label')], [config.label]),
          h.div(
            [h.Class('ui-field-group')],
            [
              ...(isAmount ? [h.span([h.Class('ui-field-addon'), h.AriaHidden(true)], ['$'])] : []),
              h.input([
                h.Id(config.id),
                h.Type('text'),
                h.Class('ui-field-input'),
                h.Value(config.value),
                h.Placeholder(config.placeholder),
                h.Disabled(isDisabled),
                h.AriaInvalid(hasError),
                ...(hasError ? [h.AriaDescribedBy(errorId(config.id))] : []),
                ...(isAmount ? [h.InputMode('decimal')] : []),
                h.Attribute('autocomplete', 'off'),
                h.EnterKeyHint('done'),
                h.OnInput(config.onInput),
                ...(config.onFocus === undefined ? [] : [h.OnFocus(config.onFocus)]),
                ...(config.onBlur === undefined ? [] : [h.OnBlur(config.onBlur)]),
              ]),
              ...(config.value !== '' && !isDisabled
                ? [
                    h.button(
                      [
                        h.Type('button'),
                        h.Class('ui-field-clear'),
                        h.AriaLabel(`Clear ${config.label}`),
                        h.Tabindex(-1),
                        h.OnClick(config.onClear),
                      ],
                      [icon(h, 'xmark', 12)],
                    ),
                  ]
                : []),
            ],
          ),
        ],
      ),
      ...Option.match(config.maybeError, {
        onNone: () => [],
        onSome: (message) => [fieldError(h, { id: errorId(config.id), message })],
      }),
    ],
  )
}

/** A label + iOS switch row (`FormField.Switch`). */
export const switchRow = <Message>(
  h: HtmlBuilder<Message>,
  config: { id: string; label: string; isOn: boolean; onToggle: Message; isDisabled?: boolean },
): Html =>
  h.div(
    [h.Class('ui-field')],
    [
      h.div(
        [h.Class('ui-glass ui-field-row')],
        [
          h.label([h.For(config.id), h.Class('ui-field-label')], [config.label]),
          h.button(
            [
              h.Id(config.id),
              h.Type('button'),
              h.Role('switch'),
              h.AriaChecked(config.isOn),
              h.Class('ui-switch'),
              h.Disabled(config.isDisabled ?? false),
              h.OnClick(config.onToggle),
            ],
            [h.span([h.Class('ui-switch-thumb')], [])],
          ),
        ],
      ),
    ],
  )

/** Visually hidden submit button so Enter in any field submits the form. */
export const hiddenSubmit = <Message>(h: HtmlBuilder<Message>): Html =>
  h.button([h.Type('submit'), h.Class('ui-visually-hidden'), h.Tabindex(-1), h.AriaHidden(true)], ['Save'])
