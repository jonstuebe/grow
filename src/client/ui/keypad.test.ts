import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import { type KeypadKey, applyKeypadKey, keypadKeyFromKeyboard } from './keypad'

const type = (keys: ReadonlyArray<KeypadKey>): string => keys.reduce(applyKeypadKey, '')

describe('applyKeypadKey', () => {
  it('matches the RN reducers', () => {
    expect(type(['1', '2', '.', '3', '4'])).toBe('12.34')
    expect(type(['1', '.', '2', '3', '4'])).toBe('1.23')
    expect(type(['.'])).toBe('0.')
    expect(type(['1', '.', '.'])).toBe('1.')
    expect(type(['0', '5'])).toBe('5')
    expect(type(['1', '2', 'Backspace'])).toBe('1')
    expect(type(['Backspace'])).toBe('')
  })

  it('caps the amount', () => {
    const many: ReadonlyArray<KeypadKey> = Array.from({ length: 20 }, () => '9')
    expect(type(many)).toBe('9999999999')
  })

  it('maps keyboard keys', () => {
    expect(keypadKeyFromKeyboard('7')).toEqual(Option.some('7'))
    expect(keypadKeyFromKeyboard('Backspace')).toEqual(Option.some('Backspace'))
    expect(keypadKeyFromKeyboard(',')).toEqual(Option.some('.'))
    expect(keypadKeyFromKeyboard('a')).toEqual(Option.none())
  })
})
