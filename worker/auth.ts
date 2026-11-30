import { createRemoteJWKSet, jwtVerify } from 'jose'

/**
 * The only place the Worker decides who is calling.
 *
 * - Production (anything but `ENVIRONMENT=development`): requires a Cloudflare
 *   Access JWT in the `Cf-Access-Jwt-Assertion` header (falls back to the
 *   `CF_Authorization` cookie), verified against
 *   `https://<TEAM_DOMAIN>/cdn-cgi/access/certs` with audience `POLICY_AUD`.
 *   The verified `email` claim is the identity.
 * - Development: `?as=<email>` query param, else `x-dev-user` header, else the
 *   `DEV_USER_EMAIL` var.
 *
 * Emails are trimmed and lower-cased; each email gets its own Durable Object.
 * Returns `null` when the caller is not authenticated.
 */
export const getUserEmail = async (request: Request, env: Env): Promise<string | null> => {
  if (env.ENVIRONMENT === 'development') {
    const url = new URL(request.url)
    const devEmail =
      url.searchParams.get('as') ?? request.headers.get('x-dev-user') ?? env.DEV_USER_EMAIL
    return normalizeEmail(devEmail)
  }
  return verifyAccessJwt(request, env)
}

const normalizeEmail = (email: string | null | undefined): string | null => {
  const trimmed = (email ?? '').trim().toLowerCase()
  return trimmed.includes('@') ? trimmed : null
}

const jwksByTeamDomain = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

const teamOrigin = (teamDomain: string): string =>
  `https://${teamDomain.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`

const jwksFor = (origin: string) => {
  const existing = jwksByTeamDomain.get(origin)
  if (existing !== undefined) {
    return existing
  }
  const jwks = createRemoteJWKSet(new URL(`${origin}/cdn-cgi/access/certs`))
  jwksByTeamDomain.set(origin, jwks)
  return jwks
}

const readAccessToken = (request: Request): string | null => {
  const header = request.headers.get('cf-access-jwt-assertion')
  if (header !== null && header !== '') {
    return header
  }
  const cookie = request.headers.get('cookie') ?? ''
  const match = /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(cookie)
  return match?.[1] ?? null
}

const verifyAccessJwt = async (request: Request, env: Env): Promise<string | null> => {
  const token = readAccessToken(request)
  if (token === null || env.TEAM_DOMAIN === '' || env.POLICY_AUD === '') {
    return null
  }
  const origin = teamOrigin(env.TEAM_DOMAIN)
  try {
    const { payload } = await jwtVerify(token, jwksFor(origin), {
      issuer: origin,
      audience: env.POLICY_AUD,
    })
    return normalizeEmail(typeof payload.email === 'string' ? payload.email : null)
  } catch {
    return null
  }
}
