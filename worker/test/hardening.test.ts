import { SELF } from 'cloudflare:test'
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose'
import { describe, expect, it } from 'vitest'

import { MAX_INPUT_CENTS } from '../../src/shared/money'
import { getUserEmail, verifyAccessToken } from '../auth'

/**
 * Regression tests for the correctness review fixes (M1–M4, L1–L7). Each
 * `describe` names the finding it covers.
 */

const BASE = 'https://grow.test'

const freshUser = (): string => `hardening-${crypto.randomUUID()}@grow.test`

const api = async (
  user: string,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<{ status: number; json: any }> => {
  const response = await SELF.fetch(`${BASE}${path}`, {
    method,
    headers: {
      'x-dev-user': user,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...extraHeaders,
    },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  })
  const text = await response.text()
  return { status: response.status, json: text === '' ? null : JSON.parse(text) }
}

const createAccount = async (user: string, name: string, initialBalanceCents = 0): Promise<string> => {
  const result = await api(user, 'POST', '/api/accounts', {
    name,
    targetCents: 0,
    goalEnabled: false,
    ...(initialBalanceCents > 0 ? { initialBalanceCents } : {}),
  })
  expect(result.status).toBe(201)
  return result.json.account.id
}

const transact = (user: string, body: Record<string, unknown>) => api(user, 'POST', '/api/transactions', body)

const balanceOf = async (user: string, id: string): Promise<number> =>
  (await api(user, 'GET', `/api/accounts/${id}`)).json.account.balanceCents

const totalBalance = async (user: string): Promise<number> =>
  (await api(user, 'GET', '/api/summary')).json.totalBalanceCents

const now = 1_760_000_000_000

const accountRow = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: id,
  target_amount: 0,
  goal_enabled: 0,
  archived_at: null,
  created_at: now,
  updated_at: now,
  ...overrides,
})

const txRow = (id: string, accountId: string, type: string, amount: number, related: string | null = null, overrides: Record<string, unknown> = {}) => ({
  id,
  account_id: accountId,
  amount,
  type,
  related_account_id: related,
  created_at: now,
  updated_at: now,
  ...overrides,
})

const exportDoc = (accounts: Array<unknown>, transactions: Array<unknown>) => ({
  format: 'grow-export',
  version: 1,
  exportedAt: now,
  accounts,
  transactions,
})

describe('M1: deleting an account leaves every other balance unchanged', () => {
  it('turns transfers out of it into deposits on the destination, and transfers in into withdrawals from the source', async () => {
    const user = freshUser()
    const a = await createAccount(user, 'A', 10_000)
    const b = await createAccount(user, 'B')
    const c = await createAccount(user, 'C', 3_000)
    expect((await transact(user, { type: 'transfer', accountId: a, relatedAccountId: b, amountCents: 5_000 })).status).toBe(201)
    expect((await transact(user, { type: 'withdrawal', accountId: b, amountCents: 5_000 })).status).toBe(201)
    expect((await transact(user, { type: 'transfer', accountId: c, relatedAccountId: a, amountCents: 1_000 })).status).toBe(201)
    const before = { b: await balanceOf(user, b), c: await balanceOf(user, c) }
    expect(before).toEqual({ b: 0, c: 2_000 })

    expect((await api(user, 'DELETE', `/api/accounts/${a}`)).status).toBe(200)

    expect(await balanceOf(user, b)).toBe(before.b)
    expect(await balanceOf(user, c)).toBe(before.c)
    expect(await totalBalance(user)).toBe(before.b + before.c)
    const bHistory = (await api(user, 'GET', `/api/accounts/${b}/transactions`)).json.transactions
    expect(bHistory.map((t: { type: string }) => t.type).sort()).toEqual(['deposit', 'withdrawal'])
    expect(bHistory.find((t: { type: string }) => t.type === 'deposit')).toMatchObject({ accountId: b, amountCents: 5_000, relatedAccountId: null })
    const cHistory = (await api(user, 'GET', `/api/accounts/${c}/transactions`)).json.transactions
    expect(cHistory.find((t: { amountCents: number }) => t.amountCents === 1_000)).toMatchObject({ type: 'withdrawal', accountId: c, relatedAccountId: null })
    const exported = (await api(user, 'GET', '/api/export')).json
    expect(exported.transactions.some((t: { account_id: string; related_account_id: string | null }) => t.account_id === a || t.related_account_id === a)).toBe(false)
  })
})

