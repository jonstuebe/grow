import { cloudflare } from '@cloudflare/vite-plugin'
import { foldkit } from '@foldkit/vite-plugin'
import { defineConfig } from 'vite'

const port = Number(process.env.PORT ?? 5173)
const persistDir = process.env.GROW_PERSIST_DIR

// Several agents run dev servers in this one checkout. Give each port its own
// Vite dep-optimizer cache so one server re-optimizing can't break another's.

export default defineConfig({
  cacheDir: `node_modules/.vite/port-${port}`,
  plugins: [
    foldkit(),
    cloudflare({
      persistState: persistDir === undefined ? true : { path: persistDir },
    }),
  ],
  server: { port, strictPort: true },
  preview: { port, strictPort: true },
  optimizeDeps: { entries: ['src/client/entry.ts'] },
})
