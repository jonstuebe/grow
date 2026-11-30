import { MeResponse } from '../src/shared/api'
import { getUserEmail } from './auth'
import { guardRequest } from './guard'
import { errorResponse, jsonResponse } from './http'

export { UserDO } from './user-do'

/**
 * Worker entry. Static assets are served by the platform before this runs
 * (see `assets.run_worker_first` in wrangler.jsonc), so only `/api/*` gets
 * here. Flow: cross-site / content-type guard (worker/guard.ts) → authenticate → `/api/me` answered here → everything else is
 * forwarded verbatim to the caller's own Durable Object
 * (`USER_DO.idFromName(email)`), which owns all routing and data.
 */
export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS === undefined
        ? errorResponse('NotFound', 'Not found')
        : env.ASSETS.fetch(request)
    }

    const rejected = guardRequest(request, url)
    if (rejected !== null) {
      return rejected
    }

    const email = await getUserEmail(request, env)
    if (email === null) {
      return errorResponse('Unauthorized', 'Not signed in')
    }

    if (url.pathname === '/api/me') {
      return jsonResponse(MeResponse, { email })
    }

    const stub = env.USER_DO.get(env.USER_DO.idFromName(email))
    return stub.fetch(request)
  },
} satisfies ExportedHandler<Env & { ASSETS?: Fetcher }>
