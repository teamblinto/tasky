// db/schema.ts writes the OAuth tables by hand. Better Auth's plugins read
// and write them by field name, so an update that adds or drops one must
// show here, not as a failed sign-in.
import { getTableColumns } from "drizzle-orm";
import { getAuthTables } from "better-auth/db";
import { describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { oauthPlugins } from "@/server/oauth";

describe("OAuth tables", () => {
  const tables = Object.entries(getAuthTables({ plugins: [...oauthPlugins("https://tasky.example")] })).filter(([key]) => !["user", "session", "account", "verification"].includes(key));

  it("covers every table the plugins use", () => {
    expect(tables.length).toBeGreaterThan(5);
    for (const [key] of tables) expect(Object.keys(schema)).toContain(key);
  });

  it.each(tables)("%s has the plugins' fields, and allows null where they do", (key, table) => {
    const columns = getTableColumns(schema[key as "jwks"]) as Record<string, { notNull: boolean; hasDefault: boolean }>;
    expect(Object.keys(columns).sort()).toEqual(["id", ...Object.keys(table.fields)].sort());
    for (const [name, field] of Object.entries(table.fields)) {
      if (!field.required) expect(columns[name].notNull && !columns[name].hasDefault, `${key}.${name} must take null`).toBe(false);
    }
  });
});
