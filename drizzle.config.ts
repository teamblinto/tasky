import { defineConfig } from "drizzle-kit";

// Migrations are generated with `pnpm db:generate` and applied with
// `pnpm db:migrate` as a pre-deploy step, never at boot (architecture.md §11).
// Keep them additive first: a destructive change ships only after the code
// that stopped using the column is live.
export default defineConfig({
  dialect: "postgresql",
  schema: "./db/schema.ts",
  out: "./db/migrations",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
  strict: true,
  verbose: true,
});
