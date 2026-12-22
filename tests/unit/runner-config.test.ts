import { afterEach, expect, it } from "vitest";
import { runnerConfigured } from "../../server/runnerConfig.ts";

afterEach(() => {
  delete process.env.RUNNER_TOKEN_HASH;
});

it("is set up with at least one 64-hex-character hash", () => {
  const on = (v: string | undefined) => {
    if (v === undefined) delete process.env.RUNNER_TOKEN_HASH;
    else process.env.RUNNER_TOKEN_HASH = v;
    return runnerConfigured();
  };
  const hash = "0aF9".repeat(16);
  expect([hash, `${hash},${hash}`, `short, ${hash}`].map(on)).toEqual([true, true, true]);
  expect([undefined, "", "a".repeat(63), "a".repeat(65), "g".repeat(64)].map(on)).toEqual([false, false, false, false, false]);
});
