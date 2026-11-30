# Grow (web) — Architecture

A web port of the `grow-sqlite` iOS savings-goals app: a **Foldkit** client
(Elm architecture on Effect) served by a **Cloudflare Worker**, with **one
SQLite-backed Durable Object per person**. The server is the source of truth;
there is no offline mode and no peer sync.

```
browser ──/api/*──▶ Worker (worker/index.ts)
                      │  getUserEmail(request, env)   ← Cloudflare Access JWT (prod) / dev user (dev)
                      ▼
                    USER_DO.idFromName(email)  ──▶  UserDO (worker/user-do.ts, SQLite)
browser ──other──▶ static assets (Vite build, SPA fallback to index.html)
```

## Commands

| Command | What it does |
| --- | --- |
| `bun install` | Install dependencies |
| `bun run dev` | Vite dev server: client with HMR **and** the Worker + Durable Object (via `@cloudflare/vite-plugin`). Default port 5173. |
| `PORT=5181 GROW_PERSIST_DIR=.grow-dev/me bun run dev` | Same, on another port with its own local DO storage. **Use this when several agents share the checkout**: pick a unique port and persist dir each. `.grow-dev/` is gitignored. |
| `bun run test` | All tests (Vitest projects: `worker` runs inside workerd via `@cloudflare/vitest-plugin`; `client` runs in happy-dom). `bunx vitest run --project worker` / `--project client` runs one. |
| `bun run typecheck` | `tsc` for the client+shared (`tsconfig.json`) and for the Worker (`worker/tsconfig.json`). |
| `bun run build` | Production build (client assets + Worker bundle). Never deploy from an agent. |

Before handing work back: `bun run typecheck && bun run test` must be clean.

## Signing in as a different person (dev)

`.dev.vars` sets `ENVIRONMENT=development` and `DEV_USER_EMAIL=owner@grow.local`.
In development `getUserEmail` (`worker/auth.ts`) resolves identity in this order:

1. `?as=<email>` query param
2. `x-dev-user: <email>` header
3. `DEV_USER_EMAIL`

In the browser, open **`/?as=spouse@grow.local`** once. The client remembers it
for that tab (sessionStorage, `grow.devUser`) and sends it as `x-dev-user` on
every API call, so in-app navigation keeps the identity. A new tab starts as
the default user again. With curl:

```sh
curl -s localhost:5173/api/accounts -H 'x-dev-user: spouse@grow.local'
curl -s 'localhost:5173/api/me?as=spouse@grow.local'      # → {"email":"spouse@grow.local"}
```

Each email gets its own Durable Object, so data never crosses people.

In production (`ENVIRONMENT` anything but `development`, the default in
`wrangler.jsonc`) the dev overrides are ignored: the Worker verifies the
`Cf-Access-Jwt-Assertion` JWT with `jose` against
`https://<TEAM_DOMAIN>/cdn-cgi/access/certs`, audience `POLICY_AUD`, and uses
its `email` claim (lower-cased), accepting only RS256 with 5 s clock
tolerance. Missing/invalid, or `TEAM_DOMAIN` / `POLICY_AUD` unset → `401
Unauthorized` (fails closed).

Before auth, `worker/guard.ts` refuses cross-site requests: any non-GET, and
the `/api/live` upgrade, with `Sec-Fetch-Site: cross-site` or an `Origin` other
than the Worker's own → `403`; a non-GET with a body that is not
`Content-Type: application/json` → `415` (bodyless POST/DELETE need none).
Both use the `BadRequest` error code with that status.

## File ownership map

The foundation is done. Parallel workers each **own whole folders** and must not
edit files they do not own. Shared files are frozen: if you need a change in
one, ask the coordinator rather than editing it, so two workers never touch the
same file.

