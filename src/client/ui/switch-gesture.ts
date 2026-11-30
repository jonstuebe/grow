/**
 * Drag-to-toggle for every `.ui-switch` (see `switchRow` in form-field.ts),
 * like UISwitch: pressing stretches the knob, dragging moves it with the
 * finger, and releasing snaps it to the nearer side. A tap toggles as before.
 *
 * The page model stays the source of truth. This module only paints the knob
 * while a finger is down. When a gesture should change the value, it calls
 * `button.click()`, which runs the switch's existing `OnClick` message. A
 * click the browser makes from a pointer is swallowed (this module already
 * handled that gesture). Keyboard clicks (Space/Enter) and our own `click()`
 * have `detail === 0` and pass through.
 */

/** Track width 51 − 2×2 padding − 34 pressed-knob width. */
export const SWITCH_TRAVEL_PX = 13
/** Movement before a press counts as a drag rather than a tap. */
export const SWITCH_DRAG_SLOP_PX = 3

/** Knob offset (0 = off side, SWITCH_TRAVEL_PX = on side) for a drag of `dx` px. */
export const switchDragOffset = (startOn: boolean, dx: number): number =>
  Math.min(SWITCH_TRAVEL_PX, Math.max(0, (startOn ? SWITCH_TRAVEL_PX : 0) + dx))

/** Which side the knob settles on when released at `offset`. */
export const switchIsOnAt = (offset: number): boolean => offset > SWITCH_TRAVEL_PX / 2

/** The value a finished gesture leaves the switch in. A tap always flips it. */
export const switchResult = (startOn: boolean, gesture: { isDrag: boolean; dx: number }): boolean =>
  gesture.isDrag ? switchIsOnAt(switchDragOffset(startOn, gesture.dx)) : !startOn

type Press = {
  readonly button: HTMLButtonElement
  readonly pointerId: number
  readonly startX: number
  readonly startOn: boolean
  isDrag: boolean
  dx: number
}

let press: Press | null = null

const isOn = (button: HTMLButtonElement): boolean => button.getAttribute('aria-checked') === 'true'

const paint = (current: Press): void => {
  const offset = switchDragOffset(current.startOn, current.dx)
  current.button.style.setProperty('--switch-knob-x', `${offset}px`)
  current.button.dataset.dragOn = String(switchIsOnAt(offset))
}

const release = (current: Press): void => {
  const { button } = current
  button.classList.remove('is-pressed', 'is-dragging')
  button.style.removeProperty('--switch-knob-x')
  delete button.dataset.dragOn
  if (button.hasPointerCapture(current.pointerId)) button.releasePointerCapture(current.pointerId)
}

const onPointerDown = (event: PointerEvent): void => {
  if (event.button !== 0 || press) return
  const target = event.target instanceof Element ? event.target.closest('.ui-switch') : null
  if (!(target instanceof HTMLButtonElement) || target.disabled) return
  press = { button: target, pointerId: event.pointerId, startX: event.clientX, startOn: isOn(target), isDrag: false, dx: 0 }
  target.setPointerCapture(event.pointerId)
  target.classList.add('is-pressed')
  paint(press)
}

const onPointerMove = (event: PointerEvent): void => {
  if (!press || event.pointerId !== press.pointerId) return
  press.dx = event.clientX - press.startX
  if (!press.isDrag && Math.abs(press.dx) > SWITCH_DRAG_SLOP_PX) {
    press.isDrag = true
    press.button.classList.add('is-dragging')
  }
  if (press.isDrag) paint(press)
}

const onPointerUp = (event: PointerEvent): void => {
  if (!press || event.pointerId !== press.pointerId) return
  const current = press
  press = null
  const next = switchResult(current.startOn, current)
  // Paint the new value now so the knob doesn't flash back to the old side
  // before the page re-renders; the re-render then sets the same value.
  if (next !== current.startOn) current.button.setAttribute('aria-checked', String(next))
  release(current)
  if (next !== current.startOn) current.button.click()
}

const onPointerCancel = (event: PointerEvent): void => {
  if (!press || event.pointerId !== press.pointerId) return
  const current = press
  press = null
  release(current)
}

/** Pointer-made clicks were already handled on pointerup; let keyboard and our own `click()` through. */
const onClickCapture = (event: MouseEvent): void => {
  if (event.detail === 0) return
  const target = event.target instanceof Element ? event.target.closest('.ui-switch') : null
  if (!target) return
  event.preventDefault()
  event.stopImmediatePropagation()
}

let installed = false

/** Installs the document-level listeners once. Called from ui/index.ts. */
export const installSwitchGesture = (): void => {
  if (installed || typeof document === 'undefined' || typeof PointerEvent === 'undefined') return
  installed = true
  document.addEventListener('pointerdown', onPointerDown)
  document.addEventListener('pointermove', onPointerMove)
  document.addEventListener('pointerup', onPointerUp)
  document.addEventListener('pointercancel', onPointerCancel)
  document.addEventListener('click', onClickCapture, true)
}
