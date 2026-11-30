# Grow

Grow is a small savings-goal tracker: accounts with optional goals, deposits,
withdrawals, transfers between accounts, history, archive, and backup
export/import. This repo is the web port of the Grow iOS app (React Native +
SQLite), built to look and feel like it: iOS typography, glass rows and
toolbars, light and dark mode.

## Stack

- **Client:** [Foldkit](https://foldkit.dev) (Elm-style Model / Message /
  update / view on [Effect](https://effect.website)), plain CSS design tokens
  in `src/client/ui/`.
- **Server:** a Cloudflare Worker (`worker/`) with one SQLite-backed Durable
  Object per person, and a hibernating WebSocket (`/api/live`) that pushes
  "something changed" so open tabs and devices refresh.
- **Auth:** Cloudflare Access in production; the Worker trusts only the
  verified Access JWT.
- **Shared:** API contract, entities and money helpers in `src/shared/`
  (integer cents everywhere).
- **Tooling:** Bun, Vite 8 with `@cloudflare/vite-plugin`, Vitest, TypeScript.

## Development

```sh
bun install
bun run dev                                          # http://localhost:5173
PORT=5181 GROW_PERSIST_DIR=.grow-dev/me bun run dev   # own port + own local data
bun run typecheck
bun run test
bun run build
```

Local Durable Object data persists in `GROW_PERSIST_DIR` (gitignored
`.grow-dev/`), so restarts keep your accounts.

### Dev users

In development there is no Access. The Worker takes the person from
`?as=<email>` (on any page or API URL), then the `x-dev-user` header, then the
`DEV_USER_EMAIL` from `.dev.vars` (`owner@grow.local`). Each email gets its
own Durable Object, so `http://localhost:5173/?as=spouse@grow.local` is a
separate person with separate data. The client remembers `?as=` for the tab
(sessionStorage) and sends it on every API call and the live socket.

To get realistic data quickly, open **Settings → Import** and pick
`src/client/pages/import/fixtures/sample-backup.db.json`.

## Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): layout, file ownership, API
  contract, live updates, design system, screenshot workflow, troubleshooting.
- [docs/FOLDKIT_NOTES.md](docs/FOLDKIT_NOTES.md): Foldkit idioms used here.
- [docs/DEPLOY.md](docs/DEPLOY.md): deploying to Cloudflare with Access.
