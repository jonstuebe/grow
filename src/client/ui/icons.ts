import type { Html, HtmlBuilder } from 'foldkit/html'

/**
 * SF Symbols–style line icons (24×24, stroke = currentColor). Color an icon by
 * setting `color` on its parent (e.g. `.ui-icon-button--red`). Some paths are
 * adapted from Feather (MIT).
 */
const ICON_PATHS = {
  plus: ['M12 5v14', 'M5 12h14'],
  minus: ['M5 12h14'],
  xmark: ['M6 6l12 12', 'M18 6L6 18'],
  checkmark: ['M4.5 12.5l5 5L19.5 7'],
  chevronLeft: ['M15 5l-7 7 7 7'],
  chevronRight: ['M9 5l7 7-7 7'],
  arrowUpArrowDown: ['M8 20V4', 'M4 8l4-4 4 4', 'M16 4v16', 'M12 16l4 4 4-4'],
  archivebox: [
    'M3.5 4.5h17a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-17a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1z',
    'M4.5 9.5v9a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-9',
    'M10 13.5h4',
  ],
  gear: [
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
  ],
  deleteLeft: ['M21 5H9.2a1 1 0 0 0-.76.35L3 12l5.44 6.65a1 1 0 0 0 .76.35H21a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z', 'M17 9l-6 6', 'M11 9l6 6'],
  trash: ['M3 6h18', 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6', 'M10 11v6', 'M14 11v6'],
  squareAndArrowDown: ['M12 3v12', 'M7 10l5 5 5-5', 'M5 15v4a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4'],
  squareAndArrowUp: ['M12 15V3', 'M7 8l5-5 5 5', 'M5 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6'],
  clock: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7v5l3.5 2'],
  pencil: ['M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z'],
  arrowUturnBackward: ['M9 14L4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'],
  exclamationmark: ['M12 8v5', 'M12 16.5v.01', 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z'],
} as const

const FILLED_ICONS = {
  leaf: [
    'M20.5 3.5C11.2 3.4 4.8 7.9 4.5 14.6c-.07 1.6.3 3.1 1 4.4C7 14.7 10.4 11.3 14.6 9.8c-3.6 2.3-6.5 5.8-7.7 9.9 1.2.4 2.4.5 3.6.4 6.6-.6 10.4-6.4 10-16.6z',
  ],
} as const

export type IconName = keyof typeof ICON_PATHS | keyof typeof FILLED_ICONS

const isFilled = (name: IconName): name is keyof typeof FILLED_ICONS => name in FILLED_ICONS

/** Renders an icon. `size` is in px (default 22). Decorative: aria-hidden. */
export const icon = <Message>(h: HtmlBuilder<Message>, name: IconName, size = 22): Html => {
  const filled = isFilled(name)
  const paths: ReadonlyArray<string> = filled ? FILLED_ICONS[name] : ICON_PATHS[name]
  return h.svg(
    [
      h.Class('ui-icon'),
      h.ViewBox('0 0 24 24'),
      h.Attribute('width', String(size)),
      h.Attribute('height', String(size)),
      h.Fill(filled ? 'currentColor' : 'none'),
      h.Stroke(filled ? 'none' : 'currentColor'),
      h.StrokeWidth('2.1'),
      h.StrokeLinecap('round'),
      h.StrokeLinejoin('round'),
      h.AriaHidden(true),
    ],
    paths.map((d) => h.path([h.D(d)])),
  )
}