| Path | Owner | Notes |
| --- | --- | --- |
| `src/shared/api.ts` | **frozen** (foundation) | The API contract. Additive changes only, via the coordinator. |
| `src/shared/entities.ts`, `money.ts`, `format.ts` | **frozen** | Entity schemas, integer-cents helpers, currency/progress formatting. |
| `src/client/main.ts`, `entry.ts`, `route.ts` | **frozen** | Root: routing, page wiring, subscription lifting. Already wired for every page; pages never need to touch it. |
| `src/client/api.ts` | **frozen** | Typed Effect client for every endpoint. |
| `src/client/ui/**` | **frozen** | Design system (tokens, glass primitives, keypad, account row). Page-specific styling goes in the page's own CSS file instead (see below). |
| `src/client/pages/home/` | foundation (reference page) | Copy its shape. |
| `src/client/pages/new-account/` | page worker | `/new` |
| `src/client/pages/account-detail/` | page worker | `/accounts/:id` (detail + edit, archive, delete) |
| `src/client/pages/archived/` | page worker | `/archived` |
| `src/client/pages/deposit/` | page worker | `/accounts/:id/deposit` |
| `src/client/pages/withdraw/` | page worker | `/accounts/:id/withdraw` |
| `src/client/pages/transfer/` | page worker | `/transfer` |
| `src/client/pages/transactions/` | page worker | `/accounts/:id/transactions` |
| `src/client/pages/import/` | import/export worker | `/import` (incl. porting the RN legacy backup parser, client-side) |
| `src/client/pages/settings/` | import/export worker | `/settings` (export download, link to import) |
| `worker/user-do.ts` → `live` handler, new `worker/live.ts`, new `src/client/live.ts` | live-updates worker | Only the `live()` method and the `/api/live` branch in `user-do.ts`; put the bulk in new files. |
| `worker/index.ts`, `worker/auth.ts`, `worker/http.ts`, rest of `worker/user-do.ts` | **frozen** | |
| `worker/test/api.test.ts` | **frozen** | Add new Worker tests as new files: `worker/test/<topic>.test.ts`. |
| `docs/ARCHITECTURE.md`, `docs/FOLDKIT_NOTES.md` | foundation | Propose edits through the coordinator. |
| `package.json`, `bun.lock`, `wrangler.jsonc`, `vite.config.ts`, `vitest.config.ts`, `tsconfig*.json`, `index.html` | **frozen** | Need a dependency? Ask the coordinator; two workers adding deps would conflict on `bun.lock`. |

Each page worker owns everything inside its folder: `index.ts` plus any new
files (`view.ts`, `<page>.css`, `<page>.test.ts`, helpers). Keep each page's
public surface exactly `Model`, `Message`, `init`, `update`, `view`,
`subscriptions` with the `init` signature it has now; that is all the root uses.

### Page-local CSS

Put page-specific styles in `src/client/pages/<page>/<page>.css`, import it from
the page's `index.ts` (`import './deposit.css'`), and prefix every class with
the page name (`.deposit-…`) so pages can't collide. Use the tokens from
`ui/tokens.css` (`var(--space-lg)`, `var(--label-secondary)`, …), never raw colors.

## Contracts

### API (`src/shared/api.ts`)

All endpoints are JSON, all money is **integer cents**, all times are epoch ms,
every success body is an object, and every error is
`{ error: { code, message, field? } }` with the HTTP status from
`apiErrorStatus` (400 BadRequest, 401 Unauthorized, 404 NotFound, 409 Conflict,
422 ValidationError, 501 NotImplemented, 500 InternalError). `message` is safe
to show the person verbatim; the copy matches the RN app (`ValidationMessage`).

| Method & path | Request | Response |
| --- | --- | --- |
| GET `/api/me` | — | `MeResponse { email }` |
| GET `/api/accounts` | — | `AccountsResponse` active, newest first |
| GET `/api/accounts/archived` | — | `AccountsResponse` most recently archived first |
| GET `/api/accounts/:id` | — | `AccountResponse` (archived accounts too) |
| GET `/api/summary` | — | `SummaryResponse { totalBalanceCents, activeAccountCount, archivedAccountCount }` |
| POST `/api/accounts` → 201 | `CreateAccountRequest { name, targetCents, goalEnabled, initialBalanceCents? }` | `AccountResponse` |
| PATCH `/api/accounts/:id` | `UpdateAccountRequest` (any subset) | `AccountResponse` |
| POST `/api/accounts/:id/archive` · `/unarchive` | — | `AccountResponse` |
| DELETE `/api/accounts/:id` | — | `DeletedResponse { id }` |
| GET `/api/accounts/:id/transactions` | — | `TransactionsResponse` newest first, transfers in both directions |
| POST `/api/transactions` → 201 | `CreateTransactionRequest` (deposit \| withdrawal \| transfer) | `TransactionResponse` |
| DELETE `/api/transactions/:id` | — | `DeletedResponse` |
| GET `/api/export` | — | `ExportDocument` |
| POST `/api/import` | `ExportDocument` | `ImportResult { accounts, transactions: { inserted, updated, unchanged } }` |
| GET `/api/live` | WebSocket upgrade | Server sends `{"type":"changed","at"}` after every successful write; client may send `ping` (answered `pong`). See `worker/live.ts`, `src/client/live.ts`. |

Use `ApiPath.*` and the `Api.*` client functions; never hand-write URLs.

### Decisions the parallel workers must know

- **Money is integer cents end to end**, client included. Parse keypad/typed
  input with `parseAmountToCents` / `amountToCentsOrZero` (`src/shared/money.ts`),
  render with `formatCurrency` / `formatProgress` (`src/shared/format.ts`).
  Never use floats for dollars. `MAX_INPUT_CENTS` caps input.
