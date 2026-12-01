import { defineConfig } from 'vitest/config'

// End-to-end tests against the packaged debug build. Run with `pnpm test:e2e`.
export default defineConfig({
  test: {
    include: ['e2e/**/*.e2e.ts'],
    // Room for a slow virtual Mac: only a test that is stuck should reach it.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // For the app to draw or write something: a virtual Mac, as in CI, can take longer than
    // the default second.
    expect: { poll: { timeout: 15_000 } },
    fileParallelism: false,
  },
})
