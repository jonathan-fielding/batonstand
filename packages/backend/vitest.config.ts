import { defineConfig } from 'vitest/config'

// Many of these tests open a real database (a writer thread plus migrations) and run git; a
// busy CI runner can take well over the default limits for that.
export default defineConfig({
  test: {
    globalSetup: ['./src/test-setup.ts'],
    hookTimeout: 30_000,
    testTimeout: 20_000,
    // The default second is too little for git and the database on a busy Mac. `vi.waitFor` has
    // no setting for it, so each call says the same.
    expect: { poll: { timeout: 15_000 } },
  },
})
