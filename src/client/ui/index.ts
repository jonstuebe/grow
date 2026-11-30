/**
 * The shared design system. Import as `import * as Ui from '../../ui'` (from a
 * page) and call `Ui.page(h, ...)`, `Ui.iconLink(h, ...)`, etc. Styles live in
 * `tokens.css`, `ui.css`, `dialog.css` and `form-field.css`, loaded once by
 * `src/client/styles.css`.
 */
export * from './account-row'
export * from './dialog'
export * from './form-field'
export * from './glass'
export * from './icons'
export * from './keypad'
export { installSwitchGesture } from './switch-gesture'

import { installSwitchGesture } from './switch-gesture'

installSwitchGesture()
