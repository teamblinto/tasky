import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.ts";

// One pool per process. server.ts and the Next bundle are separate module
// graphs (architecture.md §2.1), so the pool lives on globalThis and both
// graphs get the same one.
type Holder = { __taskyPool?: pg.Pool };
const holder = globalThis as typeof globalThis & Holder;

/** The process-wide pool, or null when DATABASE_URL isn't set. */
export function getPool(): pg.Pool | null {
  if (holder.__taskyPool) return holder.__taskyPool;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return null;
  const pool = new pg.Pool({
    connectionString,
    max: Number(process.env.DATABASE_POOL_MAX || 10),
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  });
  // An idle client losing its connection must not crash the process.
  pool.on("error", (error) => {
    console.log(JSON.stringify({ level: "error", msg: "pg pool error", code: (error as { code?: string }).code ?? null }));
  });
  holder.__taskyPool = pool;
  return pool;
}

export function getDb() {
  const pool = getPool();
  if (!pool) throw new Error("DATABASE_URL is not set");
  return drizzle(pool, { schema });
}

export async function closePool(): Promise<void> {
  const pool = holder.__taskyPool;
  holder.__taskyPool = undefined;
  if (pool) await pool.end();
}
