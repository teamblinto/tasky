import type { Query, SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, vi } from "vitest";
import { claimBody } from "../../lib/runner.ts";
import { createMeter, readLogin, readUsage } from "../src/limits.ts";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const secs = (ms: number) => ms / 1000;
const answers = (rate_limits: unknown) => ({ usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({ rate_limits }) }) as unknown as Query;
const event = (more: Partial<SDKRateLimitInfo>) => ({ status: "allowed" as const, ...more });
/** Tasky refuses a claim with anything it doesn't know, so what is sent must pass. */
const sent = (usage: unknown, login: unknown = { ok: true, endsAt: null }) => claimBody.parse({ version: "1", want: 0, login, usage });

describe("readUsage", () => {
  it("gives the account's windows as percentages and ISO times", async () => {
    const usage = await readUsage(
      answers({
        five_hour: null,
        seven_day: { utilization: 24, utilization_precise: 23.4, resets_at: "2126-12-29T09:00:00.123456+00:00" },
        // A full window of one model must not hold every run.
        seven_day_opus: { utilization: 99, resets_at: "2126-12-29T09:00:00Z" },
        model_scoped: [{ display_name: "Fable", utilization: 99, resets_at: null }],
      }),
      NOW,
    );
    expect(usage).toEqual([{ window: "seven_day", percent: 24, resetsAt: null }]);
    const near = await readUsage(answers({ five_hour: { utilization: 130, resets_at: "2026-12-23T14:00:00+01:00" }, seven_day: { utilization: null, resets_at: null } }), NOW);
    expect(near).toEqual([
      { window: "five_hour", percent: 100, resetsAt: "2026-12-23T13:00:00.000Z" },
      { window: "seven_day", percent: null, resetsAt: null },
    ]);
    sent(near);
  });

  it("counts a window whose reset time has passed as 0", async () => {
    expect(await readUsage(answers({ five_hour: { utilization: 90, resets_at: iso(NOW - 1) } }), NOW)).toEqual([{ window: "five_hour", percent: 0, resetsAt: iso(NOW - 1) }]);
  });

  it("is null when nothing is known", async () => {
    const throws = { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () => Promise.reject(new Error("gone")) } as unknown as Query;
    for (const q of [throws, {} as Query, answers(null), answers({}), answers(undefined)]) expect(await readUsage(q, NOW)).toBeNull();
  });

  it("does not wait for an answer that never comes", async () => {
    vi.useFakeTimers();
    const read = readUsage({ usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () => new Promise(() => {}) } as unknown as Query);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await read).toBeNull();
    vi.useRealTimers();
  });
});

describe("the meter's usage", () => {
  it("takes events in seconds and fractions, and keeps a percentage that one leaves out", async () => {
    let now = NOW;
    const meter = createMeter({ now: () => now });
    expect(meter.usage()).toBeNull();
    meter.event(event({ rateLimitType: "five_hour", utilization: 0.57, resetsAt: secs(NOW + HOUR) }));
    meter.event(event({ rateLimitType: "seven_day", resetsAt: secs(NOW + 48 * HOUR) }));
    meter.event(event({ rateLimitType: "overage", utilization: 1 }));
    meter.event(event({ utilization: 1 }));
    expect(meter.usage()).toEqual([
      { window: "five_hour", percent: 57, resetsAt: iso(NOW + HOUR) },
      { window: "seven_day", percent: null, resetsAt: iso(NOW + 48 * HOUR) },
    ]);
    meter.event(event({ rateLimitType: "five_hour", resetsAt: secs(NOW + HOUR) + 1 }));
    expect(meter.usage()![0].percent).toBe(57);
    // Another window of five hours: the old number says nothing about it.
    meter.event(event({ rateLimitType: "five_hour", resetsAt: secs(NOW + 6 * HOUR) }));
    expect(meter.usage()![0].percent).toBeNull();
    meter.event(event({ rateLimitType: "five_hour", status: "rejected", resetsAt: secs(NOW + HOUR) }));
    expect(meter.usage()![0].percent).toBe(100);
    sent(meter.usage());
    now = NOW + 2 * HOUR;
    expect(meter.usage()![0].percent).toBe(0);
  });

  it("reads the fractions of every window, where Claude Code really puts them", async () => {
    const meter = createMeter({ now: () => NOW });
    // As seen from 0.3.354: no `utilization` of the event's own, and a field the types don't name.
    const resetsAt = secs(NOW + HOUR);
    meter.event({ status: "allowed", resetsAt, rateLimitType: "seven_day", unifiedWindows: { seven_day: { utilization: 0.42, resetsAt, status: "allowed" }, five_hour: { status: "rejected", resetsAt }, seven_day_opus: { utilization: 1, resetsAt } } } as SDKRateLimitInfo);
    expect(meter.usage()).toEqual([
      { window: "seven_day", percent: 42, resetsAt: iso(NOW + HOUR) },
      { window: "five_hour", percent: 100, resetsAt: iso(NOW + HOUR) },
    ]);
    sent(meter.usage());
  });

  it("takes what a reading says, and keeps the rest", async () => {
    const meter = createMeter({ now: () => NOW });
    meter.event(event({ rateLimitType: "five_hour", utilization: 0.9, resetsAt: secs(NOW + HOUR) }));
    await meter.read(answers(null));
    expect(meter.usage()).toHaveLength(1);
    await meter.read(answers({ seven_day: { utilization: 3, resets_at: null } }));
    expect(meter.usage()).toEqual([
      { window: "five_hour", percent: 90, resetsAt: iso(NOW + HOUR) },
      { window: "seven_day", percent: 3, resetsAt: null },
    ]);
  });
});