- **Balance is derived, never stored.** `Account.balanceCents` comes from the
  server on every read. After any write, re-fetch (pages re-`init` on every
  navigation, so navigating back to `/` is always fresh).
- **Transactions:** `amountCents` is always positive; the sign comes from
  `type`. A transfer is one row: `accountId` = source (−), `relatedAccountId` =
  destination (+). On an account's transaction list, compare `accountId` with
  the page's account to know the direction, or use `signedAmountFor(tx, accountId)`.
  `relatedAccountId` is `None` only on transfers from before account deletion
  rewrote them (see below) or from an old import; new data never has it.
- **Delete transaction** is refused (422) if an account it touches is archived
  ("This account is archived") or would end with a negative balance ("This
  would make the balance negative"). Undoing the newest transaction is always
  allowed for an active account.
- **Server-side validation** (422 unless noted), matching the RN hooks:
  amount > 0 ("Amount must be greater than 0"); amounts and targets ≤
  `MAX_INPUT_CENTS` ("Amount is too large"); withdrawal/transfer amount ≤
  source balance ("Insufficient funds"); transfer source ≠ destination ("From
  and To accounts must be different"); missing account → 404; archived account
  → 422 ("This account is archived"); name required ("Please enter a name");
  `targetCents` > 0 when `goalEnabled` ("Please enter a goal amount"). Clients
  should validate the same rules for instant feedback and still show the
  server's `message` if it rejects.
- **Goal-less accounts:** `goalEnabled: false` means no target; `targetCents`
  may be 0 and there is no progress bar or percentage (see `Ui.accountRow`).
- **Summary** totals the balances of *active* accounts and includes transfers
  (the RN query ignored transfers; that bug is fixed). Archived accounts are excluded.
- **Delete account** never changes another account's balance. In one
  `transactionSync`: each transfer *out of* it becomes a `deposit` on the
  destination, each transfer *into* it becomes a `withdrawal` from the source
  (both with `relatedAccountId = None`), then its own deposits and withdrawals
  and the account are deleted. (The RN app cascaded, which silently debited
  destinations; deliberately not ported.) `POST .../archive` and `/unarchive`
  are no-ops when the account is already in that state.
- **Export/import:** `ExportDocument` is `{ format: "grow-export", version: 1,
  exportedAt, accounts: AccountRow[], transactions: TransactionRow[] }` with
  rows exactly as stored (snake_case, cents, `goal_enabled` 0/1). Import is
  **atomic** (all or nothing, `transactionSync`) and **idempotent by id**: new
  ids insert, existing rows update only if the incoming `updated_at` is newer,
  else unchanged. The whole import is a 422 if: a transaction references an
  unknown account; an id appears twice in the document; a name is empty; a
  target is negative, over `MAX_INPUT_CENTS`, or 0 with `goal_enabled = 1`; an
  amount is ≤ 0 or over the cap; a deposit/withdrawal names a
  `related_account_id`; a transfer goes to itself; or any balance would end up
  negative after applying it. Bodies over 5 MB → `413`. Legacy RN backups are
  converted to this document **client-side** by the import page, with ids
  `legacy:<item>` / `legacy:<item>:tx:<txn>` (parts URI-encoded) and
  timestamps taken only from the backup (never the file's mtime).
- **Live updates:** `/api/live` is a hibernating WebSocket (`worker/live.ts`).
  After every successful non-GET request the DO broadcasts
  `{ type: "changed", at }` to all of that person's sockets. `Live.changes`
  (`src/client/live.ts`) is a never-failing stream that reconnects with backoff
  and also emits after a reconnect, since writes may have been missed. To
  refresh a page on remote changes, copy home's subscription, prefixing the
  key with the page name and re-running the page's own fetch command:

  ```ts
  homeLive: entry({}, {
    modelToDependencies: () => ({}),
    dependenciesToStream: () =>
      Live.changes.pipe(Stream.map(() => Message.ReceivedLiveChange())),
  })
  // update: ReceivedLiveChange → { model, commands: [FetchHome()] }
  ```

  Home, account detail, archived and transactions subscribe. Account detail
  re-fetches only while its form is clean, so a remote change never clobbers
  unsaved edits; the entry forms (new, deposit, withdraw, transfer, import)
  don't subscribe. After `HINT_AFTER_FAILURES` failed connects in a row (an
  expired Access session looks the same as an outage, since sockets get no
  HTTP status) `live.ts` shows a small "Reconnecting… / Reload" pill outside
  the view; it goes away on the next successful connect.
- **Stale responses:** the root routes page Messages by page tag only, so a
  late response for the previous account can arrive on the next account's
  page. Pages keyed by an account id drop `SucceededFetch*` whose account id
  differs from `model.accountId`.
- **Cents rule:** amounts show cents only when they are non-zero (`$12,000`,
  `$12.50`), everywhere: `formatCurrency` for display,
  `centsToGroupedAmountString` for editable amount fields when not focused.
- **Routing:** build hrefs with the router functions in `src/client/route.ts`
  (`depositRouter({ accountId })`, `homeRouter()`, …). Navigate with plain
  links (`Ui.pillLink`, `Ui.iconLink`, `h.a([h.Href(...)])`), or after a
  successful write with a `pushUrl`/`back` Command (see FOLDKIT_NOTES).
- **Subscriptions** (keyboard input for the keypad, live updates, timers):
  each page exports `subscriptions`; the root already lifts every page's
  record and runs it only while that page is shown. Prefix entry keys with the
  page name; keys are global and duplicates throw at startup.

## Design system (`src/client/ui/`)

Import as `import * as Ui from '../../ui'`.

- **Tokens** (`tokens.css`): iOS system colors, labels, separators, spacing,
  radii, typography and glass material, with dark values
  under `prefers-color-scheme: dark`. Ported from `theme/tokens.ts`.
- **Layout:** `Ui.page(h, { header, content, toolbar? })` gives the centered
  mobile column (max 480px, 16px gutters, safe-area aware).
- **Headers:** `Ui.largeTitleHeader(h, { title, subtitle?, leading?, trailing? })`,
  `Ui.navBar(...)`.
- **Rows and cards are plain, not glass:** list rows, form rows, settings and
  history lists, pickers and `Ui.card` use `.ui-surface` (solid `--row-fill`,
  `--row-fill-pressed` when tapped; no blur, border or shadow), like standard iOS
  inset grouped rows. Glass is only for controls and floating chrome.
- **Glass:** `Ui.pillLink` / `Ui.pillButton` (tones Default,
  Primary, Destructive), `Ui.iconLink` / `Ui.iconButton` (tones Default,
  Primary, Blue, Red, Green; sizes Regular 44px, Large 56px), `Ui.bottomToolbar`,
  `Ui.sectionLabel`.
- **States:** `Ui.loadingState`, `Ui.emptyState`, `Ui.errorState` (with retry), `Ui.spinner`.
- **Amount entry:** `Ui.amountDisplay`, `Ui.numericKeypad(h, { onKey })`,
  `Ui.applyKeypadKey(amount, key)` (pure, tested; enforces 2 decimals and the
  cents cap), `Ui.keypadKeyFromKeyboard(event.key)` for physical keyboards.
- **Icons:** `Ui.icon(h, name, size?)`, SF Symbols–style; names in `icons.ts`.
- **Account row:** `Ui.accountRow(h, { account, href })`, the plain row with progress fill.

The page background is the plain iOS `backgroundPrimary` (`#ffffff` light,
`#000000` dark), switched only by `prefers-color-scheme` (no in-app theme
toggle). It is painted on `<html>`, not `<body>`: a body background propagates
to the viewport canvas, which Chromium's `backdrop-filter` cannot sample, and
the glass turns flat grey. Don't set a background on `body`. Over the flat
page, glass reads through its fill, hairline border, top highlight and soft
shadow (`--glass-*` tokens); the blur only shows where content scrolls under
the toolbar.

## Screenshots and visual checks

Save screenshots under `.screenshots/<topic>/` (gitignored). Name final
shots `<route>-<light|dark>-<mobile|desktop>.png`.

In the Orca browser, **every page load (`orca goto`, a reload, a full
navigation) resets both the viewport and the media emulation**, so
`set media dark` sent *before* a load is silently undone — that is why it
"didn't take" for earlier workers. Always do it in this order, then verify:

```sh
orca goto --page $P --url "http://localhost:$PORT/archived"
orca viewport --page $P --width 390 --height 844 --scale 3 --mobile   # or --width 1280 --height 800
orca exec --page $P --command "set media dark"                          # or light
orca eval --page $P --expression "matchMedia('(prefers-color-scheme: dark)').matches"  # must be true
orca screenshot --page $P
```

In-app navigation (clicking a link, `pushUrl`) is not a page load and keeps
both settings. No reload is needed after switching; the CSS follows
`prefers-color-scheme` live. A background Orca tab throttles
`requestAnimationFrame`, so give a freshly loaded page about a second before
the screenshot (or bring the tab to the front) or the Foldkit render may lag.

## Troubleshooting

- **Page never finishes loading / reloads forever after adding an import:**
  Vite re-optimized its dependencies mid-session and modules now import
  `foldkit` with two different `?v=` hashes. Stop your dev server,
  `rm -rf node_modules/.vite/port-$PORT` (each port has its own cache), and start it again (same `PORT` /
  `GROW_PERSIST_DIR`, so your data stays). Check with
  `curl -s localhost:$PORT/src/client/entry.ts | grep foldkit` vs `main.ts`.
- **Glass renders flat grey:** something set a background on `body`; see the
  design-system note above.
