import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import { ValidationMessage } from '../shared/api'
import type { Account } from '../shared/entities'
import * as Form from './account-form'

/** Port of grow-sqlite hooks/useAccountDetailReducer.test.ts, plus the web form rules. */

const state = (overrides: Partial<Form.AccountForm> = {}): Form.AccountForm => ({
  ...Form.initialAccountForm,
  ...overrides,
})

const account: Account = {
  id: 'a1',
  name: 'Vacation',
  targetCents: 100000,
  goalEnabled: true,
  archivedAt: Option.none(),
  createdAt: 0,
  updatedAt: 0,
  balanceCents: 2550,
}

describe('accountDetailReducer (RN port)', () => {
  describe('initialAccountDetailState', () => {
    it('has an empty name, goal on, empty amounts', () => {
      expect(Form.initialAccountForm).toEqual({ name: '', goalEnabled: true, targetAmount: '', initialBalance: '' })
    })
  })

  describe('SET_NAME', () => {
    it('sets name from empty state', () => {
      expect(Form.setName(state(), 'Vacation Fund').name).toBe('Vacation Fund')
    })
    it('updates an existing name', () => {
      expect(Form.setName(state({ name: 'Old Name' }), 'New Name').name).toBe('New Name')
    })
    it('does not affect other properties', () => {
      const result = Form.setName({ name: 'Test', goalEnabled: false, targetAmount: '1000', initialBalance: '500' }, 'Updated')
      expect(result).toEqual({ name: 'Updated', goalEnabled: false, targetAmount: '1000', initialBalance: '500' })
    })
    it('handles an empty string', () => {
      expect(Form.setName(state({ name: 'Has Name' }), '').name).toBe('')
    })
  })

  describe('SET_GOAL_ENABLED', () => {
    it('enables the goal', () => {
      expect(Form.setGoalEnabled(state({ goalEnabled: false }), true).goalEnabled).toBe(true)
    })
    it('disables the goal', () => {
      expect(Form.setGoalEnabled(state({ goalEnabled: true }), false).goalEnabled).toBe(false)
    })
    it('does not affect other properties', () => {
      const result = Form.setGoalEnabled({ name: 'Savings', goalEnabled: true, targetAmount: '5000', initialBalance: '100' }, false)
      expect(result).toEqual({ name: 'Savings', goalEnabled: false, targetAmount: '5000', initialBalance: '100' })
    })
  })

  describe('SET_TARGET_AMOUNT', () => {
    it('sets target from empty state', () => {
      expect(Form.setTargetAmount(state(), '1000').targetAmount).toBe('1000')
    })
    it('updates an existing target', () => {
      expect(Form.setTargetAmount(state({ targetAmount: '500' }), '2500').targetAmount).toBe('2500')
    })
    it('keeps decimals as typed', () => {
      expect(Form.setTargetAmount(state(), '1234.56').targetAmount).toBe('1234.56')
    })
    it('does not affect other properties', () => {
      const result = Form.setTargetAmount({ name: 'Emergency', goalEnabled: true, targetAmount: '1000', initialBalance: '250' }, '3000')
      expect(result).toEqual({ name: 'Emergency', goalEnabled: true, targetAmount: '3000', initialBalance: '250' })
    })
    it('handles an empty string', () => {
      expect(Form.setTargetAmount(state({ targetAmount: '1000' }), '').targetAmount).toBe('')
    })
  })

  describe('SET_INITIAL_BALANCE', () => {
    it('sets initial balance from empty state', () => {
      expect(Form.setInitialBalance(state(), '500').initialBalance).toBe('500')
    })
    it('updates an existing initial balance', () => {
      expect(Form.setInitialBalance(state({ initialBalance: '100' }), '750').initialBalance).toBe('750')
    })
    it('keeps decimals as typed', () => {
      expect(Form.setInitialBalance(state(), '123.45').initialBalance).toBe('123.45')
    })
    it('does not affect other properties', () => {
      const result = Form.setInitialBalance({ name: 'Test Account', goalEnabled: true, targetAmount: '1000', initialBalance: '50' }, '200')
      expect(result).toEqual({ name: 'Test Account', goalEnabled: true, targetAmount: '1000', initialBalance: '200' })
    })
    it('handles an empty string', () => {
      expect(Form.setInitialBalance(state({ initialBalance: '100' }), '').initialBalance).toBe('')
    })
  })

  describe('INITIALIZE', () => {
    it('initializes all state from the payload', () => {
      const payload = { name: 'Travel Fund', goalEnabled: false, targetAmount: '5000', initialBalance: '100' }
      expect(Form.initialize(state(), payload)).toEqual(payload)
    })
    it('completely replaces existing state', () => {
      const payload = { name: 'New Account', goalEnabled: false, targetAmount: '2000', initialBalance: '300' }
      expect(Form.initialize({ name: 'Old Account', goalEnabled: true, targetAmount: '1000', initialBalance: '50' }, payload)).toEqual(payload)
    })
    it('can reset to the defaults', () => {
      expect(
        Form.initialize({ name: 'Existing', goalEnabled: false, targetAmount: '999', initialBalance: '100' }, Form.initialAccountForm),
      ).toEqual(Form.initialAccountForm)
    })
  })
})

