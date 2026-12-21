// Rate limits count per visitor (security.md §4.6): the address Better Auth
// takes from the X-Forwarded-For that Cloudflare and our proxy build.
import { getIP } from "better-auth/api";
import { describe, expect, it } from "vitest";
import { createAuth } from "@/server/auth";

describe("the visitor's address", () => {
  process.env.DATABASE_URL ??= "postgres://unused@127.0.0.1:1/unused"; // never connected to
  const { options } = createAuth({ ...process.env, BETTER_AUTH_URL: "https://tasky.example", BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789abcdef" });
  const ip = (chain: string) => getIP(new Headers({ "x-forwarded-for": chain }), options);

  it.each([
    ["through Cloudflare", "203.0.113.7, 172.70.1.2", "203.0.113.7"],
    ["with an address they made up in front", "1.2.3.4, 203.0.113.7, 172.70.1.2", "203.0.113.7"],
    ["without Cloudflare", "203.0.113.7", "203.0.113.7"],
  ])("%s", (_how, chain, wanted) => expect(ip(chain)).toBe(wanted));
});
