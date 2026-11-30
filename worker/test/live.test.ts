import { SELF } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'

const BASE = 'https://grow.test'

const freshUser = (): string => `live-${crypto.randomUUID()}@grow.test`

const api = async (user: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
  const response = await SELF.fetch(`${BASE}${path}`, {
    method,
    headers: { 'x-dev-user': user, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  return { status: response.status, json: text === '' ? null : JSON.parse(text) }
}

type Socket = { ws: WebSocket; messages: Array<string>; next: (timeoutMs?: number) => Promise<string | null> }

/** Opens /api/live for `user` (identity via ?as=, as the browser client does). */
const openLive = async (user: string): Promise<Socket> => {
  const response = await SELF.fetch(`${BASE}/api/live?as=${encodeURIComponent(user)}`, {
    headers: { upgrade: 'websocket' },
  })
  expect(response.status).toBe(101)
  const ws = response.webSocket
  if (ws === null) {
    throw new Error('no webSocket on 101 response')
  }
  ws.accept()
  const messages: Array<string> = []
  const waiters: Array<(message: string) => void> = []
  ws.addEventListener('message', (event) => {
    const data = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data as ArrayBuffer)
    const waiter = waiters.shift()
    if (waiter === undefined) {
      messages.push(data)
    } else {
      waiter(data)
    }
  })
  const next = (timeoutMs = 1000): Promise<string | null> => {
    const queued = messages.shift()
    if (queued !== undefined) {
      return Promise.resolve(queued)
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const index = waiters.indexOf(waiter)
        if (index >= 0) waiters.splice(index, 1)
        resolve(null)
      }, timeoutMs)
      const waiter = (message: string): void => {
        clearTimeout(timer)
        resolve(message)
      }
      waiters.push(waiter)
    })
  }
  return { ws, messages, next }
}

const createAccount = async (user: string, name: string): Promise<string> => {
  const result = await api(user, 'POST', '/api/accounts', { name, targetCents: 0, goalEnabled: false })
  expect(result.status).toBe(201)
  return result.json.account.id
}

describe('/api/live', () => {
  it('rejects a request without a WebSocket upgrade', async () => {
    const result = await api(freshUser(), 'GET', '/api/live')
    expect(result.status).toBe(400)
    expect(result.json.error.code).toBe('BadRequest')
  })

  it('sends "changed" to the person\'s socket after a deposit', async () => {
    const user = freshUser()
    const accountId = await createAccount(user, 'Trip')
    const live = await openLive(user)

    const before = Date.now()
    const deposit = await api(user, 'POST', '/api/transactions', { type: 'deposit', accountId, amountCents: 2500 })
    expect(deposit.status).toBe(201)

    const message = await live.next()
    expect(message).not.toBeNull()
    const event = JSON.parse(message ?? '{}')
    expect(event.type).toBe('changed')
    expect(event.at).toBeGreaterThanOrEqual(before)
    live.ws.close(1000)
  })

  it('reaches every socket of the same person', async () => {
    const user = freshUser()
    const first = await openLive(user)
    const second = await openLive(user)
    await createAccount(user, 'Car')
    expect(JSON.parse((await first.next()) ?? '{}').type).toBe('changed')
    expect(JSON.parse((await second.next()) ?? '{}').type).toBe('changed')
    first.ws.close(1000)
    second.ws.close(1000)
  })

  it('does not tell another person', async () => {
    const owner = freshUser()
    const other = freshUser()
    const accountId = await createAccount(owner, 'House')
    const ownerLive = await openLive(owner)
    const otherLive = await openLive(other)

    await api(owner, 'POST', '/api/transactions', { type: 'deposit', accountId, amountCents: 100 })

    expect(await ownerLive.next()).not.toBeNull()
    expect(await otherLive.next(300)).toBeNull()
    ownerLive.ws.close(1000)
    otherLive.ws.close(1000)
  })

  it('does not broadcast reads or failed writes', async () => {
    const user = freshUser()
    const accountId = await createAccount(user, 'Fund')
    const live = await openLive(user)

    await api(user, 'GET', '/api/accounts')
    const failed = await api(user, 'POST', '/api/transactions', { type: 'withdrawal', accountId, amountCents: 999 })
    expect(failed.status).toBe(422)

    expect(await live.next(300)).toBeNull()
    live.ws.close(1000)
  })

  it('answers "ping" with "pong"', async () => {
    const live = await openLive(freshUser())
    live.ws.send('ping')
    expect(await live.next()).toBe('pong')
    live.ws.close(1000)
  })
})