describe('fromAccount', () => {
  it('fills the form from a saved account, amounts grouped for display', () => {
    expect(Form.fromAccount(account)).toEqual({ name: 'Vacation', goalEnabled: true, targetAmount: '1,000', initialBalance: '25.50' })
  })
  it('leaves the target empty when there is none', () => {
    expect(Form.fromAccount({ ...account, goalEnabled: false, targetCents: 0 }).targetAmount).toBe('')
  })
})

describe('validate', () => {
  const opts = { withInitialBalance: true }
  it('requires a name (RN copy)', () => {
    expect(Form.validate(state({ name: '  ', goalEnabled: false }), opts).name).toEqual(Option.some(ValidationMessage.nameRequired))
  })
  it('requires a positive target only when the goal is on', () => {
    expect(Form.validate(state({ name: 'A', goalEnabled: true, targetAmount: '' }), opts).targetAmount).toEqual(
      Option.some(ValidationMessage.targetRequired),
    )
    expect(Form.validate(state({ name: 'A', goalEnabled: true, targetAmount: '0' }), opts).targetAmount).toEqual(
      Option.some(ValidationMessage.targetRequired),
    )
    expect(Form.validate(state({ name: 'A', goalEnabled: false, targetAmount: '' }), opts).targetAmount).toEqual(Option.none())
  })
  it('rejects malformed amounts', () => {
    const errors = Form.validate(state({ name: 'A', targetAmount: '1.234', initialBalance: 'abc' }), opts)
    expect(errors.targetAmount).toEqual(Option.some(Form.InvalidAmountMessage))
    expect(errors.initialBalance).toEqual(Option.some(Form.InvalidAmountMessage))
  })
  it('ignores the initial balance when it is not shown', () => {
    expect(Form.validate(state({ name: 'A', goalEnabled: false, initialBalance: 'x' }), { withInitialBalance: false }).initialBalance).toEqual(
      Option.none(),
    )
  })
})

describe('requests', () => {
  it('builds a create request in cents with a trimmed name', () => {
    expect(Form.toCreateRequest(state({ name: ' Bike ', goalEnabled: true, targetAmount: '1500', initialBalance: '12.34' }))).toEqual(
      Option.some({ name: 'Bike', goalEnabled: true, targetCents: 150000, initialBalanceCents: 1234 }),
    )
  })
  it('omits a zero initial balance and zeroes the target without a goal', () => {
    expect(Form.toCreateRequest(state({ name: 'Bike', goalEnabled: false, targetAmount: '99' }))).toEqual(
      Option.some({ name: 'Bike', goalEnabled: false, targetCents: 0 }),
    )
  })
  it('refuses an invalid form', () => {
    expect(Form.toCreateRequest(state({ name: '' }))).toEqual(Option.none())
  })
  it('keeps the stored target when the goal is turned off', () => {
    expect(Form.toUpdateRequest(state({ name: 'Trip', goalEnabled: false, targetAmount: '' }), account)).toEqual(
      Option.some({ name: 'Trip', goalEnabled: false, targetCents: 100000 }),
    )
  })
})