describe('M2: deleting a transaction', () => {
  it('refuses when it would make a balance negative, and rolls back', async () => {
    const user = freshUser()
    const a = await createAccount(user, 'A')
    const deposit = (await transact(user, { type: 'deposit', accountId: a, amountCents: 10_000 })).json.transaction
    await transact(user, { type: 'withdrawal', accountId: a, amountCents: 8_000 })
    const refused = await api(user, 'DELETE', `/api/transactions/${deposit.id}`)
    expect(refused.status).toBe(422)
    expect(refused.json.error).toMatchObject({ code: 'ValidationError', message: 'This would make the balance negative' })
    expect(await balanceOf(user, a)).toBe(2_000)
  })

  it('refuses deleting a transfer the destination has already spent', async () => {
    const user = freshUser()
    const a = await createAccount(user, 'A', 5_000)
    const b = await createAccount(user, 'B')
    const transfer = (await transact(user, { type: 'transfer', accountId: a, relatedAccountId: b, amountCents: 5_000 })).json.transaction
    await transact(user, { type: 'withdrawal', accountId: b, amountCents: 4_000 })
    const refused = await api(user, 'DELETE', `/api/transactions/${transfer.id}`)
    expect(refused.json.error.message).toBe('This would make the balance negative')
    expect([await balanceOf(user, a), await balanceOf(user, b)]).toEqual([0, 1_000])
  })

  it('allows deletes that keep balances at or above zero (undo a withdrawal, undo the newest deposit)', async () => {
    const user = freshUser()
    const a = await createAccount(user, 'A', 1_000)
    const withdrawal = (await transact(user, { type: 'withdrawal', accountId: a, amountCents: 1_000 })).json.transaction
    expect((await api(user, 'DELETE', `/api/transactions/${withdrawal.id}`)).status).toBe(200)
    const deposit = (await transact(user, { type: 'deposit', accountId: a, amountCents: 50 })).json.transaction
    expect((await api(user, 'DELETE', `/api/transactions/${deposit.id}`)).status).toBe(200)
    expect(await balanceOf(user, a)).toBe(1_000)
  })

  it('refuses when an affected account is archived', async () => {
    const user = freshUser()
    const a = await createAccount(user, 'A', 1_000)
    const b = await createAccount(user, 'B')
    const transfer = (await transact(user, { type: 'transfer', accountId: a, relatedAccountId: b, amountCents: 100 })).json.transaction
    await api(user, 'POST', `/api/accounts/${a}/archive`)
    const refused = await api(user, 'DELETE', `/api/transactions/${transfer.id}`)
    expect(refused.status).toBe(422)
    expect(refused.json.error.message).toBe('This account is archived')
    expect(await balanceOf(user, b)).toBe(100)
  })
})

describe('M3: import validation and balance math', () => {
  it('counts a deposit/withdrawal only for its own account (BALANCE_SQL) and refuses rows naming a second account', async () => {
    const user = freshUser()
    const bad = exportDoc([accountRow('a'), accountRow('c')], [txRow('t1', 'a', 'deposit', 5_000), txRow('t2', 'c', 'deposit', 3_000, 'a')])
    const refused = await api(user, 'POST', '/api/import', bad)
    expect(refused.status).toBe(422)
    expect(refused.json.error.message).toMatch(/names a second account/)
    expect((await api(user, 'GET', '/api/accounts')).json.accounts).toHaveLength(0)
  })

  it.each([
    ['self-transfer', exportDoc([accountRow('a')], [txRow('t1', 'a', 'deposit', 100), txRow('t2', 'a', 'transfer', 50, 'a')]), /to itself/],
    ['goal without amount', exportDoc([accountRow('a', { goal_enabled: 1, target_amount: 0 })], []), /goal but no goal amount/],
    ['negative target', exportDoc([accountRow('a', { target_amount: -1 })], []), /invalid goal amount/],
    ['empty name', exportDoc([accountRow('a', { name: '   ' })], []), /no name/],
    ['duplicate account id', exportDoc([accountRow('a'), accountRow('a')], []), /more than once/],
    ['duplicate transaction id', exportDoc([accountRow('a')], [txRow('t', 'a', 'deposit', 1), txRow('t', 'a', 'deposit', 2)]), /more than once/],
    ['amount over cap', exportDoc([accountRow('a')], [txRow('t', 'a', 'deposit', MAX_INPUT_CENTS + 1)]), /too large/],
    ['target over cap', exportDoc([accountRow('a', { target_amount: MAX_INPUT_CENTS + 1, goal_enabled: 1 })], []), /invalid goal amount/],
    ['negative resulting balance', exportDoc([accountRow('a')], [txRow('t', 'a', 'withdrawal', 1)]), /negative/],
  ])('rejects %s and imports nothing', async (_label, document, message) => {
    const user = freshUser()
    const result = await api(user, 'POST', '/api/import', document)
    expect(result.status).toBe(422)
    expect(result.json.error.message).toMatch(message)
    expect((await api(user, 'GET', '/api/export')).json.accounts).toHaveLength(0)
  })

  it('rejects an import whose update would make an existing balance negative, keeping prior data', async () => {
    const user = freshUser()
    const ok = exportDoc([accountRow('a')], [txRow('t1', 'a', 'deposit', 1_000), txRow('t2', 'a', 'withdrawal', 500)])
    expect((await api(user, 'POST', '/api/import', ok)).status).toBe(200)
    const shrink = exportDoc([], [txRow('t1', 'a', 'deposit', 100, null, { updated_at: now + 1 })])
    const refused = await api(user, 'POST', '/api/import', shrink)
    expect(refused.status).toBe(422)
    expect(await balanceOf(user, 'a')).toBe(500)
  })
})

