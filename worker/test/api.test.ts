import { SELF } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'

const BASE = 'https://grow.test'

let userCounter = 0
/** Each test gets its own person (and so its own Durable Object). */
const freshUser = (): string => {
  userCounter += 1
  return `user${userCounter}-${crypto.randomUUID()}@grow.test`
}

const api = async (
  user: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: any }> => {
  const response = await SELF.fetch(`${BASE}${path}`, {
    method,
    headers: { 'x-dev-user': user, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  return { status: response.status, json: text === '' ? null : JSON.parse(text) }
}

const createAccount = async (
  user: string,
  input: { name: string; targetCents?: number; goalEnabled?: boolean; initialBalanceCents?: number },
) => {
  const result = await api(user, 'POST', '/api/accounts', {
    targetCents: 0,
    goalEnabled: false,
    ...input,
  })
  expect(result.status).toBe(201)
  return result.json.account as { id: string; balanceCents: number; [key: string]: unknown }
}

const balanceOf = async (user: string, id: string): Promise<number> =>
  (await api(user, 'GET', `/api/accounts/${id}`)).json.account.balanceCents

describe('auth', () => {
  it('reports the dev user from x-dev-user, ?as=, or DEV_USER_EMAIL', async () => {
    expect((await api('Alice@Example.com', 'GET', '/api/me')).json).toEqual({ email: 'alice@example.com' })
    const viaQuery = await SELF.fetch(`${BASE}/api/me?as=bob@example.com`)
    expect(await viaQuery.json()).toEqual({ email: 'bob@example.com' })
    const fallback = await SELF.fetch(`${BASE}/api/me`)
    expect(await fallback.json()).toEqual({ email: 'owner@grow.local' })
  })

  it('rejects a malformed identity', async () => {
    const result = await api('not-an-email', 'GET', '/api/accounts')
    expect(result.status).toBe(401)
    expect(result.json.error.code).toBe('Unauthorized')
  })
})

describe('accounts', () => {
  it('creates accounts with an initial balance and lists them newest first', async () => {
    const user = freshUser()
    const first = await createAccount(user, { name: '  Vacation ', targetCents: 500_000, goalEnabled: true, initialBalanceCents: 12_345 })
    expect(first).toMatchObject({ name: 'Vacation', targetCents: 500_000, goalEnabled: true, balanceCents: 12_345, archivedAt: null })
    const second = await createAccount(user, { name: 'Emergency' })
    const list = await api(user, 'GET', '/api/accounts')
    expect(list.json.accounts.map((account: { id: string }) => account.id)).toEqual([second.id, first.id])
  })

  it('validates name and goal target', async () => {
    const user = freshUser()
    const noName = await api(user, 'POST', '/api/accounts', { name: '  ', targetCents: 100, goalEnabled: true })
    expect(noName.status).toBe(422)
    expect(noName.json.error).toMatchObject({ code: 'ValidationError', field: 'name' })
    const noTarget = await api(user, 'POST', '/api/accounts', { name: 'Car', targetCents: 0, goalEnabled: true })
    expect(noTarget.status).toBe(422)
    expect(noTarget.json.error.field).toBe('targetCents')
    const floatCents = await api(user, 'POST', '/api/accounts', { name: 'Car', targetCents: 10.5, goalEnabled: true })
    expect(floatCents.status).toBe(400)
  })

  it('patches fields and keeps the rest', async () => {
    const user = freshUser()
    const account = await createAccount(user, { name: 'Car', targetCents: 100_00, goalEnabled: true })
    const patched = await api(user, 'PATCH', `/api/accounts/${account.id}`, { name: 'New Car' })
    expect(patched.json.account).toMatchObject({ name: 'New Car', targetCents: 100_00, goalEnabled: true })
    const disabled = await api(user, 'PATCH', `/api/accounts/${account.id}`, { goalEnabled: false, targetCents: 0 })
    expect(disabled.json.account).toMatchObject({ goalEnabled: false, targetCents: 0 })
    expect((await api(user, 'PATCH', '/api/accounts/missing', { name: 'x' })).status).toBe(404)
  })

  it('archives and unarchives', async () => {
    const user = freshUser()
    const account = await createAccount(user, { name: 'Old', initialBalanceCents: 1_000 })
    const archived = await api(user, 'POST', `/api/accounts/${account.id}/archive`)
    expect(typeof archived.json.account.archivedAt).toBe('number')
    expect((await api(user, 'GET', '/api/accounts')).json.accounts).toHaveLength(0)
    expect((await api(user, 'GET', '/api/accounts/archived')).json.accounts).toHaveLength(1)
    expect((await api(user, 'GET', '/api/summary')).json).toEqual({ totalBalanceCents: 0, activeAccountCount: 0, archivedAccountCount: 1 })
    const deposit = await api(user, 'POST', '/api/transactions', { type: 'deposit', accountId: account.id, amountCents: 1 })
    expect(deposit.status).toBe(422)
    const restored = await api(user, 'POST', `/api/accounts/${account.id}/unarchive`)
    expect(restored.json.account.archivedAt).toBeNull()
    expect((await api(user, 'GET', '/api/summary')).json.totalBalanceCents).toBe(1_000)
  })

  it('deletes an account with its transactions; a transfer into it becomes a withdrawal from the source', async () => {
    const user = freshUser()
    const source = await createAccount(user, { name: 'Source', initialBalanceCents: 5_000 })
    const doomed = await createAccount(user, { name: 'Doomed', initialBalanceCents: 1_000 })
    await api(user, 'POST', '/api/transactions', { type: 'transfer', accountId: source.id, relatedAccountId: doomed.id, amountCents: 2_000 })
    expect((await api(user, 'DELETE', `/api/accounts/${doomed.id}`)).json).toEqual({ id: doomed.id })
    expect((await api(user, 'GET', `/api/accounts/${doomed.id}`)).status).toBe(404)
    const transactions = (await api(user, 'GET', `/api/accounts/${source.id}/transactions`)).json.transactions
    expect(transactions.map((transaction: { type: string }) => transaction.type)).toEqual(['withdrawal', 'deposit'])
    expect(transactions[0]).toMatchObject({ accountId: source.id, amountCents: 2_000, relatedAccountId: null })
    expect(await balanceOf(user, source.id)).toBe(3_000)
    const exported = (await api(user, 'GET', '/api/export')).json
    expect(exported.transactions).toHaveLength(2)
  })
})

describe('transactions and balances', () => {
  it('computes balances from deposits, withdrawals, and transfers in both directions', async () => {
    const user = freshUser()
    const a = await createAccount(user, { name: 'A', initialBalanceCents: 10_000 })
    const b = await createAccount(user, { name: 'B' })
    await api(user, 'POST', '/api/transactions', { type: 'deposit', accountId: b.id, amountCents: 1_99 })
    await api(user, 'POST', '/api/transactions', { type: 'withdrawal', accountId: a.id, amountCents: 2_50 })
    const transfer = await api(user, 'POST', '/api/transactions', { type: 'transfer', accountId: a.id, relatedAccountId: b.id, amountCents: 3_000 })
    expect(transfer.status).toBe(201)
    expect(transfer.json.transaction).toMatchObject({ type: 'transfer', accountId: a.id, relatedAccountId: b.id, amountCents: 3_000 })
    expect(await balanceOf(user, a.id)).toBe(10_000 - 2_50 - 3_000)
    expect(await balanceOf(user, b.id)).toBe(1_99 + 3_000)
    const listed = (await api(user, 'GET', '/api/accounts')).json.accounts
    expect(Object.fromEntries(listed.map((account: { name: string; balanceCents: number }) => [account.name, account.balanceCents]))).toEqual({ A: 6_750, B: 3_199 })
    const bTransactions = (await api(user, 'GET', `/api/accounts/${b.id}/transactions`)).json.transactions
    expect(bTransactions.map((transaction: { type: string }) => transaction.type)).toEqual(['transfer', 'deposit'])
  })

  it('summary includes transfers and excludes archived accounts', async () => {
    const user = freshUser()
    const a = await createAccount(user, { name: 'A', initialBalanceCents: 10_000 })
    const b = await createAccount(user, { name: 'B', initialBalanceCents: 500 })
    await api(user, 'POST', '/api/transactions', { type: 'transfer', accountId: a.id, relatedAccountId: b.id, amountCents: 4_000 })
    expect((await api(user, 'GET', '/api/summary')).json).toEqual({ totalBalanceCents: 10_500, activeAccountCount: 2, archivedAccountCount: 0 })
    await api(user, 'POST', `/api/accounts/${b.id}/archive`)
    expect((await api(user, 'GET', '/api/summary')).json.totalBalanceCents).toBe(6_000)
  })

  it('validates amount, insufficient funds, and transfer accounts', async () => {
    const user = freshUser()
    const a = await createAccount(user, { name: 'A', initialBalanceCents: 1_000 })
    const b = await createAccount(user, { name: 'B' })
    const zero = await api(user, 'POST', '/api/transactions', { type: 'deposit', accountId: a.id, amountCents: 0 })
    expect(zero.json.error).toEqual({ code: 'ValidationError', message: 'Amount must be greater than 0', field: 'amountCents' })
    const overdraw = await api(user, 'POST', '/api/transactions', { type: 'withdrawal', accountId: a.id, amountCents: 1_001 })
    expect(overdraw.json.error.message).toBe('Insufficient funds')
    const exact = await api(user, 'POST', '/api/transactions', { type: 'withdrawal', accountId: a.id, amountCents: 1_000 })
    expect(exact.status).toBe(201)
    const overTransfer = await api(user, 'POST', '/api/transactions', { type: 'transfer', accountId: a.id, relatedAccountId: b.id, amountCents: 1 })
    expect(overTransfer.json.error.message).toBe('Insufficient funds')
    const self = await api(user, 'POST', '/api/transactions', { type: 'transfer', accountId: b.id, relatedAccountId: b.id, amountCents: 1 })
    expect(self.json.error).toMatchObject({ message: 'From and To accounts must be different', field: 'relatedAccountId' })
    const missing = await api(user, 'POST', '/api/transactions', { type: 'transfer', accountId: a.id, relatedAccountId: 'nope', amountCents: 1 })
    expect(missing.status).toBe(404)
    const noDestination = await api(user, 'POST', '/api/transactions', { type: 'transfer', accountId: a.id, amountCents: 1 })
    expect(noDestination.status).toBe(400)
    expect(await balanceOf(user, a.id)).toBe(0)
    expect(await balanceOf(user, b.id)).toBe(0)
  })

  it('deletes a transaction and the balance follows', async () => {
    const user = freshUser()
    const a = await createAccount(user, { name: 'A' })
    const deposit = await api(user, 'POST', '/api/transactions', { type: 'deposit', accountId: a.id, amountCents: 700 })
    expect(await balanceOf(user, a.id)).toBe(700)
    expect((await api(user, 'DELETE', `/api/transactions/${deposit.json.transaction.id}`)).status).toBe(200)
    expect(await balanceOf(user, a.id)).toBe(0)
    expect((await api(user, 'DELETE', `/api/transactions/${deposit.json.transaction.id}`)).status).toBe(404)
  })
})

describe('import / export', () => {
  it('round-trips an export into another person atomically and idempotently', async () => {
    const owner = freshUser()
    const a = await createAccount(owner, { name: 'A', targetCents: 9_000, goalEnabled: true, initialBalanceCents: 5_000 })
    const b = await createAccount(owner, { name: 'B' })
    await api(owner, 'POST', '/api/transactions', { type: 'transfer', accountId: a.id, relatedAccountId: b.id, amountCents: 1_500 })
    await api(owner, 'POST', `/api/accounts/${b.id}/archive`)
    const exported = (await api(owner, 'GET', '/api/export')).json
    expect(exported).toMatchObject({ format: 'grow-export', version: 1 })
    expect(exported.accounts).toHaveLength(2)
    expect(exported.transactions).toHaveLength(2)

    const other = freshUser()
    const first = await api(other, 'POST', '/api/import', exported)
    expect(first.json).toEqual({
      accounts: { inserted: 2, updated: 0, unchanged: 0 },
      transactions: { inserted: 2, updated: 0, unchanged: 0 },
    })
    const again = await api(other, 'POST', '/api/import', exported)
    expect(again.json).toEqual({
      accounts: { inserted: 0, updated: 0, unchanged: 2 },
      transactions: { inserted: 0, updated: 0, unchanged: 2 },
    })
    expect(await balanceOf(other, a.id)).toBe(3_500)
    expect((await api(other, 'GET', '/api/accounts/archived')).json.accounts[0].balanceCents).toBe(1_500)

    const renamed = {
      ...exported,
      accounts: exported.accounts.map((row: { id: string; updated_at: number }) =>
        row.id === a.id ? { ...row, name: 'A renamed', updated_at: row.updated_at + 1 } : row,
      ),
    }
    const update = await api(other, 'POST', '/api/import', renamed)
    expect(update.json.accounts).toEqual({ inserted: 0, updated: 1, unchanged: 1 })
    expect((await api(other, 'GET', `/api/accounts/${a.id}`)).json.account.name).toBe('A renamed')
  })

  it('rejects the whole import when a transaction references an unknown account', async () => {
    const user = freshUser()
    const now = Date.now()
    const document = {
      format: 'grow-export',
      version: 1,
      exportedAt: now,
      accounts: [{ id: 'acc-1', name: 'One', target_amount: 0, goal_enabled: 0, archived_at: null, created_at: now, updated_at: now }],
      transactions: [
        { id: 'tx-1', account_id: 'acc-1', amount: 100, type: 'deposit', related_account_id: null, created_at: now, updated_at: now },
        { id: 'tx-2', account_id: 'ghost', amount: 100, type: 'deposit', related_account_id: null, created_at: now, updated_at: now },
      ],
    }
    const result = await api(user, 'POST', '/api/import', document)
    expect(result.status).toBe(422)
    expect((await api(user, 'GET', '/api/accounts')).json.accounts).toHaveLength(0)
    const badShape = await api(user, 'POST', '/api/import', { ...document, version: 2 })
    expect(badShape.status).toBe(400)
  })
})

describe('isolation', () => {
  it('keeps each person in their own Durable Object', async () => {
    const owner = freshUser()
    const spouse = freshUser()
    const ownerAccount = await createAccount(owner, { name: 'Mine', initialBalanceCents: 100 })
    await createAccount(spouse, { name: 'Theirs' })
    expect((await api(owner, 'GET', '/api/accounts')).json.accounts.map((account: { name: string }) => account.name)).toEqual(['Mine'])
    expect((await api(spouse, 'GET', '/api/accounts')).json.accounts.map((account: { name: string }) => account.name)).toEqual(['Theirs'])
    expect((await api(spouse, 'GET', `/api/accounts/${ownerAccount.id}`)).status).toBe(404)
    const crossDeposit = await api(spouse, 'POST', '/api/transactions', { type: 'deposit', accountId: ownerAccount.id, amountCents: 1 })
    expect(crossDeposit.status).toBe(404)
    expect((await api(spouse, 'GET', '/api/summary')).json.totalBalanceCents).toBe(0)
  })
})

describe('routing', () => {
  it('rejects a non-upgrade GET /api/live with 400 and 404s unknown routes', async () => {
    const user = freshUser()
    const live = await api(user, 'GET', '/api/live')
    expect(live.status).toBe(400)
    expect(live.json.error.code).toBe('BadRequest')
    expect((await api(user, 'GET', '/api/nope')).status).toBe(404)
  })
})
