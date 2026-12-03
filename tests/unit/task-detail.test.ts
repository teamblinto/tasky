// Task detail's pure rules: which history lines show, breadcrumbs, the
// next-status arrow (`jl`) and the text-draft commit rules.
import { describe, expect, it } from "vitest";
import { showsActivity, type TaskDetail } from "@/lib/taskDetail";
import type { Snapshot } from "@/server/snapshot";
import { nextStatus, shortCrumb } from "@/ui/tasks/detailValues";
import { checkCommit, DRAFT_ERRORS } from "@/ui/tasks/textDrafts";

describe("showsActivity", () => {
  it("hides a created line unless it is a repeat's next copy", () => {
    expect(showsActivity({ type: "created", to: null })).toBe(false);
    expect(showsActivity({ type: "created", to: { repeat: true } })).toBe(true);
    expect(showsActivity({ type: "status", to: "done" })).toBe(true);
  });
});

describe("breadcrumbs", () => {
  it("breadcrumbs cut at 15 characters", () => {
    expect(shortCrumb("Website Development")).toBe("Website Develop…");
    expect(shortCrumb("Short")).toBe("Short");
  });
});

describe("the next-status arrow (`jl`)", () => {
  const list = [{ id: "todo" }, { id: "progress" }, { id: "review" }, { id: "blocked" }, { id: "done" }];
  it.each([
    ["todo", "progress"],
    ["review", "blocked"],
    ["blocked", "todo"],
    ["done", null],
    ["gone", null],
  ] as const)("%s → %s", (from, to) => expect(nextStatus(list, from)).toBe(to));
});

describe("text drafts (drafts.js commitText)", () => {
  const snap = (over: Partial<Snapshot> = {}) =>
    ({
      tasks: { t1: { id: "t1", name: "Saved name", status: "todo" }, t2: { id: "t2", name: "B", status: "blocked" } },
      details: { t1: { desc: "<p>Saved</p>", blockNote: "" } as TaskDetail, t2: { desc: "", blockNote: "<p>why</p>" } as TaskDetail },
      ...over,
    }) as unknown as Snapshot;
  const draft = (value: string, base: string) => ({ value, base, editedAt: 0 });
  it("writes a changed field and nothing for an unchanged one", () => {
    expect(checkCommit(snap(), "t1:name", draft("  New name ", "Saved name"))).toEqual({ ok: true, write: { id: "t1", field: "name", value: "New name" } });
    expect(checkCommit(snap(), "t2:blockNote", draft("<p>why</p>", "<p>why</p>"))).toEqual({ ok: true });
    expect(checkCommit(snap(), "t1:name", undefined)).toEqual({ ok: true });
  });
  it("keeps the draft with an error: the task is gone, the name is blank, someone else changed it", () => {
    expect(checkCommit(snap(), "zz:name", draft("x", "y"))).toEqual({ ok: false, error: DRAFT_ERRORS.gone });
    expect(checkCommit(snap(), "t1:name", draft("   ", "Saved name"))).toEqual({ ok: false, error: DRAFT_ERRORS.blank });
    expect(checkCommit(snap(), "t2:blockNote", draft("<p>Mine</p>", "<p>Older</p>"))).toEqual({ ok: false, error: DRAFT_ERRORS.conflict });
    // The same change made elsewhere is no conflict.
    expect(checkCommit(snap(), "t2:blockNote", draft("<p>why</p>", "<p>Older</p>"))).toEqual({ ok: true });
  });
  it("a Blocked reason is written only while the task is Blocked", () => {
    expect(checkCommit(snap(), "t1:blockNote", draft("<p>x</p>", ""))).toEqual({ ok: true });
    expect(checkCommit(snap(), "t2:blockNote", draft("<p>x</p>", "<p>why</p>"))).toEqual({ ok: true, write: { id: "t2", field: "blockNote", value: "<p>x</p>" } });
  });
});
