import { errorResponse } from './http'

/**
 * Cross-site request protection for `/api/*`, applied before authentication.
 *
 * Access forwards cookie-authenticated requests, so a page on another site
 * could otherwise make the browser POST to the API (e.g. a `text/plain` form
 * whose body happens to be valid JSON). Two independent checks:
 *
 * 1. Origin: state-changing requests (anything but GET/HEAD) and the
 *    `/api/live` WebSocket upgrade are refused (403) when the browser says they
 *    are cross-site (`Sec-Fetch-Site: cross-site`) or sends an `Origin` that is
 *    not this Worker's own origin. Requests without either header (curl, tests)
 *    pass; browsers always send `Origin` on non-GET fetches.
 * 2. Content type: a state-changing request that carries a body must send
 *    `Content-Type: application/json` (415). Bodyless POST/DELETE (archive,
 *    delete) need no content type. JSON forces a CORS preflight, which a
 *    cross-site page cannot pass.
 *
 * Both reuse the `BadRequest` error code with a different HTTP status.
 */
export const guardRequest = (request: Request, url: URL): Response | null => {
  const method = request.method.toUpperCase()
  const isRead = method === 'GET' || method === 'HEAD'
  const isLiveUpgrade = url.pathname === '/api/live'

  if (!isRead || isLiveUpgrade) {
    if (isCrossSite(request, url)) {
      return errorResponse('BadRequest', 'Cross-site requests are not allowed', undefined, 403)
    }
  }

  if (!isRead && !hasJsonBodyOrNone(request)) {
    return errorResponse('BadRequest', 'Request body must be sent as application/json', undefined, 415)
  }

  return null
}

const isCrossSite = (request: Request, url: URL): boolean => {
  if ((request.headers.get('sec-fetch-site') ?? '').toLowerCase() === 'cross-site') {
    return true
  }
  const origin = request.headers.get('origin')
  return origin !== null && origin !== url.origin
}

const hasJsonBodyOrNone = (request: Request): boolean => {
  const contentType = request.headers.get('content-type')
  if (contentType !== null) {
    const mediaType = (contentType.split(';')[0] ?? '').trim().toLowerCase()
    return mediaType === 'application/json'
  }
  const length = request.headers.get('content-length')
  const hasBody = (length !== null && length.trim() !== '0') || request.headers.has('transfer-encoding')
  return !hasBody
}
