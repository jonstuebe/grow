import { errorResponse } from './http'

/**
 * Live updates (`GET /api/live`): a WebSocket per open tab, held by that
 * person's own Durable Object with the WebSocket Hibernation API, so an idle
 * socket costs nothing and the DO can sleep between writes.
 *
 * Protocol (server → client, JSON text frames):
 *   `{ "type": "changed", "at": <epoch ms> }` after every successful write.
 * Client → server: the text `ping` is answered with `pong` by the runtime
 * itself (auto-response, the DO is not woken). Anything else is ignored.
 *
 * Auth happens before the request reaches the DO (worker/index.ts →
 * getUserEmail → `USER_DO.idFromName(email)`), so a socket only ever lives in,
 * and hears about, its own person's DO.
 */

export const LIVE_TAG = 'live'
export const LIVE_PING = 'ping'
export const LIVE_PONG = 'pong'

export type LiveEvent = { readonly type: 'changed'; readonly at: number }

/** Accepts a WebSocket upgrade into the hibernation API. */
export const acceptLiveSocket = (ctx: DurableObjectState, request: Request): Response => {
  if (request.method.toUpperCase() !== 'GET') {
    return errorResponse('BadRequest', 'Live updates need a GET WebSocket upgrade')
  }
  if ((request.headers.get('upgrade') ?? '').toLowerCase() !== 'websocket') {
    return errorResponse('BadRequest', 'Expected a WebSocket upgrade (Upgrade: websocket)')
  }
  const pair = new WebSocketPair()
  const [client, server] = [pair[0], pair[1]]
  ctx.acceptWebSocket(server, [LIVE_TAG])
  ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(LIVE_PING, LIVE_PONG))
  return new Response(null, { status: 101, webSocket: client })
}

/** Tells every open socket of this person that their data changed. */
export const broadcastChanged = (ctx: DurableObjectState, at: number = Date.now()): void => {
  const event: LiveEvent = { type: 'changed', at }
  const payload = JSON.stringify(event)
  ctx.getWebSockets(LIVE_TAG).forEach((socket) => {
    try {
      socket.send(payload)
    } catch {
      // Socket already closing; the runtime drops it on close.
    }
  })
}

/** `webSocketMessage`: clients only ping (answered by auto-response); ignore the rest. */
export const onLiveMessage = (_socket: WebSocket, _message: string | ArrayBuffer): void => {}

/** `webSocketClose`: complete the close handshake. */
export const closeLiveSocket = (socket: WebSocket, code: number, reason: string): void => {
  try {
    // 1005/1006 are reserved and may not be sent back.
    socket.close(code === 1005 || code === 1006 ? 1000 : code, reason)
  } catch {
    // Already closed.
  }
}
