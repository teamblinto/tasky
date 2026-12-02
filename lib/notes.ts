// Notes (Phase 8; feature-inventory A §3.14–3.16, architecture.md §7.2–7.3):
// personal notes (one owner, shareable read-only by link) and project notes
// (everyone who can open the project). One table; the body is a shared
// document (`ws:<workspace>:note:<id>`), everything else ordinary columns.
// This file holds what client and server both run: the snapshot shape,
// each mutation's input schema, the optimistic applies (R1), and the
// prototype's ordering and display rules.
import { z } from "zod";
import type { Snapshot } from "../server/snapshot.ts";
import { ID_PATTERN } from "./ids.ts";
import type { Mutation } from "./store.ts";

/** NoteColorPopover's colours (lib/colors.js:16-28), name and value. */
export const NOTE_COLORS = [
  ["Default", "#FFFFFF"],
  ["Coral", "#FAAFA8"],
  ["Peach", "#F39F76"],
  ["Sand", "#FFF8B8"],
  ["Mint", "#E2F6D3"],
  ["Sage", "#B4DDD3"],
  ["Fog", "#D4E4ED"],
  ["Storm", "#AECCDC"],
  ["Dusk", "#D3BFDB"],
  ["Blossom", "#F6E2DD"],
  ["Clay", "#E9E3D4"],
] as const;
const COLOR_VALUES = NOTE_COLORS.map(([, value]) => value) as unknown as [string, ...string[]];

/** A note as the client holds it (the snapshot's `notes`, by id). */
export type NoteView = {
  id: string;
  kind: "personal" | "project";
  /** Project notes: their project. Personal notes: the project tag, when the caller can open it. */
  projectId: string | null;
  title: string;
  color: string;
  pinned: boolean;
  /** Personal: newest first (the prototype's `ord`, descending). Project: as kept (ascending). */
  position: number;
  /** Personal notes: shared by "Copy link" (anyone in the workspace may read it). */
  shared: boolean;
  /** The server-derived, sanitised HTML of the body. */
  html: string;
  /** The author (a project note's "Added by"); a personal note's owner. */
  by: string | null;
  updatedAt: number | null;
  updatedBy: string | null;
  createdAt: number;
};

/**
 * A personal note's card and editor background (TMB:5976, 6195): the
 * colour once it was picked (`colorChanged`). Every colour picked is one of
 * NOTE_COLORS, so a colour outside it (seed data) was never picked: white.
 */
export const noteBackground = (note: Pick<NoteView, "kind" | "color">): string =>
  note.kind === "project" || (COLOR_VALUES as string[]).includes(note.color) ? note.color || "#FFFFFF" : "#FFFFFF";

/** Personal notes newest first (ord desc), project notes as kept (TMB:5952-5956; projectNotes.js:383-386). */
export function sortNotes(list: NoteView[]): NoteView[] {
  return list.slice().sort((a, b) => (a.kind === "personal" ? b.position - a.position : a.position - b.position) || (a.kind === "personal" ? b.createdAt - a.createdAt : a.createdAt - b.createdAt));
}

/** The caller's personal notes, in order. */
export const personalNotes = (s: Snapshot, me: string): NoteView[] => sortNotes(Object.values(s.notes ?? {}).filter((n) => n.kind === "personal" && n.by === me));
/** Project `pid`'s notes, in order. */
export const projectNotes = (s: Snapshot, pid: string): NoteView[] => sortNotes(Object.values(s.notes ?? {}).filter((n) => n.kind === "project" && n.projectId === pid));

/** The position a new note takes: on top (TMB:5873, `noteOrd` starts at 100; projectNotes.js:142-155). */
export function newPosition(existing: { position: number }[], kind: NoteView["kind"]): number {
  if (kind === "personal") return Math.max(100, ...existing.map((n) => n.position)) + 1;
  return existing.length ? Math.min(...existing.map((n) => n.position)) - 1 : 0;
}

/** Project notes: the author, owners and managers delete (projectNotes.js:61-62). Personal: the owner. */
export function canDeleteNote(note: Pick<NoteView, "kind" | "by">, userId: string, role: string): boolean {
  if (note.kind === "personal") return note.by === userId;
  return note.by === userId || role === "owner" || role === "manager";
}

/** "Copy of {title}", or no title (TMB:6368; projectNotes.js:552). */
export const copyTitle = (title: string) => (title.trim() ? `Copy of ${title}` : "");

// ---------------------------------------------------------------------------
// Mutations (server/notes.ts runs them; each schema is .strict(), SEC-4).
// ---------------------------------------------------------------------------

const newId = z.string().regex(ID_PATTERN);
const ref = z.string().min(1).max(64);
const title = z.string().max(1000);
const color = z.enum(COLOR_VALUES);
/** A base64 Y update (architecture.md §7.2): under the 256 KiB request limit, so well under the 2 MiB document limit. */
const yUpdate = z.string().max(300_000).regex(/^[A-Za-z0-9+/]*={0,2}$/);

