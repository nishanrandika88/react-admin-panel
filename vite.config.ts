import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  // Edits made on the Windows drive (/mnt/d) do not raise file events inside WSL, so the dev server would keep serving old code.
  server: { watch: { usePolling: true, interval: 300 } },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    // Every DB test boots a fresh in-memory Postgres (PGlite) in beforeEach; under parallel load that can pass the 10 s default.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
})
