// Phase 14 A: the header search (lib/search.ts) against the prototype's
// lib/search.js on the seed: the same groups, totals, rows, order, caps
// and snippets for every word in the seed. The prototype reads its state,
// the new app a snapshot built here from the same seed data (the owner's:
// every place). A guest's scoping is tests/db/search.test.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { searchWorkspace } from "@prototype/lib/search.js";
import { noteMatches, noteSnippet, searchSnapshot, type SearchGroup } from "@/lib/search";
import { richTextToPlain } from "@/lib/richText";
import type { NoteView } from "@/lib/notes";
import type { Task } from "@/lib/tasks";
import type { Snapshot } from "@/server/snapshot";

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- the prototype's untyped state
const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as { data: { state: Obj } };
const state = seed.data.state;
const ME: string = state.currentUid;

/** The seed as the owner's snapshot holds it (only the fields search reads). */
function snapshotOf(st: Obj): Snapshot {
  const note = (n: Obj, kind: NoteView["kind"], projectId: string | null, position: number, by: string): NoteView => ({
    id: n.id, kind, projectId, title: n.title, color: n.color, pinned: !!n.pinned, position, shared: false, html: n.body, by, updatedAt: null, updatedBy: null, createdAt: 0,
  });
  const notes: Record<string, NoteView> = {};
  for (const n of st.pnotes) notes[n.id] = note(n, "personal", null, n.ord, ME);
  for (const [pid, list] of Object.entries<Obj[]>(st.projNotes)) list.forEach((n, i) => (notes[n.id] = note(n, "project", pid, i, n.by)));
  return {
    me: { id: ME, name: "", email: "", image: null },
    workspace: { statuses: null },
    people: [],
    spaces: st.spaces.map((sp: Obj, i: number) => ({ id: sp.id, name: sp.name, position: i, statuses: null })),
    folders: [],
    projects: st.spaces.flatMap((sp: Obj) => sp.projects.map((p: Obj, i: number) => ({ id: p.id, spaceId: sp.id, folderId: p.folderId ?? null, name: p.name, position: i, statuses: null }))),
    tasks: Object.fromEntries(
      Object.entries<Obj>(st.tasks)
        .filter(([, t]) => !t.draft && !t.deleted)
        .map(([id, t]) => [id, { id, projectId: t.projectId ?? "", parent: t.parent ?? "", name: t.name, status: t.status, assignee: t.assignee ?? "" } as Task]),
    ),
    notes,
  } as unknown as Snapshot;
}

// The prototype keeps `pnotes` newest first (a new note goes on top, TMB:5888);
// the seed lists them oldest first, so they're put in the prototype's own order.
const protoState = { ...state, pnotes: [...state.pnotes].sort((a: Obj, b: Obj) => b.ord - a.ord) };
const snap = snapshotOf(state);

/** Both sides' groups, compared field by field (a project row's id is its name in the prototype). */
const view = (groups: (SearchGroup | Obj)[]) =>
  groups.map((g) => ({ label: g.label, total: g.total, rows: g.rows.map((r: Obj) => [r.kind, r.kind === "Project" ? "" : r.id, r.title, r.sub, r.pid ?? ""]) }));
const proto = (q: string) => view(searchWorkspace({ ...protoState, searchQuery: q }, "owner", ME));
const app = (q: string) => view(searchSnapshot(snap, q));

// Every word in the seed's titles and note texts, single letters, and phrases.
const words = new Set<string>(["a", "e", "s", "t", "launch ", " LAUNCH", "the website", "zzqx", "", "   "]);
const addWords = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).forEach((w) => w.length > 1 && words.add(w));
for (const t of Object.values<Obj>(state.tasks)) addWords(t.name);
for (const sp of state.spaces) for (const p of sp.projects) addWords(p.name);
for (const n of [...state.pnotes, ...Object.values<Obj[]>(state.projNotes).flat()]) addWords(`${n.title} ${richTextToPlain(n.body)}`);

describe("header search (search.js parity on the seed)", () => {
  it("returns the prototype's groups, totals, rows and order for every word in the seed", () => {
    for (const q of words) expect(app(q), JSON.stringify(q)).toEqual(proto(q));
  });
  it("the cases above include capped groups, done tasks, subtasks, body-only note matches and no results", () => {
    const all = [...words].map((q) => searchSnapshot(snap, q));
    expect(all.some((g) => g.some((x) => x.label === "Tasks" && x.total > 5 && x.rows.length === 5))).toBe(true);
    expect(all.some((g) => g.some((x) => x.label === "Notes" && x.rows.some((r) => r.pid)))).toBe(true);
    expect(all.some((g) => g.some((x) => x.rows.some((r) => r.task?.status === "done")))).toBe(true);
    expect(all.some((g) => g.some((x) => x.rows.some((r) => r.sub.startsWith("Subtask of "))))).toBe(true);
    expect(all.some((g) => g.some((x) => x.rows.some((r) => r.kind === "Note" && r.sub.includes("…"))))).toBe(true);
    expect(searchSnapshot(snap, "zzqx")).toEqual([]);
  });
  it("ranks open tasks first, then titles starting with the query", () => {
    for (const q of words) {
      for (const g of searchSnapshot(snap, q)) {
        const rank = g.rows.map((r) => (r.task?.status === "done" ? 2 : 0) + (r.title.toLowerCase().startsWith(q.trim().toLowerCase()) ? 0 : 1));
        expect(rank, `${q} ${g.label}`).toEqual([...rank].sort((a, b) => a - b));
      }
    }
  });
});

describe("note snippets (search.js:6-10, :77)", () => {
  it("the first 80 characters, or 20 before a match past character 30, with an ellipsis", () => {
    const text = "x".repeat(40) + " needle " + "y".repeat(100);
    expect(noteSnippet(`<p>${text}</p>`, "needle").sub).toBe(`…${text.slice(21, 101)}`);
    expect(noteSnippet("<p>needle in a haystack</p>", "needle").sub).toBe("needle in a haystack");
    expect(noteSnippet("<h2>One</h2><ul><li>two</li></ul>", "two").text).toBe("One two");
  });
  it("an untitled note, and a project note's sub line", () => {
    const s = { ...snap, notes: { u1: { ...Object.values(snap.notes)[0], id: "u1", kind: "project", projectId: snap.projects[0].id, title: "", html: "<p>findme</p>" } } } as Snapshot;
    const row = searchSnapshot(s, "findme")[0].rows[0];
    expect(row).toMatchObject({ kind: "Note", title: "Untitled note", pid: snap.projects[0].id, sub: `${snap.projects[0].name} · findme` });
  });
});

describe("the Notes page filter (TMB:5948-5966)", () => {
  it("matches the title, the text or the project's name; an empty query matches all", () => {
    const n = { title: "Launch checklist", html: "<p>Review the mobile layout</p>" };
    expect(noteMatches(n, "Website", "")).toBe(true);
    expect(noteMatches(n, "Website", " LAUNCH ")).toBe(true);
    expect(noteMatches(n, "Website", "mobile")).toBe(true);
    expect(noteMatches(n, "Website", "website")).toBe(true);
    expect(noteMatches(n, "", "budget")).toBe(false);
  });
});
