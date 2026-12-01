import { defineConfig } from 'drizzle-kit'

// `pnpm db:generate` writes a new SQL migration to ./drizzle after a schema change.
// Commit the generated files; the backend applies them at startup.
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema.ts',
  out: './drizzle',
})
