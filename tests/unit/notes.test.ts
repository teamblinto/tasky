// lib/notes.ts: the prototype's note ordering and display rules, the
// optimistic applies (R1) and the close-empty decision (architecture.md §7.2).
import { describe, expect, it } from "vitest";
import { canDeleteNote, closeEmptyDecision, copyTitle, newPosition, noteBackground, noteMutation, personalNotes, projectNotes, sortNotes, type NoteView } from "@/lib/notes";
import { isRichTextEmpty } from "@/lib/richText";
import type { Snapshot } from "@/server/snapshot";

const note = (p: Partial<NoteView> & { id: string }): NoteView => ({
  kind: "personal",
  projectId: null,
  title: "",
  color: "#FFFFFF",
  pinned: false,
  position: 0,
  shared: false,
  html: "",
  by: "u1",
  updatedAt: null,
  updatedBy: null,
  createdAt: 0,
  ...p,
});
const snap = (notes: NoteView[]) => ({ notes: Object.fromEntries(notes.map((n) => [n.id, n])) }) as unknown as Snapshot;

describe("ordering", () => {
  it("personal notes newest first; project notes as kept; new ones on top", () => {
    const a = note({ id: "a", position: 101 });
    const b = note({ id: "b", position: 102 });
    const p = note({ id: "p", kind: "project", projectId: "x", position: 0 });
    const q = note({ id: "q", kind: "project", projectId: "x", position: -1 });
    expect(sortNotes([a, b]).map((n) => n.id)).toEqual(["b", "a"]);
    expect(sortNotes([p, q]).map((n) => n.id)).toEqual(["q", "p"]);
    expect(newPosition([], "personal")).toBe(101); // noteOrd starts at 100
    expect(newPosition([a, b], "personal")).toBe(103);
    expect(newPosition([], "project")).toBe(0);
    expect(newPosition([p, q], "project")).toBe(-2);
    const s = snap([a, b, p, q, note({ id: "other", by: "u2", position: 500 })]);
    expect(personalNotes(s, "u1").map((n) => n.id)).toEqual(["b", "a"]);
    expect(projectNotes(s, "x").map((n) => n.id)).toEqual(["q", "p"]);
  });

  it("a copy goes right after its original, unpinned, unshared, titled 'Copy of'", () => {
    const s = snap([note({ id: "a", position: 103, title: "A", pinned: true, shared: true }), note({ id: "b", position: 102 }), note({ id: "c", position: 101 })]);
    const next = noteMutation("u1", "note.duplicate", { id: "a", newId: "copy" }).apply(s);
    const order = personalNotes(next, "u1");
    expect(order.map((n) => n.id)).toEqual(["a", "copy", "b", "c"]);
    expect(order[1]).toMatchObject({ title: "Copy of A", pinned: false, shared: false });
    expect(copyTitle("  ")).toBe("");
  });
});

describe("display rules", () => {
  it("a personal note's colour shows once picked from the palette; project notes always show theirs", () => {
    expect(noteBackground({ kind: "personal", color: "#FFFBEB" })).toBe("#FFFFFF"); // seed value, never picked
    expect(noteBackground({ kind: "personal", color: "#FAAFA8" })).toBe("#FAAFA8");
    expect(noteBackground({ kind: "project", color: "#E2F6D3" })).toBe("#E2F6D3");
  });

  it("delete: a personal note's owner; a project note's author, owners and managers", () => {
    expect(canDeleteNote({ kind: "personal", by: "u1" }, "u1", "guest")).toBe(true);
    expect(canDeleteNote({ kind: "personal", by: "u1" }, "u2", "owner")).toBe(false);
    for (const role of ["owner", "manager"]) expect(canDeleteNote({ kind: "project", by: "u1" }, "u2", role)).toBe(true);
    for (const role of ["member", "guest"]) {
      expect(canDeleteNote({ kind: "project", by: "u1" }, "u2", role)).toBe(false);
      expect(canDeleteNote({ kind: "project", by: "u2" }, "u2", role)).toBe(true);
    }
  });
});

describe("close-empty (§7.2)", () => {
  const base = { title: "", html: "<p></p>", otherConnections: 0, mayDelete: true, isEmpty: isRichTextEmpty };
  it("deletes only an empty title and text, nobody else connected, and the caller may delete it", () => {
    expect(closeEmptyDecision(base)).toBe(true);
    expect(closeEmptyDecision({ ...base, title: "x" })).toBe(false);
    expect(closeEmptyDecision({ ...base, title: "   " })).toBe(true);
    expect(closeEmptyDecision({ ...base, html: "<p>x</p>" })).toBe(false);
    expect(closeEmptyDecision({ ...base, otherConnections: 1 })).toBe(false);
    expect(closeEmptyDecision({ ...base, mayDelete: false })).toBe(false);
  });
});

describe("optimistic applies", () => {
  it("create, update, share and delete change only what they name", () => {
    const s = snap([note({ id: "a", position: 101 })]);
    const created = noteMutation("u1", "note.create", { id: "n", kind: "personal", projectId: "", title: "T", color: "#FFFFFF", pinned: true, body: "" }, { html: "<p>x</p>" }).apply(s);
    expect(created.notes.n).toMatchObject({ title: "T", pinned: true, html: "<p>x</p>", position: 102, by: "u1" });
    const updated = noteMutation("u1", "note.update", { id: "a", patch: { color: "#FAAFA8", projectId: "p" } }).apply(s);
    expect(updated.notes.a).toMatchObject({ color: "#FAAFA8", projectId: "p", title: "" });
    expect(noteMutation("u1", "note.share", { id: "a", shared: true }).apply(s).notes.a.shared).toBe(true);
    expect(noteMutation("u1", "note.delete", { id: "a" }).apply(s).notes.a).toBeUndefined();
  });

  it("close-empty hides only an untitled note at once; the server's answer decides the rest", () => {
    const s = snap([note({ id: "a" }), note({ id: "t", title: "Still titled here" })]);
    expect(noteMutation("u1", "note.closeEmpty", { id: "a" }).apply(s).notes.a).toBeUndefined();
    // Its title may have been emptied in another tab and not reached this one yet.
    const m = noteMutation("u1", "note.closeEmpty", { id: "t" });
    expect(m.apply(s).notes.t).toBeDefined();
    expect(m.commit!(m.apply(s), { notes: [], removed: ["t"] }).notes.t).toBeUndefined();
  });

  it("commit replaces the optimistic rows with the server's", () => {
    const m = noteMutation("u1", "note.update", { id: "a", patch: { title: "x" } });
    const server = note({ id: "a", title: "x", updatedAt: 5 });
    const out = m.commit!(snap([note({ id: "a" })]), { notes: [server], removed: [] });
    expect(out.notes.a).toEqual(server);
  });
});
