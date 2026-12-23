// The runner API's bodies (lib/runner.ts): what the runner may send, and
// that Tasky drops what it doesn't know.
import { describe, expect, it } from "vitest";
import { claimBody, eventsBody, FEEDBACK_MAX, finishBody, repoName, repoReply, repoReport } from "../../lib/runner.ts";

const claim = { version: "1.0.0", want: 2, login: { ok: true, endsAt: "2027-01-14T10:00:00Z" }, usage: [{ window: "five_hour", percent: 62.5, resetsAt: "2026-12-22T14:00:00+01:00" }], folders: ["k3m9x2qa7d"] };
const usage = { sessionId: "s", usd: 0.42, input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
const events = {
  events: [
    { seq: 1, kind: "message", payload: { text: "Hello" } },
    { seq: 2, kind: "tool", payload: { toolId: "t", label: "Read", detail: "", state: "started" } },
    { seq: 3, kind: "file", payload: { name: "a.html", fileId: null, reason: "not allowed" } },
  ],
  sessionId: "s",
  remote: { state: "connected", sessionId: "r", url: "https://claude.ai/code/session_1" },
  usage,
};

describe("the runner API's bodies", () => {
  it("accepts what the runner sends", () => {
    expect(claimBody.parse(claim)).toEqual(claim);
    expect(claimBody.safeParse({ version: "1", want: 0, login: { ok: false, endsAt: null }, usage: null }).success).toBe(true);
    expect(eventsBody.parse(events)).toEqual(events);
    expect(eventsBody.safeParse({ events: [] }).success).toBe(true);
    for (const body of [
      { outcome: "completed", summary: "Done", files: ["k3m9x2qa7d"], usage, sessionId: "s" },
      { outcome: "needs_input", summary: "", questions: ["Which?"] },
      { outcome: "failed", code: "memory", message: "", retryable: true },
      { outcome: "waiting", resumesAt: "2026-12-22T14:00:00Z" },
      { outcome: "paused" },
      { outcome: "canceled" },
      { outcome: "changes", number: 7, summary: "Two problems", cause: "review", feedback: "Fix them" },
      { outcome: "blocked", summary: "", reason: "Which one?", files: ["k3m9x2qa7d"] },
    ])
      expect(finishBody.parse(body)).toEqual(body);
  });

  // A newer runner may send a field this Tasky doesn't know: one version apart must work.
  it("drops a field it doesn't know", () => {
    const more = <T extends object>(o: T) => ({ ...o, extra: 1 });
    const used = { turns: 1, seconds: 2 };
    expect(claimBody.parse(more({ ...claim, login: more(claim.login), usage: claim.usage.map(more) }))).toEqual(claim);
    const sent = events.events.map((e) => more({ ...e, payload: more(e.payload) }));
    expect(eventsBody.parse(more({ events: sent, sessionId: "s", remote: more(events.remote), usage: more(usage), used: more(used) }))).toEqual({ ...events, used });
    for (const body of [
      { outcome: "completed", summary: "Done", files: [] },
      { outcome: "needs_input", summary: "", questions: ["Which?"] },
      { outcome: "failed", code: "memory", message: "", retryable: true },
      { outcome: "waiting", resumesAt: "2026-12-22T14:00:00Z" },
      { outcome: "paused" },
      { outcome: "canceled" },
    ])
      expect(finishBody.parse(more({ ...body, usage: more(usage), used: more(used) }))).toEqual({ ...body, usage, used });
    expect(finishBody.parse({ outcome: "paused", summary: "x" })).toEqual({ outcome: "paused" });
  });

  // An old runner sends none, and an old Tasky drops it: both directions work.
  it("takes the repositories a runner lists in its claim", () => {
    expect(claimBody.parse({ ...claim, repos: ["owner/name"] })).toEqual({ ...claim, repos: ["owner/name"] });
    expect(claimBody.parse(claim)).not.toHaveProperty("repos");
    expect(claimBody.safeParse({ ...claim, repos: Array(21).fill("a/b") }).success).toBe(false);
  });

  const commit = "0123456789abcdef0123456789abcdef01234567";
  const change = { taskId: "k3m9x2qa7d", runId: "r4x8b3nf6a", number: 7 };
  const open = { ...change, state: "open", url: "https://github.com/owner/name/pull/7", n: 1, commit };
  const reports: object[] = [
    open,
    { ...open, ready: commit, feedback: "Please rename it" },
    { ...change, state: "waiting", commit, reasons: [{ file: "db/schema.ts", reason: "the database" }] },
    { ...change, state: "merging", commit },
    { ...change, state: "merging", commit, byPerson: true },
    { ...change, state: "live" },
    { ...change, state: "reverted", reason: "The deploy failed" },
    { ...change, state: "stopped", reason: "No result" },
    { ...change, state: "none", reason: "The pull request was closed" },
  ];
  it("takes each report of a change, and drops what it doesn't know", () => {
    for (const body of reports) expect(repoReport.parse({ ...body, extra: 1 })).toEqual(body);
  });

  it("refuses a report that doesn't name its pull request", () => {
    for (const body of reports) expect(repoReport.safeParse({ ...body, number: undefined }).success).toBe(false);
  });

  it.each<[string, object]>([
    ["a link to another site", { url: "https://example.com/owner/name/pull/7" }],
    ["a link that isn't a pull request", { url: "https://github.com/owner/name" }],
    ["a commit that is no full hash", { commit: "abc1234" }],
    ["a state nobody reports", { state: "done" }],
  ])("refuses a report with %s", (_what, over) => expect(repoReport.safeParse({ ...open, ...over }).success).toBe(false));

  it("cuts long words of a change, and never refuses them", () => {
    const x = "x".repeat(50_000);
    expect(repoReport.parse({ ...open, feedback: x })).toMatchObject({ feedback: x.slice(0, FEEDBACK_MAX) });
    const waiting = repoReport.parse({ ...change, state: "waiting", commit, reasons: Array(150).fill({ file: x, reason: x }) });
    expect(waiting.state === "waiting" && [waiting.reasons.length, waiting.reasons[0].file.length, waiting.reasons[0].reason.length]).toEqual([100, 500, 500]);
    expect(finishBody.parse({ outcome: "changes", number: 7, summary: x, cause: "ci", feedback: x })).toMatchObject({ feedback: x.slice(0, FEEDBACK_MAX) });
  });

  it("carries the reverted patch", () => {
    const body = { ...change, state: "reverted", reason: "The deploy failed", feedback: "diff" };
    expect(repoReport.parse(body)).toEqual(body);
  });

  it("reads a repository's address one way", () => {
    expect(repoName("https://github.com/Owner/Name.js")).toBe("owner/name.js");
    for (const url of ["http://github.com/a/b", "https://github.com/a", "https://github.com/a/b/", "https://github.com/a/b.git", "https://github.com/a/..", "https://github.com/a/b/c", "https://github.com.evil.com/a/b", "https://x@github.com/a/b", "https://github.com/a/b?c", "a/b", ""])
      expect(repoName(url), url).toBeNull();
  });

  it("reads the answers to a report", () => {
    for (const body of [{ answer: "taken" }, { answer: "go" }, { answer: "no", when: "later", reason: "Stopped" }, { answer: "no", when: "never", reason: "A guest" }])
      expect(repoReply.parse(body)).toEqual(body);
    // Never a "go" by mistake.
    for (const body of [{}, { answer: "yes" }, { answer: "no" }, { answer: "no", reason: "?" }]) expect(repoReply.safeParse(body).success).toBe(false);
  });

  const window = claim.usage[0];
  it.each<[string, object]>([
    ["more than 10 places", { want: 11 }],
    ["part of a place", { want: 0.5 }],
    ["a login end that is no time", { login: { ok: true, endsAt: "soon" } }],
    ["a window over 100%", { usage: [{ ...window, percent: 101 }] }],
    ["a window name Postgres refuses", { usage: [{ ...window, window: "a\0" }] }],
    ["a reset that is no time", { usage: [{ ...window, resetsAt: "14:00" }] }],
    ["over 1000 folders", { folders: Array(1001).fill("a") }],
  ])("refuses a claim with %s", (_what, over) => expect(claimBody.safeParse({ ...claim, ...over }).success).toBe(false));

  const [message, tool] = events.events;
  it.each<[string, object]>([
    ["65 events", { events: Array(65).fill(message) }],
    ["a payload of another kind", { events: [{ ...message, payload: tool.payload }] }],
    ["an unknown kind", { events: [{ ...message, kind: "shell" }] }],
    ["a link that isn't https", { remote: { state: "connected", url: "javascript:alert(1)" } }],
  ])("refuses events with %s", (_what, over) => expect(eventsBody.safeParse({ ...events, ...over }).success).toBe(false));

  // Refusing them would end a run without its result, and it would be done and paid for again.
  it("cuts a text that is too long, and never refuses it", () => {
    const x = "x".repeat(50_000);
    const cut = (n: number) => "x".repeat(n);
    const sent = [
      { seq: 1, kind: "message", payload: { text: x } },
      { seq: 2, kind: "tool", payload: { toolId: "t", label: x, detail: x, state: "done" } },
      { seq: 3, kind: "file", payload: { name: x, fileId: null, reason: x } },
    ];
    expect(eventsBody.parse({ events: sent }).events.map((e) => e.payload)).toEqual([
      { text: cut(20_000) },
      { toolId: "t", label: cut(200), detail: cut(2_000), state: "done" },
      { name: cut(500), fileId: null, reason: cut(500) },
    ]);
    expect(finishBody.parse({ outcome: "completed", summary: x, files: [] })).toMatchObject({ summary: cut(20_000) });
    expect(finishBody.parse({ outcome: "needs_input", summary: x, questions: [x, ""] })).toMatchObject({ summary: cut(20_000), questions: [cut(2_000), ""] });
    expect(finishBody.parse({ outcome: "failed", code: "claude_error", message: x, retryable: true })).toMatchObject({ message: cut(2_000) });
  });

  it("drops the characters Postgres refuses, also half an emoji left by the cut", () => {
    const message = (text: string) => finishBody.parse({ outcome: "failed", code: "claude_error", message: text, retryable: true });
    expect(message("a\0b\ud83dc 😀")).toMatchObject({ message: "abc 😀" });
    expect(message("x".repeat(1_999) + "😀")).toMatchObject({ message: "x".repeat(1_999) });
  });

  it("removes control characters from a text, except tab and newline", () => {
    const all = Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)).join("") + "\x7f\x85";
    expect(finishBody.parse({ outcome: "needs_input", summary: `a${all}b`, questions: [`c${all}d`] })).toMatchObject({ summary: "a\t\nb", questions: ["c\t\nd"] });
    expect(eventsBody.parse({ events: [{ seq: 1, kind: "message", payload: { text: `a\r\n\tb${all}` } }] }).events[0].payload).toEqual({ text: "a\n\tb\t\n" });
  });

  it.each<[string, object]>([
    ["no questions", { outcome: "needs_input", summary: "", questions: [] }],
    ["11 questions", { outcome: "needs_input", summary: "", questions: Array(11).fill("?") }],
    ["an unknown code", { outcome: "failed", code: "oops", message: "", retryable: false }],
  ])("refuses a finish with %s", (_what, body) => expect(finishBody.safeParse(body).success).toBe(false));
});