describe("readLogin", () => {
  const status = (more: object) => async () => JSON.stringify({ loggedIn: true, email: "a@b.example", orgName: "Org", loginExpiresAt: "2027-01-21T09:00:59.015Z", ...more });

  it("gives whether someone is signed in and until when, and nothing else", async () => {
    expect(await readLogin(status({}))).toEqual({ ok: true, endsAt: "2027-01-21T09:00:59.015Z" });
    expect(await readLogin(status({ loggedIn: false, loginExpiresAt: null }))).toEqual({ ok: false, endsAt: null });
    expect(await readLogin(status({ loginExpiresAt: "soon" }))).toEqual({ ok: true, endsAt: null });
  });

  it("fails rather than call the login lost when the answer can't be read", async () => {
    for (const out of ["", "Error: x", "{}"]) await expect(readLogin(async () => out)).rejects.toThrow();
  });
});

describe("the meter's login", () => {
  it("is checked at the start, every hour, after a refusal, and every minute while it is lost", async () => {
    let now = 0;
    let next: { ok: boolean; endsAt: string | null } | Error = { ok: true, endsAt: null };
    const read = vi.fn(async () => {
      if (next instanceof Error) throw next;
      return next;
    });
    const lines: string[] = [];
    const meter = createMeter({ now: () => now, readLogin: read, log: (line) => lines.push(line) });
    const at = async (ms: number) => {
      now = ms;
      return (await meter.login()).ok;
    };
    expect(await at(0)).toBe(true);
    await at(HOUR - 1);
    expect(read).toHaveBeenCalledTimes(1);
    next = { ok: false, endsAt: null };
    expect(await at(HOUR)).toBe(false);
    await at(HOUR + 59_999);
    expect(read).toHaveBeenCalledTimes(2);
    // A check that fails changes nothing, and is tried again.
    next = new TypeError("spawn /home/x ENOENT");
    expect(await at(HOUR + 60_000)).toBe(false);
    next = { ok: true, endsAt: null };
    expect(await at(HOUR + 120_000)).toBe(true);
    await at(HOUR + 180_000);
    expect(read).toHaveBeenCalledTimes(4);
    meter.refused();
    await at(HOUR + 180_001);
    expect(read).toHaveBeenCalledTimes(5);
    expect(lines.join()).not.toContain("/home/x");
  });

  it("keeps a refusal that came while a check ran", async () => {
    let answer = () => {};
    const read = vi.fn(() => new Promise<{ ok: boolean; endsAt: null }>((done) => (answer = () => done({ ok: true, endsAt: null }))));
    const meter = createMeter({ readLogin: read });
    const first = meter.login();
    meter.refused();
    answer();
    await first;
    const second = meter.login();
    answer();
    await second;
    expect(read).toHaveBeenCalledTimes(2);
  });
});
