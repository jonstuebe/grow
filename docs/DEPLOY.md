# Deploying Grow

Grow runs as one Cloudflare Worker (static client + `/api/*`) with one SQLite
Durable Object per person. Nobody signs in to Grow itself: **Cloudflare Access**
sits in front of the Worker and only lets your two email addresses through, and
the Worker checks Access's signed token on every API call (`worker/auth.ts`).

You need: a Cloudflare account, Zero Trust turned on (the free plan covers up to
50 people), and `bun install` done in this repo.

## 1. Sign in to Wrangler

```sh
bunx wrangler login
bunx wrangler whoami        # confirm the right account
```

## 2. First deploy

```sh
bun run typecheck && bun run test
bun run build               # Vite builds the client and the Worker bundle
bunx wrangler deploy        # uses the config the build wrote (.wrangler/deploy/config.json)
```

The first deploy creates the Worker `grow`, its `USER_DO` Durable Object class
(migration `v1`, SQLite) and a URL like `https://grow.<your-subdomain>.workers.dev`.

At this point the app is deployed but **locked**: `ENVIRONMENT` is `production`
and `TEAM_DOMAIN` / `POLICY_AUD` are empty, so every `/api/*` call answers
`401 Unauthorized`. That's intended; nothing is readable until Access is set up.

## 3. (Optional) Custom domain

If you want `grow.example.com` instead of the workers.dev URL, the domain must be
a zone on your Cloudflare account. Dashboard → **Workers & Pages** → `grow` →
**Settings** → **Domains & Routes** → **Add** → **Custom domain** → `grow.example.com`.

When you use a custom domain, also turn the `workers.dev` route **off** on the
same screen, so there's only one way in. (Even if you forget, a request that
skips Access has no valid token and gets `401`, but one door is simpler.)

## 4. Create the Access application

Dashboard → **Zero Trust** → **Access** → **Applications** → **Add an application**
→ **Self-hosted**.

- **Application name:** Grow
- **Session duration:** whatever you like (e.g. 1 month, so phones don't re-prompt often).
- **Application domain:** the hostname from step 2 or 3, e.g.
  `grow.example.com` or `grow.<your-subdomain>.workers.dev`, with **path empty** so
  the whole site (pages, `/api/*` and the `/api/live` WebSocket) is protected.
- **Identity providers:** "One-time PIN" (email code) works with no setup; add
  Google etc. if you prefer.

**Policy** (on the same flow, or Access → Policies):

- **Policy name:** Grow household
- **Action:** Allow
- **Include** → **Emails** → add exactly your two addresses, e.g.
  `you@example.com` and `spouse@example.com`.

Save. Each email becomes its own person in Grow (its own Durable Object, its own
accounts); emails are lower-cased, so capitalisation doesn't matter.

> Shortcut for workers.dev only: Workers & Pages → `grow` → Settings → Domains &
> Routes → `workers.dev` → **Enable Cloudflare Access** creates the Access app for
> you. Then edit that app's policy to the two emails as above and read its AUD
> tag in step 5.

## 5. Find TEAM_DOMAIN and POLICY_AUD

- **TEAM_DOMAIN**: Zero Trust → **Settings** → **Team name and domain** (older
  dashboards: Settings → Custom Pages). It looks like
  `yourteam.cloudflareaccess.com`. Use just the hostname, no `https://`
  (the Worker tolerates either).
- **POLICY_AUD**: Zero Trust → Access → Applications → **Grow** → **Configure** →
  **Overview** → **Application Audience (AUD) Tag**, a 64-character hex string.

Neither is a secret (the AUD only says which app a token is for; tokens are
verified against Access's public keys), so they're plain vars.

## 6. Set the vars and redeploy

Put them in `wrangler.jsonc` under `vars` so every future deploy keeps them:

```jsonc
"vars": {
  "ENVIRONMENT": "production",
  "DEV_USER_EMAIL": "",
  "TEAM_DOMAIN": "yourteam.cloudflareaccess.com",
  "POLICY_AUD": "3f9c…your-aud-tag…"
}
```

```sh
bun run build && bunx wrangler deploy
```

Don't set them only in the dashboard: `wrangler deploy` replaces dashboard vars
with what's in `wrangler.jsonc` (empty strings), and the app locks again.
If you'd rather not commit them, pass them on every deploy instead:
`bunx wrangler deploy --var TEAM_DOMAIN:yourteam.cloudflareaccess.com --var POLICY_AUD:<aud>`.

Never set `ENVIRONMENT` to `development` in production: that turns on the dev
identity overrides (`?as=`, `x-dev-user`) and skips Access verification.

## 7. Check it

1. Open the app URL in a private window. Access shows its login page; sign in
   with one of the two emails. You land on Grow's home screen.
2. `https://<host>/api/me` in that window shows `{"email":"you@example.com"}`.
3. Sign in with an email that is *not* in the policy: Access refuses before the
   Worker is ever reached.
4. Open the app on two devices as the same person and make a deposit on one: the
   home screen on the other updates within a second (live updates, below).
5. `curl -i https://<host>/api/me` (no cookie) gets Access's login redirect (or
   `401` from the Worker if the request somehow skipped Access).

## What happens on 401

The Worker answers `401 {"error":{"code":"Unauthorized","message":"Not signed in"}}`
when the request has no Access token, the token is expired or forged, its
audience isn't `POLICY_AUD`, or `TEAM_DOMAIN`/`POLICY_AUD` are empty. In the
app that shows as the error state with a Retry button.

In practice a person rarely sees it: Access itself redirects an unauthenticated
*page load* to the login screen before the Worker runs. When an Access session
expires while the app is open, in-app API calls are redirected by Access (which
`fetch` can't follow cross-origin), so screens show "Could not reach the server";
**reloading the page** goes through Access login again and everything works.

If *everyone* gets 401 right after a deploy, the vars are wrong or empty:
check `TEAM_DOMAIN` (hostname of your team, not the app) and that `POLICY_AUD`
is the AUD of *this* application.

## Live updates through Access

`/api/live` is a WebSocket on the same origin. The browser sends the
`CF_Authorization` cookie with the upgrade request, Access validates it like
any other request and adds the `Cf-Access-Jwt-Assertion` header, and the Worker
authenticates the socket exactly like other `/api/*` calls (`getUserEmail`), so a
socket only ever reaches its own person's Durable Object. Nothing extra to
configure, as long as the Access application covers the whole host (empty path).
If the Access session expires, the upgrade is refused; the client keeps retrying
with backoff (up to every 30 s) and recovers after the person reloads and signs
in again. Sockets use Durable Object hibernation, so idle open tabs don't bill
DO duration.

## Local development

Unchanged by any of this: `bun run dev` reads `.dev.vars`
(`ENVIRONMENT=development`, `DEV_USER_EMAIL=owner@grow.local`) and never talks to
Access. See ARCHITECTURE.md → "Signing in as a different person (dev)".
