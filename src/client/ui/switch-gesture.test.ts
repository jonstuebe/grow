import { describe, expect, it } from 'vitest'

import { SWITCH_TRAVEL_PX, switchDragOffset, switchIsOnAt, switchResult } from './switch-gesture'

describe('switch drag gesture', () => {
  it('starts the knob on its current side', () => {
    expect(switchDragOffset(false, 0)).toBe(0)
    expect(switchDragOffset(true, 0)).toBe(SWITCH_TRAVEL_PX)
  })

  it('keeps the knob inside the track', () => {
    expect(switchDragOffset(false, -40)).toBe(0)
    expect(switchDragOffset(false, 40)).toBe(SWITCH_TRAVEL_PX)
    expect(switchDragOffset(true, 40)).toBe(SWITCH_TRAVEL_PX)
  })

  it('settles on the side past the midpoint', () => {
    expect(switchIsOnAt(6)).toBe(false)
    expect(switchIsOnAt(7)).toBe(true)
  })

  it('a tap always flips the value', () => {
    expect(switchResult(false, { isDrag: false, dx: 0 })).toBe(true)
    expect(switchResult(true, { isDrag: false, dx: 2 })).toBe(false)
  })

  it('a drag lands where the finger let go', () => {
    expect(switchResult(false, { isDrag: true, dx: 10 })).toBe(true)
    expect(switchResult(false, { isDrag: true, dx: 4 })).toBe(false)
    expect(switchResult(false, { isDrag: true, dx: -20 })).toBe(false)
    expect(switchResult(true, { isDrag: true, dx: -10 })).toBe(false)
    expect(switchResult(true, { isDrag: true, dx: -4 })).toBe(true)
    expect(switchResult(true, { isDrag: true, dx: 20 })).toBe(true)
  })
})
