import clsx from 'clsx'
import { Array, Option } from 'effect'
import type { Attribute, Html, HtmlBuilder } from 'foldkit/html'

import { type IconName, icon } from './icons'

/**
 * Glass primitives. Every helper is a stateless render function generic over
 * the caller's Message: pass your page's `h` and Message constructors.
 *
 * Links (`*Link`) navigate with a real `<a href>` (Foldkit intercepts it and
 * dispatches the root `ClickedLink`), so prefer them for navigation. Buttons
 * (`*Button`) dispatch the Message you give them.
 */

export type PillTone = 'Default' | 'Primary' | 'Destructive'
export type IconTone = 'Default' | 'Primary' | 'Blue' | 'Red' | 'Green'
export type IconSize = 'Regular' | 'Large'

const pillClass = (tone: PillTone, isFullWidth: boolean): string =>
  clsx('ui-glass ui-pressable ui-pill', {
    'ui-pill--primary': tone === 'Primary',
    'ui-pill--destructive': tone === 'Destructive',
    'ui-pill--full': isFullWidth,
  })

const iconButtonClass = (tone: IconTone, size: IconSize): string =>
  clsx('ui-glass ui-pressable ui-icon-button', {
    'ui-icon-button--large': size === 'Large',
    'ui-icon-button--primary': tone === 'Primary',
    'ui-icon-button--blue': tone === 'Blue',
    'ui-icon-button--red': tone === 'Red',
    'ui-icon-button--green': tone === 'Green',
  })

const iconPixels = (size: IconSize): number => (size === 'Large' ? 26 : 20)

const pillChildren = <Message>(h: HtmlBuilder<Message>, label: string, maybeIcon: IconName | undefined): ReadonlyArray<Html> => [
  ...(maybeIcon === undefined ? [] : [icon(h, maybeIcon, 20)]),
  h.span([h.Style({ position: 'relative', zIndex: '2' })], [label]),
]

const isClassAttribute = <Message>(
  attribute: Attribute<Message>,
): attribute is Extract<Attribute<Message>, { readonly _tag: 'Class' }> => attribute._tag === 'Class'

/**
 * A glass surface (`div.ui-glass.ui-glass-card`). Add your own attributes and
 * children; any `h.Class(...)` you pass is merged with the glass classes.
 */
export const glassCard = <Message>(
  h: HtmlBuilder<Message>,
  attributes: ReadonlyArray<Attribute<Message>>,
  children: ReadonlyArray<Html | string>,
): Html => {
  const extraClasses = attributes.filter(isClassAttribute).map((attribute) => attribute.value)
  const rest = attributes.filter((attribute) => !isClassAttribute(attribute))
  return h.div([h.Class(clsx('ui-glass ui-glass-card', ...extraClasses)), ...rest], children)
}

/** Capsule glass link, e.g. "Create Goal". */
export const pillLink = <Message>(
  h: HtmlBuilder<Message>,
  config: { href: string; label: string; icon?: IconName; tone?: PillTone; isFullWidth?: boolean },
): Html =>
  h.a(
    [h.Href(config.href), h.Class(pillClass(config.tone ?? 'Default', config.isFullWidth ?? false))],
    pillChildren(h, config.label, config.icon),
  )

/** Capsule glass button that dispatches `onClick`. */
export const pillButton = <Message>(
  h: HtmlBuilder<Message>,
  config: {
    onClick: Message
    label: string
    icon?: IconName
    tone?: PillTone
    isFullWidth?: boolean
    isDisabled?: boolean
  },
): Html =>
  h.button(
    [
      h.Type('button'),
      h.Class(pillClass(config.tone ?? 'Default', config.isFullWidth ?? false)),
      h.Disabled(config.isDisabled ?? false),
      h.OnClick(config.onClick),
    ],
    pillChildren(h, config.label, config.icon),
  )

/** Circular glass icon link (44px, or 56px when `size: 'Large'`). `label` is the accessible name. */
export const iconLink = <Message>(
  h: HtmlBuilder<Message>,
  config: { href: string; icon: IconName; label: string; tone?: IconTone; size?: IconSize },
): Html => {
  const size = config.size ?? 'Regular'
  return h.a(
    [
      h.Href(config.href),
      h.AriaLabel(config.label),
      h.Title(config.label),
      h.Class(iconButtonClass(config.tone ?? 'Default', size)),
    ],
    [icon(h, config.icon, iconPixels(size))],
  )
}

/** Circular glass icon button that dispatches `onClick`. */
export const iconButton = <Message>(
  h: HtmlBuilder<Message>,
  config: {
    onClick: Message
    icon: IconName
    label: string
    tone?: IconTone
    size?: IconSize
    isDisabled?: boolean
  },
): Html => {
  const size = config.size ?? 'Regular'
  return h.button(
    [
      h.Type('button'),
      h.AriaLabel(config.label),
      h.Title(config.label),
      h.Disabled(config.isDisabled ?? false),
      h.Class(iconButtonClass(config.tone ?? 'Default', size)),
      h.OnClick(config.onClick),
    ],
    [icon(h, config.icon, iconPixels(size))],
  )
}

/**
 * iOS large-title header. `leading` / `trailing` render in a 44px bar above
 * the title (e.g. a back `iconLink` and a settings `iconLink`).
 */
