// Turning what an AI app says ("me", a name, "In Review") into ids, inside
// what the person can see. A name that fits nothing or several things is an
// error that lists the choices, never a guess.
import { z } from "zod";
import type { Snapshot } from "../snapshot.ts";
import { projectStatuses, type Status, type Task } from "../../lib/tasks.ts";
import { statusPlaces } from "../../lib/taskMutations.ts";
import { isIsoDate } from "../../lib/estimates.ts";
import { mentionedPeople } from "../../lib/mentions.ts";
import { markdownToHtml, toRichHtml } from "../../lib/richText.ts";
import type { Sprint } from "../../lib/sprints.ts";
import { ToolError } from "./tool.ts";

// ---- Arguments several tools share ----------------------------------------

const ref = z.string().min(1).max(200);
export const taskArg = z.string().min(1).max(64).describe("The task's id");
export const idArg = z.string().min(1).max(64);
export const projectArg = ref.describe("A project's id or exact name");
export const spaceArg = ref.describe("A space's id or exact name");
export const folderArg = ref.describe("A folder's id or exact name");
export const personArg = ref.describe('"me", or a person\'s id, email or full name');
export const sprintArg = ref.describe('A sprint\'s id or exact name, or "active"');
export const dateArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isIsoDate, "There is no such date").describe("YYYY-MM-DD");
export const clockArg = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("HH:MM, 24-hour, workspace time");
export const richTextArg = z.string().max(50_000).describe("Markdown, or HTML that starts with a tag such as <p>");

// ---- Lookups --------------------------------------------------------------

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function pick<T extends { id: string; name: string }>(what: string, rows: readonly T[], wanted: string, label: (r: T) => string = (r) => r.name): T {
  const byId = rows.find((r) => r.id === wanted);
  if (byId) return byId;
  const named = rows.filter((r) => same(r.name, wanted));
  if (named.length === 1) return named[0];
  if (named.length) throw new ToolError(`Several ${what}s are called "${wanted}". Use an id: ${named.map((r) => `${r.id} (${label(r)})`).join(", ")}.`);
  const near = rows.slice(0, 30).map((r) => label(r));
  throw new ToolError(`No ${what} "${wanted}" that this person can see.${near.length ? ` There ${near.length === 1 ? "is" : "are"}: ${near.join(", ")}${rows.length > 30 ? "…" : ""}.` : ""}`);
}

export const spaceName = (s: Snapshot, id: string) => s.spaces.find((x) => x.id === id)?.name ?? "";
export const findSpace = (s: Snapshot, wanted: string) => pick("space", s.spaces, wanted);
export const findFolder = (s: Snapshot, wanted: string) => pick("folder", s.folders, wanted, (f) => `${spaceName(s, f.spaceId)} / ${f.name}`);
export const findProject = (s: Snapshot, wanted: string) => pick("project", s.projects, wanted, (p) => `${spaceName(s, p.spaceId)} / ${p.name}`);

export type PlaceKind = "space" | "folder" | "project";
export const findPlace = (s: Snapshot, kind: PlaceKind, wanted: string): { id: string; name: string } =>
  kind === "space" ? findSpace(s, wanted) : kind === "folder" ? findFolder(s, wanted) : findProject(s, wanted);

export function findPerson(s: Snapshot, wanted: string) {
  if (same(wanted, "me")) return s.people.find((p) => p.id === s.me.id)!;
  const byEmail = s.people.find((p) => p.email && same(p.email, wanted));
  return byEmail ?? pick("person", s.people, wanted, (p) => p.name);
}

export function findTask(s: Snapshot, id: string): Task {
  const t = s.tasks[id];
  if (!t) throw new ToolError(`No task ${id} that this person can see. Use the id list_tasks or search gives.`);
  return t;
}

export const statusesOf = (s: Snapshot, projectId: string): Status[] => projectStatuses(statusPlaces(s), projectId);
export const findStatus = (s: Snapshot, projectId: string, wanted: string): Status => pick("status", statusesOf(s, projectId), wanted);

export function findSprint(s: Snapshot, wanted: string): Sprint {
  if (same(wanted, "active")) {
    const active = s.sprints.find((x) => x.status === "active");
    if (!active) throw new ToolError("No sprint is active.");
    return active;
  }
  return pick("sprint", s.sprints, wanted, (x) => `${x.name} (${x.status})`);
}

/**
 * Markdown or HTML as the app's own rich text. HTML only when it starts as a
 * block of it: Markdown may well mention `Array<string>` or `<div>`, which
 * lib/richText.ts would take for tags and drop.
 */
export const rich = (text: string) => (/^\s*<(?:p|h[1-4]|ul|ol|blockquote|pre|hr|br|img)\b[^>]*>/i.test(text) ? toRichHtml(text) : markdownToHtml(text));

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * A comment's text, with each "@Full Name" or "@id" made a mention of that
 * one person. The app takes any word of a name after "@" as well, so what is
 * left must not fit several people.
 */
export function richComment(s: Snapshot, text: string): string {
  const people = s.people.flatMap((p) => [p.name, p.id].filter(Boolean).map((label) => ({ label, p }))).sort((a, b) => b.label.length - a.label.length);
  if (!people.length) return rich(text);
  const at = new RegExp(`(^|[\\s(])@(${people.map((x) => escapeRe(escapeText(x.label))).join("|")})(?![\\p{L}\\p{N}_-])`, "giu");
  const html = rich(text)
    .split(/(<[^>]*>)/)
    .map((part) =>
      part.startsWith("<")
        ? part
        : part.replace(at, (_all, before: string, label: string) => {
            const who = [...new Set(people.filter((x) => same(escapeText(x.label), label)).map((x) => x.p))];
            if (who.length > 1) throw new ToolError(`Several people are called "${who[0].name}". Mention one by id: ${who.map((p) => `@${p.id} (${p.email || p.role})`).join(", ")}.`);
            return `${before}<span data-mention-uid="${who[0].id}" contenteditable="false" class="zt-mention">@${escapeText(who[0].name)}</span>`;
          }),
    )
    .join("");
  const typed = html.replace(/<span data-mention-uid[^>]*>[^<]*<\/span>/g, "");
  for (const [, word] of typed.matchAll(/(?:^|[\s(>])@([\p{L}\p{N}_.-]+)/gu)) {
    const fits = mentionedPeople(`<p>@${word}</p>`, s.people.map((p) => ({ uid: p.id, name: p.name })));
    if (fits.length > 1) throw new ToolError(`"@${word}" fits several people. Write the full name: ${s.people.filter((p) => fits.includes(p.id)).map((p) => `@${p.name}`).join(", ")}.`);
  }
  return html;
}

/** The app reads a bare number as hours. An AI app may well mean minutes, so it has to say. */
export function needUnit(text: string): string {
  if (/^\s*[1-9]\d*(?:\.\d+)?\s*$|^\s*0?\.\d+\s*$/.test(text)) throw new ToolError(`Say hours or minutes: "${text.trim()}h" or "${text.trim()}m".`);
  return text;
}
