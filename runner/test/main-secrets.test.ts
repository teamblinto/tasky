// What `start` hands to the redactor. A file of its own: it replaces modules.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { start } from "../src/main.ts";
import type { Redactor } from "../src/redact.ts";

const made = vi.hoisted(() => ({ redactors: [] as Redactor[], home: "" }));
// No systemd here.
vi.mock("../src/scope.ts", async (actual) => ({ ...(await actual<object>()), stopLeftovers: async () => {} }));
vi.mock("../src/redact.ts", async (actual) => {
  const real = await actual<typeof import("../src/redact.ts")>();
  return {
    ...real,
    // Never the login file of whoever runs the tests.
    createRedactor: (o: Parameters<typeof real.createRedactor>[0]) => {
      const redactor = real.createRedactor({ ...o, home: made.home });
      made.redactors.push(redactor);
      return redactor;
    },
  };
});

const home = (made.home = mkdtempSync(path.join(tmpdir(), "tasky-main-secrets-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));

it("gives the App's key to the redactor", async () => {
  const keyPem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const config = { url: "http://127.0.0.1:1", token: `tskr_${"c".repeat(43)}`, maxRuns: 1, webDomains: [], runMemoryMax: "2G", github: { appId: "1", keyPem, repos: ["acme/app"], approvers: [] } };
  await start(config, { stop: AbortSignal.abort(), log: () => {}, home });
  const line = keyPem.split("\n")[1];
  // Not `redact`: it removes any long random run, known or not.
  expect(await made.redactors[0].isIn(`x ${line} y`)).toBe(true);
});