describe('M4: cross-site and content-type guard', () => {
  it('rejects a text/plain body with 415 (form-style CSRF)', async () => {
    const user = freshUser()
    const result = await api(user, 'POST', '/api/accounts', JSON.stringify({ name: 'X', targetCents: 0, goalEnabled: false }), {
      'content-type': 'text/plain',
    })
    expect(result.status).toBe(415)
    expect((await api(user, 'GET', '/api/accounts')).json.accounts).toHaveLength(0)
  })

  it('rejects a body with no content type, but allows bodyless POST/DELETE', async () => {
    const user = freshUser()
    const response = await SELF.fetch(`${BASE}/api/import`, {
      method: 'POST',
      headers: { 'x-dev-user': user, 'content-length': '2' },
      body: new Blob(['{}']),
    })
    expect(response.status).toBe(415)
    const id = await createAccount(user, 'A')
    expect((await api(user, 'POST', `/api/accounts/${id}/archive`)).status).toBe(200)
    expect((await api(user, 'DELETE', `/api/accounts/${id}`)).status).toBe(200)
  })

  it('accepts application/json with a charset parameter', async () => {
    const user = freshUser()
    const result = await api(user, 'POST', '/api/accounts', { name: 'X', targetCents: 0, goalEnabled: false }, {
      'content-type': 'application/json; charset=utf-8',
    })
    expect(result.status).toBe(201)
  })

  it('rejects a foreign Origin or Sec-Fetch-Site: cross-site with 403, allows same-origin', async () => {
    const user = freshUser()
    const body = { name: 'X', targetCents: 0, goalEnabled: false }
    expect((await api(user, 'POST', '/api/accounts', body, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await api(user, 'POST', '/api/accounts', body, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await api(user, 'POST', '/api/accounts', body, { origin: BASE, 'sec-fetch-site': 'same-origin' })).status).toBe(201)
    expect((await api(user, 'GET', '/api/accounts', undefined, { origin: 'https://evil.example' })).status).toBe(200)
  })

  it('rejects a cross-site /api/live upgrade', async () => {
    const user = freshUser()
    const foreign = await SELF.fetch(`${BASE}/api/live?as=${encodeURIComponent(user)}`, {
      headers: { upgrade: 'websocket', origin: 'https://evil.example' },
    })
    expect(foreign.status).toBe(403)
    const same = await SELF.fetch(`${BASE}/api/live?as=${encodeURIComponent(user)}`, {
      headers: { upgrade: 'websocket', origin: BASE },
    })
    expect(same.status).toBe(101)
    same.webSocket?.accept()
    same.webSocket?.close(1000, 'done')
  })
})

describe('L4: server-side amount cap', () => {
  it('rejects amounts and targets above MAX_INPUT_CENTS', async () => {
    const user = freshUser()
    const a = await createAccount(user, 'A')
    const big = await transact(user, { type: 'deposit', accountId: a, amountCents: MAX_INPUT_CENTS + 1 })
    expect(big.status).toBe(422)
    expect(big.json.error).toMatchObject({ field: 'amountCents', message: 'Amount is too large' })
    expect((await transact(user, { type: 'deposit', accountId: a, amountCents: MAX_INPUT_CENTS })).status).toBe(201)
    const target = await api(user, 'POST', '/api/accounts', { name: 'B', targetCents: MAX_INPUT_CENTS + 1, goalEnabled: true })
    expect(target.json.error.field).toBe('targetCents')
    const initial = await api(user, 'POST', '/api/accounts', { name: 'B', targetCents: 0, goalEnabled: false, initialBalanceCents: MAX_INPUT_CENTS + 1 })
    expect(initial.json.error.field).toBe('initialBalanceCents')
    const patch = await api(user, 'PATCH', `/api/accounts/${a}`, { targetCents: MAX_INPUT_CENTS + 1, goalEnabled: true })
    expect(patch.status).toBe(422)
  })
})

describe('L5: malformed percent-encoding', () => {
  it('answers 404, not 500', async () => {
    const result = await api(freshUser(), 'GET', '/api/accounts/%E0%A4%A')
    expect(result.status).toBe(404)
    expect(result.json.error.code).toBe('NotFound')
  })
})

describe('L6: Access JWT verification', () => {
  const env = { TEAM_DOMAIN: 'team.cloudflareaccess.com', POLICY_AUD: 'aud-123' }
  const issuer = 'https://team.cloudflareaccess.com'

  const setup = async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256')
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }
    const keys = createLocalJWKSet({ keys: [jwk] })
    const sign = (claims: Record<string, unknown>, options: { iat?: number; exp?: number; issuer?: string; audience?: string } = {}) => {
      const nowSeconds = Math.floor(Date.now() / 1000)
      return new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(options.issuer ?? issuer)
        .setAudience(options.audience ?? env.POLICY_AUD)
        .setIssuedAt(options.iat ?? nowSeconds)
        .setExpirationTime(options.exp ?? nowSeconds + 600)
        .sign(privateKey)
    }
    return { keys, sign }
  }

  it('accepts a valid RS256 token and normalizes the email', async () => {
    const { keys, sign } = await setup()
    expect(await verifyAccessToken(await sign({ email: 'Me@Example.com' }), env, keys)).toBe('me@example.com')
  })

  it('tolerates 5s of clock skew but not more', async () => {
    const { keys, sign } = await setup()
    const nowSeconds = Math.floor(Date.now() / 1000)
    expect(await verifyAccessToken(await sign({ email: 'a@b.c' }, { exp: nowSeconds - 3 }), env, keys)).toBe('a@b.c')
    expect(await verifyAccessToken(await sign({ email: 'a@b.c' }, { exp: nowSeconds - 30 }), env, keys)).toBeNull()
  })

  it('rejects wrong issuer, wrong audience, missing email, and non-RS256 tokens', async () => {
    const { keys, sign } = await setup()
    expect(await verifyAccessToken(await sign({ email: 'a@b.c' }, { issuer: 'https://other.example' }), env, keys)).toBeNull()
    expect(await verifyAccessToken(await sign({ email: 'a@b.c' }, { audience: 'other' }), env, keys)).toBeNull()
    expect(await verifyAccessToken(await sign({}), env, keys)).toBeNull()
    const hs = await new SignJWT({ email: 'a@b.c' })
      .setProtectedHeader({ alg: 'HS256', kid: 'k1' })
      .setIssuer(issuer)
      .setAudience(env.POLICY_AUD)
      .setExpirationTime('10m')
      .sign(new TextEncoder().encode('secret-secret-secret-secret-secret'))
    expect(await verifyAccessToken(hs, env, keys)).toBeNull()
  })

  it('fails closed when TEAM_DOMAIN or POLICY_AUD is unset, and ignores dev overrides in production', async () => {
    const { keys, sign } = await setup()
    const token = await sign({ email: 'a@b.c' })
    expect(await verifyAccessToken(token, { ...env, TEAM_DOMAIN: '' }, keys)).toBeNull()
    expect(await verifyAccessToken(token, { ...env, POLICY_AUD: '' }, keys)).toBeNull()
    const production = { ENVIRONMENT: 'production', DEV_USER_EMAIL: 'dev@grow.local', TEAM_DOMAIN: '', POLICY_AUD: '' } as Env
    const request = new Request(`${BASE}/api/me?as=x@y.z`, { headers: { 'x-dev-user': 'x@y.z' } })
    expect(await getUserEmail(request, production)).toBeNull()
  })
})

describe('L7: archive no-op and import size limit', () => {
  it('re-archiving keeps the original archive time', async () => {
    const user = freshUser()
    const a = await createAccount(user, 'A')
    const first = (await api(user, 'POST', `/api/accounts/${a}/archive`)).json.account
    await new Promise((resolve) => setTimeout(resolve, 5))
    const second = (await api(user, 'POST', `/api/accounts/${a}/archive`)).json.account
    expect(second.archivedAt).toBe(first.archivedAt)
    expect(second.updatedAt).toBe(first.updatedAt)
    const restored = (await api(user, 'POST', `/api/accounts/${a}/unarchive`)).json.account
    const again = (await api(user, 'POST', `/api/accounts/${a}/unarchive`)).json.account
    expect(again.updatedAt).toBe(restored.updatedAt)
  })

  it('rejects an import body over 5 MB with 413', async () => {
    const user = freshUser()
    const padding = 'x'.repeat(5 * 1024 * 1024)
    const result = await api(user, 'POST', '/api/import', `{"format":"grow-export","pad":"${padding}"}`)
    expect(result.status).toBe(413)
    expect((await api(user, 'GET', '/api/accounts')).json.accounts).toHaveLength(0)
  })
})
