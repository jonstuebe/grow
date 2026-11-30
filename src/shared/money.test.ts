import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import { formatCurrency, formatProgress, getProgress } from './format'
import {
  amountToCentsOrZero,
  centsToAmountString,
  centsToGroupedAmountString,
  parseAmountToCents,
  parseTypedAmountToCents,
} from './money'

describe('parseAmountToCents', () => {
  it('parses dollars to integer cents without float math', () => {
    expect(parseAmountToCents('12')).toEqual(Option.some(1200))
    expect(parseAmountToCents('12.3')).toEqual(Option.some(1230))
    expect(parseAmountToCents('12.34')).toEqual(Option.some(1234))
    expect(parseAmountToCents('0.')).toEqual(Option.some(0))
    expect(parseAmountToCents('0.29')).toEqual(Option.some(29))
    expect(parseAmountToCents('1.005')).toEqual(Option.none())
    expect(parseAmountToCents('')).toEqual(Option.none())
    expect(parseAmountToCents('-1')).toEqual(Option.none())
    expect(parseAmountToCents('abc')).toEqual(Option.none())
    expect(amountToCentsOrZero('')).toBe(0)
  })

  it('round-trips through centsToAmountString', () => {
    expect(centsToAmountString(1234)).toBe('12.34')
    expect(centsToAmountString(1200)).toBe('12')
    expect(centsToAmountString(1205)).toBe('12.05')
    expect(centsToAmountString(-250)).toBe('-2.50')
    ;[0, 1, 99, 100, 101, 123456789].forEach((cents) => {
      expect(parseAmountToCents(centsToAmountString(cents))).toEqual(Option.some(cents))
    })
  })
})

describe('format', () => {
  it('formats cents as USD, dropping .00', () => {
    expect(formatCurrency(123456)).toBe('$1,234.56')
    expect(formatCurrency(5000)).toBe('$50')
    expect(formatCurrency(-250)).toBe('-$2.50')
    expect(formatCurrency(0)).toBe('$0')
  })

  it('computes progress', () => {
    expect(getProgress(2500, 10000)).toBe(25)
    expect(getProgress(2500, 0)).toBe(0)
    expect(getProgress(-5, 100)).toBe(0)
    expect(formatProgress(15000, 10000)).toBe('150%')
  })
})

describe('parseTypedAmountToCents', () => {
  it('accepts $, separators, spaces and a bare leading dot', () => {
    expect(parseTypedAmountToCents('.50')).toEqual(Option.some(50))
    expect(parseTypedAmountToCents('1,000')).toEqual(Option.some(100000))
    expect(parseTypedAmountToCents('$5')).toEqual(Option.some(500))
    expect(parseTypedAmountToCents(' $1,234.5 ')).toEqual(Option.some(123450))
  })
  it('still rejects what the strict parser rejects', () => {
    expect(parseTypedAmountToCents('12.345')).toEqual(Option.none())
    expect(parseTypedAmountToCents('-5')).toEqual(Option.none())
    expect(parseTypedAmountToCents('abc')).toEqual(Option.none())
    expect(parseTypedAmountToCents('')).toEqual(Option.none())
  })
})

describe('centsToGroupedAmountString', () => {
  it('groups thousands and shows cents only when non-zero', () => {
    expect(centsToGroupedAmountString(1_200_000)).toBe('12,000')
    expect(centsToGroupedAmountString(123_456_750)).toBe('1,234,567.50')
    expect(centsToGroupedAmountString(5)).toBe('0.05')
    expect(centsToGroupedAmountString(0)).toBe('0')
  })
})
