import { defineConfig } from 'vitest/config'

// End-to-end tests against the packaged debug build. Run with `pnpm test:e2e`.
export default defineConfig({
  test: {
    include: ['e2e/**/*.e2e.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
})
