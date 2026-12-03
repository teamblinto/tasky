// Settings → Integrations (model/integrations.js; feature-inventory B3 §13,
// §14): the token rules, the export's Location tree, and the export CSV.
// Pure: the client builds the Export dialog from its snapshot with these,
// and the server builds the file from its own scoped read (server/integrations.ts).

export const TOKEN_LIMIT = 50;
/** Days until a token expires (integrations.js:29); 0 is never (O13: "Never" is the default). */
export const TOKEN_EXPIRY = { never: 0, "30d": 30, "90d": 90, "1y": 365 } as const;
export type TokenExpiry = keyof typeof TOKEN_EXPIRY;
export const EXPIRY_OPTS: [TokenExpiry, string][] = [
  ["never", "Never"],
  ["30d", "30 days"],
  ["90d", "90 days"],
  ["1y", "1 year"],
];
/** "tsk_" + 32 hex characters (128 random bits). */
export const TOKEN_PATTERN = /^tsk_[0-9a-f]{32}$/;

/** One of the caller's tokens, as Settings → Tasky API lists it. Never the token or its hash. */
export type TokenView = { id: string; desc: string; last4: string; createdAt: string; expiresAt: string | null; lastUsedAt: string | null };

/** A row of the Imports / Exports history (`imports`; mockData.js:1379-1424). */
export type ImportView = {
  id: string;
  kind: string;
  by: string | null;
  at: string;
  status: string;
  total: number | null;
  done: number | null;
  failed: number | null;
  error: string | null;
  /** Exports: the optional parts, the place names as they were, and the project keys. */
  parts?: string[];
  places?: string[];
  projects?: string[];
};

export const SOURCE_NAMES: Record<string, string> = { clickup: "ClickUp", spreadsheet: "Spreadsheet", export: "Export" };
export const PART_NAMES = { tasks: "Tasks", time: "Time entries", comments: "Comments" } as const;
export const EXTRA_PARTS = ["time", "comments"] as const;
export type ExtraPart = (typeof EXTRA_PARTS)[number];
/** Tasks always, then the extras asked for, in a fixed order. */
export const partsOf = (extras: readonly string[] | undefined) => ["tasks", ...EXTRA_PARTS.filter((p) => (extras ?? []).includes(p))];

/** A project's key in the Location picker (integrations.js projectKey). */
export const projectKey = (id: string) => `pj:${id}`;
export const projectIdOf = (key: string) => (key.startsWith("pj:") ? key.slice(3) : "");

type Place = { id: string; name: string; position: number };
type ProjectPlace = Place & { spaceId: string; folderId: string | null };
export type PlaceRow = { key: string; kind: "space" | "folder" | "project"; name: string; ini?: string; depth: number; parent: string | null; projects: string[] };

const byPosition = <T extends { position: number }>(list: readonly T[]) => [...list].sort((a, b) => a.position - b.position);

/**
 * exportPlaces: the spaces, folders and projects the caller can open (the
 * lists are already scoped), as tree rows in sidebar order: in a space, its
 * folders with their projects, then the projects directly in it. Spaces and
 * folders with no project are left out.
 */
export function exportPlaces(spaces: readonly (Place & { id: string })[], folders: readonly (Place & { spaceId: string })[], projects: readonly ProjectPlace[]): PlaceRow[] {
  const rows: PlaceRow[] = [];
  const all = byPosition(projects);
  for (const s of byPosition(spaces)) {
    const mine = all.filter((p) => p.spaceId === s.id);
    if (!mine.length) continue;
    const sk = `sp:${s.id}`;
    rows.push({ key: sk, kind: "space", name: s.name, ini: (s.name.trim()[0] || "?").toUpperCase(), depth: 0, parent: null, projects: mine.map((p) => projectKey(p.id)) });
    const inSpace = byPosition(folders).filter((f) => f.spaceId === s.id && mine.some((p) => p.folderId === f.id));
    for (const f of inSpace) {
      const inside = mine.filter((p) => p.folderId === f.id);
      rows.push({ key: `fd:${f.id}`, kind: "folder", name: f.name, depth: 1, parent: sk, projects: inside.map((p) => projectKey(p.id)) });
      for (const p of inside) rows.push({ key: projectKey(p.id), kind: "project", name: p.name, depth: 2, parent: `fd:${f.id}`, projects: [projectKey(p.id)] });
    }
    for (const p of mine.filter((q) => !inSpace.some((f) => f.id === q.folderId))) {
      rows.push({ key: projectKey(p.id), kind: "project", name: p.name, depth: 1, parent: sk, projects: [projectKey(p.id)] });
    }
  }
  return rows;
}

/** The names of the places `keys` cover, at the highest level (a whole space, a whole folder, else projects). */
export function placeNames(rows: readonly PlaceRow[], keys: readonly string[]): string[] {
  const picked = new Set(keys);
  const full = new Set(rows.filter((r) => r.projects.length && r.projects.every((k) => picked.has(k))).map((r) => r.key));
  return rows.filter((r) => full.has(r.key) && !(r.parent && full.has(r.parent))).map((r) => r.name);
}

/** "Website, Campaign", or past three "Website, Campaign, +3 more". */
export const placesText = (names: readonly string[]) => (names.length > 3 ? `${names.slice(0, 2).join(", ")}, +${names.length - 2} more` : names.join(", "));

export type ExportRows = {
  tasks: { name: string; project: string; status: string; assignee: string; due: string; priority: string }[];
  time: { task: string; project: string; person: string; date: string; duration: string; note: string }[];
  comments: { task: string; project: string; person: string; date: string; text: string }[];
};

/**
 * One CSV cell. A value a spreadsheet would read as a formula (starting with
 * =, +, -, @, a tab or a carriage return) gets a leading apostrophe, so it
 * stays text (security.md F17; the prototype's csvCell, integrations.js:178,
 * didn't). Then RFC 4180 quoting.
 */
export function csvCell(value: unknown): string {
  let s = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** exportFile: one sheet with a Type column, CRLF line ends; named for the day of `at` (UTC). */
export function exportCsv(rows: ExportRows, at: Date): { name: string; text: string } {
  const lines: unknown[][] = [["Type", "Task", "Project", "Status", "Person", "Date", "Details"]];
  for (const t of rows.tasks) lines.push(["Task", t.name, t.project, t.status, t.assignee, t.due, t.priority]);
  for (const l of rows.time) lines.push(["Time entry", l.task, l.project, "", l.person, l.date, [l.duration, l.note].filter(Boolean).join(" · ")]);
  for (const c of rows.comments) lines.push(["Comment", c.task, c.project, "", c.person, c.date, c.text]);
  return { name: `tasky-export-${at.toISOString().slice(0, 10)}.csv`, text: lines.map((l) => l.map(csvCell).join(",")).join("\r\n") };
}
