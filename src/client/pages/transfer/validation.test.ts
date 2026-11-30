import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import { type TransferInput, isValidTransfer, validateTransfer } from './validation'

// Port of RN hooks/useTransferValidation.test.ts. Indices become account ids,
// dollars become integer cents (balance 1000 → 100_000 cents).

const input = (fromId: string | null, toId: string | null, amount: string): TransferInput => ({
  maybeFromId: Option.fromNullishOr(fromId),
  maybeToId: Option.fromNullishOr(toId),
  amount,
})

const balance = Option.some(100_000)

describe('validateTransfer', () => {
  describe('from', () => {
    it('errors when not selected', () => {
      expect(validateTransfer(input(null, 'b', '100'), balance).maybeFrom).toEqual(Option.some('Please select an account'))
    })
    it('passes when selected', () => {
      expect(validateTransfer(input('a', 'b', '100'), balance).maybeFrom).toEqual(Option.none())
    })
  })

  describe('to', () => {
    it('errors when not selected', () => {
      expect(validateTransfer(input('a', null, '100'), balance).maybeTo).toEqual(Option.some('Please select an account'))
    })
    it('passes when selected', () => {
      expect(validateTransfer(input('a', 'b', '100'), balance).maybeTo).toEqual(Option.none())
    })
  })

  describe('same account', () => {
    it('errors on To when From equals To', () => {
      expect(validateTransfer(input('b', 'b', '100'), balance).maybeTo).toEqual(
        Option.some('From and To accounts must be different'),
      )
    })
  })

  describe('amount', () => {
    it('errors when empty', () => {
      expect(validateTransfer(input('a', 'b', ''), balance).maybeAmount).toEqual(Option.some('Please enter an amount'))
    })
    it('errors when not a valid number (incl. negatives, which the keypad cannot produce)', () => {
      expect(validateTransfer(input('a', 'b', 'abc'), balance).maybeAmount).toEqual(
        Option.some('Please enter a valid amount'),
      )
      expect(validateTransfer(input('a', 'b', '-10'), balance).maybeAmount).toEqual(
        Option.some('Please enter a valid amount'),
      )
    })
    it('errors when zero', () => {
      expect(validateTransfer(input('a', 'b', '0'), balance).maybeAmount).toEqual(
        Option.some('Amount must be greater than 0'),
      )
      expect(validateTransfer(input('a', 'b', '0.'), balance).maybeAmount).toEqual(
        Option.some('Amount must be greater than 0'),
      )
    })
    it('accepts valid amounts with up to 2 decimals', () => {
      expect(validateTransfer(input('a', 'b', '100'), balance).maybeAmount).toEqual(Option.none())
      expect(validateTransfer(input('a', 'b', '100.99'), balance).maybeAmount).toEqual(Option.none())
    })
    it('rejects more than 2 decimals', () => {
      expect(validateTransfer(input('a', 'b', '1.999'), balance).maybeAmount).toEqual(
        Option.some('Please enter a valid amount'),
      )
    })
  })

  describe('insufficient funds', () => {
    it('errors when the amount exceeds the balance', () => {
      expect(validateTransfer(input('a', 'b', '1500'), balance).maybeAmount).toEqual(Option.some('Insufficient funds'))
      expect(validateTransfer(input('a', 'b', '1000.01'), balance).maybeAmount).toEqual(
        Option.some('Insufficient funds'),
      )
    })
    it('passes when equal to or below the balance', () => {
      expect(validateTransfer(input('a', 'b', '1000'), balance).maybeAmount).toEqual(Option.none())
      expect(validateTransfer(input('a', 'b', '500'), balance).maybeAmount).toEqual(Option.none())
    })
    it('skips the check when the balance is unknown', () => {
      expect(validateTransfer(input('a', 'b', '1500'), Option.none()).maybeAmount).toEqual(Option.none())
    })
  })

  it('a valid transfer has no errors', () => {
    expect(isValidTransfer(validateTransfer(input('a', 'b', '100.50'), balance))).toBe(true)
  })

  it('reports every failing field at once', () => {
    const errors = validateTransfer(input(null, null, ''), Option.none())
    expect(errors.maybeFrom).toEqual(Option.some('Please select an account'))
    expect(errors.maybeTo).toEqual(Option.some('Please select an account'))
    expect(errors.maybeAmount).toEqual(Option.some('Please enter an amount'))
    expect(isValidTransfer(errors)).toBe(false)
  })
})
