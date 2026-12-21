// Header search (prototype lib/search.js; feature-inventory A §1.9,
// architecture.md §3.6). Client-side over the scoped snapshot only: it
// searches what the store holds, so a guest can't find what isn't shared
// with them. No search endpoint (S8: done tasks stay in the snapshot).
import type { Snapshot } from "../server/snapshot.ts";
import { personalNotes, projectNotes } from "./notes.ts";
import { richTextToPlain } from "./richText.ts";
import type { Task } from "./tasks.ts";

export type SearchRow = {
  key: string;
  id: string;
  kind: "Task" | "Project" | "Note";
  title: string;
  sub: string;
  task?: Task;
  /** Notes: the body's plain text. */
  body?: string;
  /** Project notes: their project's id. */
  pid?: string;
};
export type SearchGroup = { label: "Tasks" | "Projects" | "Notes"; total: number; rows: SearchRow[] };

/** A note's text as one line, and the part around the match (`q`, lower case) (search.js:6-10). */
export function noteSnippet(html: string, q: string): { text: string; sub: string } {
  const text = richTextToPlain(html).replace(/\s+/g, " ").trim();
  const at = text.toLowerCase().indexOf(q);
  return { text, sub: at > 30 ? `…${text.slice(at - 20, at + 60)}` : text.slice(0, 80) };
}

const byPosition = <T extends { position: number }>(list: readonly T[]) => [...list].sort((a, b) => a.position - b.position);

/** The groups the results popover shows for `query` (searchWorkspace, search.js:12-106), or up to `most` rows in each. */
export function searchSnapshot(s: Snapshot, query: string, most?: number): SearchGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const has = (v: string | undefined) => String(v || "").toLowerCase().includes(q);
  const starts = (v: string) => (String(v || "").toLowerCase().startsWith(q) ? 0 : 1);
  // Sidebar order: spaces, then each space's projects.
  const projects = byPosition(s.spaces).flatMap((sp) => byPosition(s.projects.filter((p) => p.spaceId === sp.id)).map((p) => ({ p, space: sp.name })));
  const projectOf = new Map(projects.map((x) => [x.p.id, x]));

  const tasks: SearchRow[] = Object.values(s.tasks).map((t) => {
    const parent = t.parent ? s.tasks[t.parent] : undefined;
    const place = projectOf.get(t.projectId);
    return {
      key: `t:${t.id}`,
      id: t.id,
      kind: "Task",
      title: t.name,
      task: t,
      sub: parent ? `Subtask of ${parent.name}` : [place?.space, place?.p.name || "No project"].filter(Boolean).join(" / "),
    };
  });
  const projectRows: SearchRow[] = projects.map(({ p, space }) => ({ key: `p:${p.id}`, id: p.id, kind: "Project", title: p.name, sub: space }));
  const own: SearchRow[] = personalNotes(s, s.me.id).map((n) => {
    const m = noteSnippet(n.html, q);
    return { key: `n:${n.id}`, id: n.id, kind: "Note", title: n.title || "Untitled note", body: m.text, sub: m.sub };
  });
  // Project notes of the projects in the snapshot: the ones this person can open.
  const shared: SearchRow[] = projects.flatMap(({ p }) =>
    projectNotes(s, p.id).map((n) => {
      const m = noteSnippet(n.html, q);
      return { key: `pn:${n.id}`, id: n.id, pid: p.id, kind: "Note", title: n.title || "Untitled note", body: m.text, sub: m.sub ? `${p.name} · ${m.sub}` : p.name };
    }),
  );

  const groups: [SearchGroup["label"], SearchRow[], number][] = [
    ["Tasks", tasks, 5],
    ["Projects", projectRows, 4],
    ["Notes", [...own, ...shared], 4],
  ];
  return groups.flatMap(([label, rows, cap]) => {
    const found = rows
      .filter((r) => has(r.title) || (r.kind === "Note" && has(r.body)))
      // Open tasks before done ones, then titles that start with the query (a stable sort keeps the rest in order).
      .sort((a, b) => (a.kind === "Task" ? +(a.task!.status === "done") - +(b.task!.status === "done") : 0) || starts(a.title) - starts(b.title));
    return found.length ? [{ label, total: found.length, rows: found.slice(0, most ?? cap) }] : [];
  });
}

/** The Notes page's filter (TMB:5948-5966): title, text and project name contain the query. */
export function noteMatches(note: { title: string; html: string }, projectName: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || `${note.title} ${richTextToPlain(note.html)} ${projectName}`.toLowerCase().includes(q);
}
