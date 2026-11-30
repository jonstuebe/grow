import { Effect, Option, Queue, Stream } from 'effect'

import { ApiPath } from '../shared/api'
import { readDevUser } from './api'

/**
 * Live updates from `GET /api/live` (see worker/live.ts) as a Stream for
 * Foldkit subscriptions. It emits one `LiveChange` whenever this person's data
 * changed on the server (from any tab or device, this one included), and also
 * after a dropped connection comes back, because writes may have been missed
 * while it was down. Reacting = re-fetching what the page shows.
 *
 * The socket reconnects forever with exponential backoff (0.5s → 30s, with
 * jitter), pings every 30s so idle proxies keep it open, and closes when the
 * subscription stops (the page is left).
 *
 * Use it from a page's `subscriptions` (see the "Live updates" note in
 * docs/ARCHITECTURE.md):
 *
 * ```ts
 * homeLive: entry({}, {
 *   modelToDependencies: () => ({}),
 *   dependenciesToStream: () => Live.changes.pipe(Stream.map(() => Message.ChangedRemotely())),
 * }),
 * ```
 */

export type LiveChange = {
  readonly reason: 'changed' | 'reconnected'
  readonly at: number
}

const PING_INTERVAL_MS = 30_000
const BACKOFF_BASE_MS = 500
const BACKOFF_MAX_MS = 30_000

/** Delay before reconnect attempt `attempt` (0-based), before jitter. */
export const backoffDelayMs = (attempt: number): number =>
  Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt))

/** `ws(s)://<host>/api/live[?as=<dev user>]` for the current page. */
export const liveUrl = (location: { readonly protocol: string; readonly host: string }, maybeDevUser: Option.Option<string>): string => {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const query = Option.match(maybeDevUser, {
    onNone: () => '',
    onSome: (email) => `?as=${encodeURIComponent(email)}`,
  })
  return `${scheme}//${location.host}${ApiPath.live}${query}`
}

/** Parses a server frame; `None` for anything that is not a change event. */
export const parseLiveFrame = (data: unknown): Option.Option<number> => {
  if (typeof data !== 'string') {
    return Option.none()
  }
  try {
    const parsed: unknown = JSON.parse(data)
    if (typeof parsed === 'object' && parsed !== null && (parsed as { type?: unknown }).type === 'changed') {
      const at = (parsed as { at?: unknown }).at
      return Option.some(typeof at === 'number' ? at : Date.now())
    }
  } catch {
    // `pong` and other non-JSON frames.
  }
  return Option.none()
}

/** Every remote change for the signed-in person. Never fails, never ends. */
export const changes: Stream.Stream<LiveChange> = Stream.callback<LiveChange>((queue) =>
  Effect.gen(function* () {
    const url = liveUrl(globalThis.location, yield* readDevUser)

    let socket: WebSocket | undefined
    let pingTimer: ReturnType<typeof setInterval> | undefined
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let attempt = 0
    let hasConnected = false
    let stopped = false

    const clearTimers = (): void => {
      clearInterval(pingTimer)
      clearTimeout(retryTimer)
      pingTimer = undefined
      retryTimer = undefined
    }

    const scheduleReconnect = (): void => {
      if (stopped || retryTimer !== undefined) {
        return
      }
      const delay = backoffDelayMs(attempt) * (0.75 + Math.random() * 0.5)
      attempt += 1
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        connect()
      }, delay)
    }

    const connect = (): void => {
      if (stopped) {
        return
      }
      const current = new WebSocket(url)
      socket = current
      current.addEventListener('open', () => {
        attempt = 0
        if (hasConnected) {
          Queue.offerUnsafe(queue, { reason: 'reconnected', at: Date.now() })
        }
        hasConnected = true
        clearInterval(pingTimer)
        pingTimer = setInterval(() => {
          if (current.readyState === WebSocket.OPEN) {
            current.send('ping')
          }
        }, PING_INTERVAL_MS)
      })
      current.addEventListener('message', (event) => {
        Option.match(parseLiveFrame(event.data), {
          onNone: () => {},
          onSome: (at) => {
            Queue.offerUnsafe(queue, { reason: 'changed', at })
          },
        })
      })
      current.addEventListener('close', () => {
        if (socket !== current) {
          return
        }
        clearInterval(pingTimer)
        pingTimer = undefined
        scheduleReconnect()
      })
      // An `error` is always followed by `close`, which reconnects.
    }

    // Reconnect right away when the device comes back online or the tab is
    // shown again, instead of waiting out a long backoff.
    const wakeUp = (): void => {
      if (stopped || document.visibilityState === 'hidden') {
        return
      }
      if (socket === undefined || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
        clearTimeout(retryTimer)
        retryTimer = undefined
        attempt = 0
        connect()
      }
    }
    globalThis.addEventListener('online', wakeUp)
    document.addEventListener('visibilitychange', wakeUp)

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        stopped = true
        clearTimers()
        globalThis.removeEventListener('online', wakeUp)
        document.removeEventListener('visibilitychange', wakeUp)
        socket?.close(1000, 'unsubscribed')
        socket = undefined
      }),
    )

    connect()
  }),
)