describe('dirty checks', () => {
  it('/new is dirty once anything is touched', () => {
    expect(Form.isNewFormDirty(Form.emptyNewAccountForm)).toBe(false)
    expect(Form.isNewFormDirty(Form.setName(Form.emptyNewAccountForm, 'x'))).toBe(true)
    expect(Form.isNewFormDirty(Form.setGoalEnabled(Form.emptyNewAccountForm, true))).toBe(true)
  })
  it('edit compares amounts as cents and names trimmed', () => {
    const form = Form.fromAccount(account)
    expect(Form.isEditFormDirty(form, account)).toBe(false)
    expect(Form.isEditFormDirty(Form.setTargetAmount(form, '1000.00'), account)).toBe(false)
    expect(Form.isEditFormDirty(Form.setName(form, 'Vacation '), account)).toBe(false)
    expect(Form.isEditFormDirty(Form.setTargetAmount(form, '1200'), account)).toBe(true)
    expect(Form.isEditFormDirty(Form.setTargetAmount(form, ''), account)).toBe(true)
    expect(Form.isEditFormDirty(Form.setGoalEnabled(form, false), account)).toBe(true)
  })
})

describe('server errors', () => {
  it('maps the server field onto the form field', () => {
    const error = Form.serverErrorFrom({ message: 'Please enter a name', maybeField: Option.some('name') })
    const errors = Form.withServerError(Form.validate(state({ name: 'ok', goalEnabled: false }), { withInitialBalance: true }), Option.some(error))
    expect(errors.name).toEqual(Option.some('Please enter a name'))
  })
})

describe('amount text', () => {
  it('accepts pasted and typed forms the strict parser rejects', () => {
    expect(Form.parseFormAmount('.50')).toEqual(Option.some(50))
    expect(Form.parseFormAmount('1,000')).toEqual(Option.some(100000))
    expect(Form.parseFormAmount('$5')).toEqual(Option.some(500))
    expect(Form.parseFormAmount(' $1,234.5 ')).toEqual(Option.some(123450))
    expect(Form.parseFormAmount('12.345')).toEqual(Option.none())
    expect(Form.parseFormAmount('abc')).toEqual(Option.none())
    expect(Form.parseFormAmount('-5')).toEqual(Option.none())
  })

  it('groups for display, cents only when non-zero', () => {
    expect(Form.groupAmountText('12000')).toBe('12,000')
    expect(Form.groupAmountText('1234567.5')).toBe('1,234,567.50')
    expect(Form.groupAmountText('12.00')).toBe('12')
    expect(Form.groupAmountText('oops')).toBe('oops')
    expect(Form.groupAmountText('')).toBe('')
  })

  it('ungroups for editing', () => {
    expect(Form.ungroupAmountText('12,000')).toBe('12000')
    expect(Form.ungroupAmountText('1,234.50')).toBe('1234.50')
    expect(Form.ungroupAmountText('oops')).toBe('oops')
  })

  it('validates and saves grouped or pasted amounts', () => {
    const form = state({ name: 'Trip', goalEnabled: true, targetAmount: '12,000', initialBalance: '$.50' })
    expect(Form.hasErrors(Form.validate(form, { withInitialBalance: true }))).toBe(false)
    expect(Form.toCreateRequest(form)).toEqual(
      Option.some({ name: 'Trip', goalEnabled: true, targetCents: 1_200_000, initialBalanceCents: 50 }),
    )
  })

  it('does not count regrouping as an edit', () => {
    const saved = { ...account, targetCents: 1_200_000 }
    const form = Form.fromAccount(saved)
    expect(form.targetAmount).toBe('12,000')
    expect(Form.isEditFormDirty({ ...form, targetAmount: '12000' }, saved)).toBe(false)
  })
})