export const largeTitleHeader = <Message>(
  h: HtmlBuilder<Message>,
  config: {
    title: string
    subtitle?: string
    leading?: ReadonlyArray<Html>
    trailing?: ReadonlyArray<Html>
  },
): Html => {
  const leading = config.leading ?? []
  const trailing = config.trailing ?? []
  const hasBar = Array.isReadonlyArrayNonEmpty(leading) || Array.isReadonlyArrayNonEmpty(trailing)
  return h.header(
    [h.Class('ui-header')],
    [
      ...(hasBar
        ? [
            h.div(
              [h.Class('ui-header-bar')],
              [
                h.div([h.Class('ui-header-bar-slot')], leading),
                h.div([h.Class('ui-header-bar-slot ui-header-bar-slot--end')], trailing),
              ],
            ),
          ]
        : []),
      h.h1([h.Class('ui-header-title ui-text-large-title ui-tabular')], [config.title]),
      ...(config.subtitle === undefined
        ? []
        : [h.p([h.Class('ui-header-subtitle ui-text-subheadline ui-text-secondary')], [config.subtitle])]),
    ],
  )
}

/**
 * Compact modal-style nav bar: circular buttons on each side and an inline
 * title (deposit / withdraw / transfer / new account use ✕ and ✓).
 */
export const navBar = <Message>(
  h: HtmlBuilder<Message>,
  config: { title?: string; leading?: ReadonlyArray<Html>; trailing?: ReadonlyArray<Html> },
): Html =>
  h.header(
    [h.Class('ui-header-bar ui-nav-bar')],
    [
      h.div([h.Class('ui-header-bar-slot')], config.leading ?? []),
      h.div([h.Class('ui-header-bar-title')], [config.title ?? '']),
      h.div([h.Class('ui-header-bar-slot ui-header-bar-slot--end')], config.trailing ?? []),
    ],
  )

/**
 * Floating bottom toolbar: `leading` buttons share one glass capsule on the
 * left, `trailing` buttons one on the right. Pass `iconLink` / `iconButton`s.
 */
export const bottomToolbar = <Message>(
  h: HtmlBuilder<Message>,
  config: { leading: ReadonlyArray<Html>; trailing: ReadonlyArray<Html> },
): Html => {
  const group = (items: ReadonlyArray<Html>): ReadonlyArray<Html> =>
    Array.isReadonlyArrayNonEmpty(items) ? [h.div([h.Class('ui-glass ui-toolbar-group')], items)] : []
  return h.nav(
    [h.Class('ui-toolbar'), h.AriaLabel('Toolbar')],
    [...group(config.leading), h.div([h.Class('ui-spacer')], []), ...group(config.trailing)],
  )
}

/**
 * Page scaffold: a column with the header, the content, and an optional
 * bottom toolbar. Every page view should return this as its root.
 */
export const page = <Message>(
  h: HtmlBuilder<Message>,
  config: { header: Html; content: ReadonlyArray<Html>; toolbar?: Html },
): Html =>
  h.div(
    [h.Class(clsx('ui-page', { 'ui-page--no-toolbar': config.toolbar === undefined }))],
    [
      config.header,
      h.main([h.Class('ui-page-content')], config.content),
      ...(config.toolbar === undefined ? [] : [config.toolbar]),
    ],
  )

/** Uppercase caption label ("AMOUNT", "WITHDRAW FROM"). */
export const sectionLabel = <Message>(h: HtmlBuilder<Message>, text: string): Html =>
  h.span([h.Class('ui-text-section-label')], [text])

/** A {@link sectionLabel} above a list or group, inset to line up with the rows' text. */
export const sectionHeader = <Message>(h: HtmlBuilder<Message>, text: string): Html =>
  h.div([h.Class('ui-section-header')], [sectionLabel(h, text)])

/** iOS activity indicator. */
export const spinner = <Message>(h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class('ui-spinner'), h.Role('progressbar'), h.AriaLabel('Loading')],
    Array.makeBy(8, (index) =>
      h.span([h.Style({ transform: `rotate(${index * 45}deg)`, animationDelay: `${(index - 8) * 0.1}s` })], []),
    ),
  )

/** Centered spinner that fills the page content area. */
export const loadingState = <Message>(h: HtmlBuilder<Message>): Html =>
  h.div([h.Class('ui-center')], [spinner(h)])

/** Centered empty state with an icon, title, body, and action pills. */
export const emptyState = <Message>(
  h: HtmlBuilder<Message>,
  config: { icon: IconName; title: string; body: string; actions: ReadonlyArray<Html> },
): Html =>
  h.div(
    [h.Class('ui-center')],
    [
      h.div([h.Class('ui-empty-icon')], [icon(h, config.icon, 64)]),
      h.h2([h.Class('ui-text-title2'), h.Style({ margin: '0' })], [config.title]),
      h.p([h.Class('ui-text-body ui-text-secondary'), h.Style({ margin: '0' })], [config.body]),
      h.div([h.Class('ui-empty-actions')], config.actions),
    ],
  )

/** Centered error message with an optional retry button. */
export const errorState = <Message>(
  h: HtmlBuilder<Message>,
  config: { message: string; maybeRetry: Option.Option<Message> },
): Html =>
  h.div(
    [h.Class('ui-center'), h.Role('alert')],
    [
      h.div([h.Class('ui-text-danger')], [icon(h, 'exclamationmark', 40)]),
      h.p([h.Class('ui-text-body ui-text-secondary'), h.Style({ margin: '0' })], [config.message]),
      ...Option.match(config.maybeRetry, {
        onNone: () => [],
        onSome: (retry) => [pillButton(h, { onClick: retry, label: 'Try Again' })],
      }),
    ],
  )