export const NOTE_SCHEMAS = {
  /** The composer, on close (TMB:5863-5892; projectNotes.js:136-158): the body is the composer's Y.Doc. */
  "note.create": z
    .object({ id: newId, kind: z.enum(["personal", "project"]), projectId: z.union([ref, z.literal("")]), title, color, pinned: z.boolean(), body: yUpdate })
    .strict(),
  /** Title (a draft, committed on blur), colour, pin and a personal note's project tag (TMB:6219-6228). */
  "note.update": z
    .object({
      id: ref,
      patch: z.object({ title: title.optional(), color: color.optional(), pinned: z.boolean().optional(), projectId: z.union([ref, z.literal("")]).optional() }).strict(),
    })
    .strict(),
  /** Copy link shares a personal note; Stop sharing undoes it (TMB:6247-6335). */
  "note.share": z.object({ id: ref, shared: z.boolean() }).strict(),
  /** Make a copy, just after the original (TMB:6355-6393; projectNotes.js:530-570). */
  "note.duplicate": z.object({ id: ref, newId }).strict(),
  /** Delete note: to Trash when it has anything in it (Model:1428-1456). */
  "note.delete": z.object({ id: ref }).strict(),
  /** Closing an emptied note (architecture.md §7.2): deleted only if nothing is in it and nobody else has it open. */
  "note.closeEmpty": z.object({ id: ref }).strict(),
} as const;

export type NoteMutationName = keyof typeof NOTE_SCHEMAS;
export type NoteArgs<N extends NoteMutationName> = z.infer<(typeof NOTE_SCHEMAS)[N]>;
export type NoteResult = { notes: NoteView[]; removed: string[] };

const withNotes = (s: Snapshot, notes: NoteView[], removed: string[] = []): Snapshot => {
  const next = { ...(s.notes ?? {}) };
  for (const id of removed) delete next[id];
  for (const n of notes) next[n.id] = n;
  return { ...s, notes: next };
};

/** The rows as committed replace the optimistic ones. */
const commitNotes = (s: Snapshot, result: unknown): Snapshot => {
  const r = result as Partial<NoteResult> | null;
  return r && Array.isArray(r.notes) ? withNotes(s, r.notes, r.removed ?? []) : s;
};

/** The client's optimistic change for each note mutation (R1). */
export function noteMutation<N extends NoteMutationName>(me: string, name: N, args: NoteArgs<N>, extra: { html?: string } = {}): Mutation<Snapshot> {
  const now = Date.now();
  const apply = (s: Snapshot): Snapshot => {
    const notes = s.notes ?? {};
    switch (name) {
      case "note.create": {
        const a = args as NoteArgs<"note.create">;
        const kind = a.kind;
        const siblings = Object.values(notes).filter((n) => n.kind === kind && (kind === "personal" ? n.by === me : n.projectId === a.projectId));
        const note: NoteView = {
          id: a.id,
          kind,
          projectId: a.projectId || null,
          title: a.title,
          color: a.color,
          pinned: a.pinned,
          position: newPosition(siblings, kind),
          shared: false,
          html: extra.html ?? "",
          by: me,
          updatedAt: now,
          updatedBy: me,
          createdAt: now,
        };
        return withNotes(s, [note]);
      }
      case "note.update": {
        const a = args as NoteArgs<"note.update">;
        const n = notes[a.id];
        if (!n) return s;
        const p = a.patch;
        return withNotes(s, [
          {
            ...n,
            ...(p.title !== undefined ? { title: p.title, updatedAt: now, updatedBy: me } : {}),
            ...(p.color !== undefined ? { color: p.color } : {}),
            ...(p.pinned !== undefined ? { pinned: p.pinned } : {}),
            ...(p.projectId !== undefined && n.kind === "personal" ? { projectId: p.projectId || null } : {}),
          },
        ]);
      }
      case "note.share": {
        const a = args as NoteArgs<"note.share">;
        const n = notes[a.id];
        return n ? withNotes(s, [{ ...n, shared: a.shared }]) : s;
      }
      case "note.duplicate": {
        const a = args as NoteArgs<"note.duplicate">;
        const n = notes[a.id];
        if (!n) return s;
        // Just after the original: personal notes sort descending, project notes ascending.
        const step = n.kind === "personal" ? -1 : 1;
        const moved = Object.values(notes)
          .filter((x) => x.kind === n.kind && (n.kind === "personal" ? x.by === n.by : x.projectId === n.projectId) && (step < 0 ? x.position < n.position : x.position > n.position))
          .map((x) => ({ ...x, position: x.position + step }));
        const copy: NoteView = { ...n, id: a.newId, title: copyTitle(n.title), pinned: false, shared: false, position: n.position + step, by: me, updatedAt: now, updatedBy: me, createdAt: now };
        return withNotes(s, [...moved, copy]);
      }
      case "note.delete":
        return withNotes(s, [], [(args as NoteArgs<"note.delete">).id]);
      case "note.closeEmpty": {
        // Gone at once only if this copy is untitled too; otherwise (a title
        // emptied in another tab may not have reached this one yet) the
        // server's answer decides.
        const id = (args as NoteArgs<"note.closeEmpty">).id;
        return s.notes?.[id]?.title.trim() ? s : withNotes(s, [], [id]);
      }
    }
    return s;
  };
  return { name, args: args as Record<string, unknown>, apply, commit: (s, result) => commitNotes(s, result) };
}

/**
 * Whether closing a note deletes it (architecture.md §7.2; TMB:6172-6185;
 * projectNotes.js:407-417): its title and text are empty, nobody else has
 * it open, and (project notes) the caller may delete it.
 */
export function closeEmptyDecision(input: { title: string; html: string; otherConnections: number; mayDelete: boolean; isEmpty: (html: string) => boolean }): boolean {
  return input.mayDelete && !input.title.trim() && input.isEmpty(input.html) && input.otherConnections === 0;
}
