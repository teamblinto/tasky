/* eslint-disable @typescript-eslint/no-explicit-any -- maps untyped prototype JSON */
// The parity seed (fixtures/seed.json, the prototype's saved state) ↔ rows.
//
//   seedToRows(seed)          the prototype's state → one row array per table
//   rowsToState(rows, uid)    rows → the prototype's state, as `uid` sees it
//
// Both are pure. db/seed/db.ts inserts and reads the rows. IDs are kept
// as they are. Every name-based reference becomes an ID (R4). Every field
// is either stored or listed in TRANSFORMS (db/seed/transforms.ts), and
// the round-trip test (tests/db/seed-roundtrip.test.ts) proves it.
// See db/seed/MAPPING.md for the table of where each field goes.
import { blockedName, cleanFileName, fileUrl, sniff, SNIFF_BYTES, uploadRule, type OwnerType } from "../../lib/files.ts";
import { ID_PATTERN } from "../../lib/ids.ts";
import { richTextToPlain } from "../../lib/richText.ts";

type Obj = Record<string, any>;

/** The workspace ID for the seed's workspace: the prototype has none. */
export const SEED_WORKSPACE_ID = "noorstudio";

/** Personal settings inside `set` (P:26-36 PERSONAL_SETTING_KEYS, plus the photo keys, TM:796). */
export const PERSONAL_SET_KEYS = ["name", "title", "dept", "notif", "dateFmt", "time24", "navHidden", "avatar", "googlePhoto"];

/**
 * Per-account keys (mockData.js PER_ACCOUNT_KEYS) that become rows or
 * columns. The rest of an account's state is kept in memberships.prefs.
 */
const NORMALISED_ACCOUNT_KEYS = ["order", "favs", "favPlaces", "pnotes", "notes", "nState", "likes", "followed", "timer"];

/** Top-level state keys that are entities or workspace data (not per-account UI). */
export const ENTITY_KEYS = [
  "currentUid",
  "ownerId",
  "directory",
  "profiles",
  "set",
  "spaces",
  "tasks",
  "taskComments",
  "taskActivity",
  "taskMetadata",
  "trash",
  "imports",
  "apiTokens",
  "sprints",
  "projNotes",
  "pendingNotes",
  "accountStates",
  "demoNotifications",
];

/** Base task fields from the task factory (mockData.js:403-421): always present. */
const TASK_BASE = ["name", "project", "projectId", "status", "priority", "assignee", "pm", "due", "start", "time", "startTime", "dept", "estimate", "desc", "logs", "links"];
const TASK_OPTIONAL = ["parent", "sprintId", "outcome", "pmEstimate", "completedAt", "lastDone", "estimateDays", "estimateWork", "estimateWorkDays", "blockNote", "repeat", "outOfSprint", "attachments"];
const ESTIMATE_KEYS = ["estimate", "estimateDays", "estimateWork", "estimateWorkDays"];

export type Rows = {
  user: Obj[];
  workspaces: Obj[];
  creatorAllowlist: Obj[];
  memberships: Obj[];
  spaces: Obj[];
  folders: Obj[];
  projects: Obj[];
  placeAccess: Obj[];
  sprints: Obj[];
  trash: Obj[];
  tasks: Obj[];
  taskFollowers: Obj[];
  favorites: Obj[];
  comments: Obj[];
  commentLikes: Obj[];
  timeEntries: Obj[];
  activity: Obj[];
  notes: Obj[];
  notifications: Obj[];
  imports: Obj[];
  files: Obj[];
};

export type SeedFile = {
  frozenNow: string;
  timeZone: string;
  workspace: { slug: string; name: string; ownerUid: string };
  approvedCreators: string[];
  data: { version: number; state: Obj };
};

/** Data URLs (images in text, attachments) not imported: without a bucket, or not allowed (R7, security.md §8.7). */
export type SkippedImage = { where: string; bytes: number };

/** A seed file for the bucket (base64 bytes), put there by db/seed/db.ts uploadSeedFiles. */
export type SeedUpload = { key: string; mime: string; data: string };

/** A stable 10-character id for an image inside text, which the prototype gave none (FNV-1a and MurmurHash mixing). */
export function derivedFileId(seed: string): string {
  let a = 0x811c9dc5;
  let b = 0x5bd1e995;
  for (let i = 0; i < seed.length; i++) {
    a = Math.imul(a ^ seed.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ seed.charCodeAt(i), 0x5bd1e995);
  }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`.padEnd(10, "0").slice(0, 10);
}

const emptyToNull = (v: unknown) => (v === "" || v === undefined ? null : v);
const ms = (v: unknown) => (typeof v === "number" ? new Date(v) : null);
const pick = (o: Obj, keys: string[]) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
const omit = (o: Obj, keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

function assertKnownKeys(where: string, o: Obj, known: string[]): void {
  const unknown = Object.keys(o).filter((k) => !known.includes(k));
  if (unknown.length) throw new Error(`seed: unmapped keys at ${where}: ${unknown.join(", ")}`);
}

function allProjects(state: Obj): Obj[] {
  return (state.spaces || []).flatMap((s: Obj) => s.projects || []);
}

/** Finds data: image URLs in HTML strings; without a bucket they're reported, not imported (R7). */
function scanDataImages(where: string, html: unknown, skipped: SkippedImage[]): string {
  const text = typeof html === "string" ? html : "";
  for (const m of text.matchAll(/src="(data:[^"]*)"/g)) skipped.push({ where, bytes: m[1].length });
  return text;
}

// ---------------------------------------------------------------------------
// seed → rows
// ---------------------------------------------------------------------------

/**
 * `files`: a bucket is there (S3_*). Then every data URL (an image in text,
 * an attachment) becomes a files row and an upload, and the text's `src`
 * becomes /api/files/<id> (R7). Without one, Phase 1's behaviour: text keeps
 * its data URLs and they, and the attachments, are only reported.
 */
export function seedToRows(seed: SeedFile, opts: { files?: boolean } = {}): { rows: Rows; skippedImages: SkippedImage[]; uploads: SeedUpload[] } {
  const state = seed.data.state;
  const wsId = SEED_WORKSPACE_ID;
  const frozenNow = new Date(seed.frozenNow);
  const skipped: SkippedImage[] = [];
  const uploads: SeedUpload[] = [];
  const rows: Rows = {
    user: [], workspaces: [], creatorAllowlist: [], memberships: [], spaces: [], folders: [], projects: [],
    placeAccess: [], sprints: [], trash: [], tasks: [], taskFollowers: [], favorites: [], comments: [],
    commentLikes: [], timeEntries: [], activity: [], notes: [], notifications: [], imports: [], files: [],
  };
  const userOrNull = (uid: unknown) => (typeof uid === "string" && rows.user.some((u) => u.id === uid) ? uid : null);

  type SeedFileIn = { id: string; name: string; ownerType: OwnerType; ownerId: string; inline: boolean; uploadedBy: string | null; createdAt: Date | null; url: unknown };
  /** One data URL as a files row and an upload, checked like an upload (allowlist, limits); its id, or null when skipped. */
  const addFile = (where: string, f: SeedFileIn): string | null => {
    const url = typeof f.url === "string" ? f.url : "";
    const m = /^data:[^,;]*;base64,([A-Za-z0-9+/=]+)$/.exec(url);
    const bytes = m ? Buffer.from(m[1], "base64") : null;
    const name = cleanFileName(f.name);
    const rule = uploadRule(f.ownerType, f.inline);
    const mime = bytes && !blockedName(name) && bytes.length <= rule.limit ? sniff(bytes.subarray(0, SNIFF_BYTES), bytes.length <= SNIFF_BYTES, rule.imagesOnly) : null;
    if (!m || !mime) {
      skipped.push({ where, bytes: url.length });
      return null;
    }
    const key = `ws/${wsId}/${f.id}`;
    rows.files.push({ id: f.id, workspaceId: wsId, key, name, size: bytes!.length, mime, uploadedBy: f.uploadedBy, ownerType: f.ownerType, ownerId: f.ownerId, inline: f.inline, createdAt: f.createdAt });
    uploads.push({ key, mime, data: m[1] });
    return f.id;
  };
  /** A text's data-URL images: uploaded and pointed at /api/files/<id>, or (no bucket) reported and kept. */
  const textImages = (where: string, html: unknown, ownerType: OwnerType, ownerId: string, by: unknown): string => {
    if (!opts.files) return scanDataImages(where, html, skipped);
    let i = 0;
    return (typeof html === "string" ? html : "").replace(/(<img\b[^>]*?\bsrc=")(data:[^"]*)"/g, (all, pre: string, url: string) => {
      const at = `${where}#${i++}`;
      const id = addFile(at, { id: derivedFileId(at), name: "image", ownerType, ownerId, inline: true, uploadedBy: userOrNull(by), createdAt: null, url });
      return id ? `${pre}${fileUrl(id)}"` : all;
    });
  };
  /** A task's or comment's attachments (attachments.js records); reported only, without a bucket. */
  const attachments = (where: string, list: unknown, ownerType: "task" | "comment", ownerId: string, by: unknown) => {
    for (const a of (Array.isArray(list) ? list : []) as Obj[]) {
      assertKnownKeys(`${where}[${a.id}]`, a, ["id", "name", "size", "type", "url", "addedBy", "addedOn"]);
      if (!opts.files) {
        skipped.push({ where: `${where}.${a.id}`, bytes: String(a.url || "").length });
        continue;
      }
      const id = ID_PATTERN.test(a.id) ? a.id : derivedFileId(`${where}.${a.id}`);
      addFile(`${where}.${a.id}`, { id, name: a.name, ownerType, ownerId, inline: false, uploadedBy: userOrNull(a.addedBy ?? by), createdAt: ms(a.addedOn), url: a.url });
    }
  };

  const projectByName = new Map<string, Obj>(allProjects(state).map((p: Obj) => [p.name, p]));
  const projectIdByName = (name: string, where: string) => {
    if (!name) return null;
    const p = projectByName.get(name);
    if (!p) throw new Error(`seed: ${where} names unknown project "${name}"`);
    return p.id;
  };
  const uidByName = new Map<string, string>((state.directory || []).map((p: Obj) => [p.name, p.uid]));

  // People: users for everyone who has signed in (the directory), and one
  // membership per person on the directory or the team list.
  const people = new Map<string, Obj>();
  for (const p of state.directory || []) {
    assertKnownKeys(`directory[${p.uid}]`, p, ["uid", "name", "email", "role", "title", "dept", "status", "photo"]);
    rows.user.push({ id: p.uid, name: p.name, email: p.email, emailVerified: true, image: p.photo || null });
    people.set(p.email.toLowerCase(), { ...p, inDirectory: true });
  }
  for (const m of state.set?.members || []) {
    assertKnownKeys(`set.members[${m.email}]`, m, ["uid", "name", "email", "role", "title", "dept", "status", "photo"]);
    const known = people.get(m.email.toLowerCase());
    if (known) {
      for (const k of ["uid", "name", "role", "title", "dept", "status", "photo"]) {
        if ((m[k] ?? "") !== (known[k] ?? "")) throw new Error(`seed: set.members and directory disagree on ${m.email}.${k}`);
      }
    } else {
      people.set(m.email.toLowerCase(), m);
    }
  }
  // The team list (Settings → Team) is everyone but the owner, who is always in.
  const teamList = (state.set?.members || []).map((m: Obj) => m.email.toLowerCase()).sort();
  const everyoneButOwner = [...people.values()].filter((p) => p.uid !== state.ownerId).map((p) => p.email.toLowerCase()).sort();
  if (JSON.stringify(teamList) !== JSON.stringify(everyoneButOwner)) throw new Error("seed: set.members isn't everyone but the owner");
  const accountStates: Obj = state.accountStates || {};
  for (const p of people.values()) {
    const account = accountStates[p.uid] || {};
    const profile: Obj = { ...(state.profiles?.[p.uid] || {}) };
    if (p.uid === state.currentUid) profile.settings = pick(state.set || {}, PERSONAL_SET_KEYS);
    if (!p.inDirectory) profile.name = p.name; // an invite: no user row yet
    rows.memberships.push({
      workspaceId: wsId,
      email: p.email,
      userId: p.inDirectory ? p.uid : null,
      role: p.role,
      status: p.status === "active" ? "active" : "invited",
      invitedBy: null,
      title: p.title || "",
      dept: p.dept || "",
      profile,
      prefs: {
        ...omit(account, NORMALISED_ACCOUNT_KEYS),
        // Read flags for notifications that aren't in this inbox (kept as they are).
        nState: Object.fromEntries(
          Object.entries(account.nState || {}).filter(([id]) => !(account.notes || []).some((n: Obj) => n.id === id)),
        ),
      },
      priorityOrder: account.order || [],
      timer: account.timer ?? null,
      lastSeenAt: null,
    });
  }
  const unknownProfiles = Object.keys(state.profiles || {}).filter((uid) => ![...people.values()].some((p) => p.uid === uid));
  if (unknownProfiles.length) throw new Error(`seed: profiles for unknown people: ${unknownProfiles}`);

  // Workspace.
  rows.workspaces.push({
    id: wsId,
    slug: seed.workspace.slug,
    name: seed.workspace.name,
    ownerId: state.ownerId,
    settings: omit(state.set || {}, [...PERSONAL_SET_KEYS, "members"]),
    statuses: state.statuses ?? null,
    timezone: seed.timeZone,
  });
  for (const email of seed.approvedCreators) rows.creatorAllowlist.push({ email });

  // Places and their share lists.
  const access = (placeType: string, placeId: string, list: unknown, kind: "grant" | "revoke") =>
    ((list as string[]) || []).forEach((userId, position) =>
      rows.placeAccess.push({ workspaceId: wsId, placeType, placeId, userId, kind, addedBy: null, position }),
    );
  (state.spaces || []).forEach((space: Obj, si: number) => {
    assertKnownKeys(`spaces[${space.id}]`, space, ["id", "name", "folders", "projects", "statuses", "shareIds", "shareRemovedIds", "memberIds"]);
    rows.spaces.push({ id: space.id, workspaceId: wsId, name: space.name, position: si, statuses: space.statuses ?? null });
    access("space", space.id, space.shareIds, "grant");
    access("space", space.id, space.shareRemovedIds, "revoke");
    (space.folders || []).forEach((folder: Obj, fi: number) => {
      assertKnownKeys(`folders[${folder.id}]`, folder, ["id", "name", "statuses", "shareIds", "shareRemovedIds"]);
      rows.folders.push({ id: folder.id, workspaceId: wsId, spaceId: space.id, name: folder.name, position: fi, statuses: folder.statuses ?? null });
      access("folder", folder.id, folder.shareIds, "grant");
      access("folder", folder.id, folder.shareRemovedIds, "revoke");
    });
    (space.projects || []).forEach((project: Obj, pi: number) => {
      assertKnownKeys(`projects[${project.id}]`, project, ["id", "name", "folderId", "memberIds", "removedIds", "statuses"]);
      rows.projects.push({
        id: project.id, workspaceId: wsId, spaceId: space.id, folderId: project.folderId ?? null,
        name: project.name, position: pi, statuses: project.statuses ?? null,
      });
      access("project", project.id, project.memberIds, "grant");
      access("project", project.id, project.removedIds, "revoke");
    });
  });

  // Sprints.
  assertKnownKeys("sprints", state.sprints || {}, ["workspace"]);
  for (const s of state.sprints?.workspace || []) {
    assertKnownKeys(`sprints[${s.id}]`, s, ["id", "name", "goal", "start", "end", "excludedDays", "status", "createdAt", "createdBy", "startedAt", "doneAt", "doneStats"]);
    rows.sprints.push({
      id: s.id, workspaceId: wsId, name: s.name, goal: s.goal ?? "", start: emptyToNull(s.start), end: emptyToNull(s.end),
      excludedDays: Array.isArray(s.excludedDays) ? s.excludedDays : [],
      status: s.status, startedAt: ms(s.startedAt), doneAt: ms(s.doneAt), doneStats: s.doneStats ?? null,
      createdBy: s.createdBy ?? null, createdAt: ms(s.createdAt),
    });
  }

  // Tasks (live ones, then the ones held by Trash entries).
  const pushTask = (id: string, t: Obj, extra: Obj, meta: Obj | undefined) => {
    assertKnownKeys(`tasks[${id}]`, t, [...TASK_BASE, ...TASK_OPTIONAL]);
    for (const k of TASK_BASE) if (!(k in t)) throw new Error(`seed: task ${id} has no ${k}`);
    if (t.project !== (allProjects(state).find((p: Obj) => p.id === t.projectId)?.name ?? "")) {
      throw new Error(`seed: task ${id} project name "${t.project}" doesn't match projectId ${t.projectId}`);
    }
    rows.tasks.push({
      id, workspaceId: wsId, projectId: t.projectId, parentId: emptyToNull(t.parent), name: t.name,
      status: t.status, priority: t.priority, assigneeId: emptyToNull(t.assignee), pmId: emptyToNull(t.pm),
      dept: t.dept, due: emptyToNull(t.due), start: emptyToNull(t.start), startTime: t.startTime, time: t.time,
      estimate: pick(t, ESTIMATE_KEYS), pmEstimate: t.pmEstimate ?? null, repeat: t.repeat ?? null,
      sprintId: t.sprintId ?? null, outOfSprint: t.outOfSprint ?? null, outcome: t.outcome ?? null,
      blockNoteHtml: "blockNote" in t ? textImages(`tasks.${id}.blockNote`, t.blockNote, "taskdesc", id, meta?.createdBy) : null,
      links: t.links, completedAt: t.completedAt ?? null, lastDone: t.lastDone ?? null,
      createdBy: meta?.createdBy ?? null, createdAt: ms(meta?.createdAt),
      descHtml: textImages(`tasks.${id}.desc`, t.desc, "taskdesc", id, meta?.createdBy), descText: richTextToPlain(t.desc),
      ...extra,
    });
    attachments(`tasks.${id}.attachments`, t.attachments, "task", id, meta?.createdBy);
    // `sprintId` may be present but empty; keep the distinction.
    if ("sprintId" in t && t.sprintId === "") throw new Error(`seed: task ${id} has an empty sprintId`);
    t.logs.forEach((log: Obj) => {
      assertKnownKeys(`tasks.${id}.logs[${log.id}]`, log, ["id", "who", "date", "time", "mins", "workMins", "note", "billable", "made"]);
      rows.timeEntries.push({
        id: log.id, workspaceId: wsId, taskId: id, userId: emptyToNull(log.who), date: log.date, time: log.time,
        mins: log.mins, workMins: log.workMins ?? null, note: log.note, billable: log.billable,
        deletedAt: extra.deletedAt ?? null, deletedBatch: extra.deletedBatch ?? null,
      });
    });
  };
  for (const [id, t] of Object.entries<Obj>(state.tasks || {})) pushTask(id, t, {}, state.taskMetadata?.[id]);
  const unknownMeta = Object.keys(state.taskMetadata || {}).filter((id) => !state.tasks?.[id]);
  if (unknownMeta.length) throw new Error(`seed: taskMetadata for unknown tasks: ${unknownMeta}`);

  for (const entry of state.trash || []) {
    assertKnownKeys(`trash[${entry.id}]`, entry, ["id", "type", "name", "rootId", "projectId", "owner", "deletedBy", "creatorId", "deletedOn", "items", "comments", "priorityIds", "favoriteIds"]);
    if (entry.type !== "task") throw new Error(`seed: trash type ${entry.type} isn't mapped yet`);
    const deletedBy = uidByName.get(entry.deletedBy) ?? (people.has(entry.deletedBy) ? entry.deletedBy : null);
    if (!deletedBy) throw new Error(`seed: trash ${entry.id} deletedBy "${entry.deletedBy}" is no one in the directory`);
    rows.trash.push({
      id: entry.id, workspaceId: wsId, type: entry.type, rootId: entry.rootId, name: entry.name,
      projectId: entry.projectId ?? null, ownerId: entry.owner ?? null, deletedBy,
      deletedAt: ms(entry.deletedOn), deletedBatch: entry.id,
      priorityIds: entry.priorityIds || [], favoriteIds: entry.favoriteIds || [],
    });
    const deleted = { deletedAt: ms(entry.deletedOn), deletedBatch: entry.id, trashId: entry.id };
    for (const [id, t] of Object.entries<Obj>(entry.items || {})) {
      pushTask(id, t, deleted, id === entry.rootId ? { createdBy: entry.creatorId } : undefined);
    }
    for (const [taskId, list] of Object.entries<Obj[]>(entry.comments || {})) {
      for (const c of list) pushComment(taskId, c, deleted);
    }
  }

  // Comments, likes, activity.
  function pushComment(taskId: string, c: Obj, deleted: Obj = {}) {
    assertKnownKeys(`taskComments.${taskId}[${c.id}]`, c, ["id", "who", "time", "createdAt", "text", "replyTo", "editedAt", "attachments"]);
    rows.comments.push({
      id: c.id, workspaceId: wsId, taskId, authorId: emptyToNull(c.who), replyTo: c.replyTo ?? null,
      html: textImages(`taskComments.${taskId}.${c.id}`, c.text, "comment", c.id, c.who), text: richTextToPlain(c.text),
      editedAt: ms(c.editedAt), createdAt: ms(c.createdAt), deletedAt: deleted.deletedAt ?? null, deletedBatch: deleted.deletedBatch ?? null,
    });
    attachments(`taskComments.${taskId}.${c.id}.attachments`, c.attachments, "comment", c.id, c.who);
  }
  for (const [taskId, list] of Object.entries<Obj[]>(state.taskComments || {})) for (const c of list) pushComment(taskId, c);

  for (const [taskId, list] of Object.entries<Obj[]>(state.taskActivity || {})) {
    for (const a of list) {
      assertKnownKeys(`taskActivity.${taskId}[${a.id}]`, a, ["id", "at", "who", "type", "from", "to", "sub"]);
      rows.activity.push({
        id: a.id, workspaceId: wsId, taskId, actorId: emptyToNull(a.who), type: a.type,
        from: "from" in a ? a.from : null, to: "to" in a ? a.to : null, subId: a.sub ?? null, at: ms(a.at),
      });
    }
  }

  // Per-account rows: favourites, follows, likes, personal notes, inbox.
  for (const p of people.values()) {
    const account = accountStates[p.uid];
    if (!account) continue;
    let position = 0;
    for (const [taskId, on] of Object.entries(account.favs || {})) {
      if (on !== true) throw new Error(`seed: favs.${taskId} isn't true`);
      rows.favorites.push({ workspaceId: wsId, userId: p.uid, targetType: "task", targetId: taskId, position: position++ });
    }
    for (const place of account.favPlaces || []) {
      const m = /^(pj|sp|fd):(.*)$/.exec(place);
      if (!m || m[1] !== "pj") throw new Error(`seed: favPlaces entry "${place}" isn't mapped`);
      rows.favorites.push({ workspaceId: wsId, userId: p.uid, targetType: "project", targetId: projectIdByName(m[2], `favPlaces of ${p.uid}`), position: position++ });
    }
    for (const [taskId, on] of Object.entries(account.followed || {})) {
      if (on !== true) throw new Error(`seed: followed.${taskId} isn't true`);
      rows.taskFollowers.push({ workspaceId: wsId, taskId, userId: p.uid, addedBy: p.uid });
    }
    for (const [commentId, on] of Object.entries(account.likes || {})) {
      if (on !== true) throw new Error(`seed: likes.${commentId} isn't true`);
      rows.commentLikes.push({ workspaceId: wsId, commentId, userId: p.uid });
    }
    for (const n of account.pnotes || []) {
      assertKnownKeys(`pnotes[${n.id}]`, n, ["id", "title", "body", "formatted", "color", "project", "updated", "updatedLong", "updatedAt", "ord", "pinned", "shared"]);
      rows.notes.push({
        id: n.id, workspaceId: wsId, ownerId: p.uid, projectId: projectIdByName(n.project, `pnote ${n.id}`), kind: "personal",
        title: n.title, color: n.color, pinned: !!n.pinned, position: n.ord, sharedWithWorkspace: !!n.shared,
        bodyHtml: textImages(`pnotes.${n.id}`, n.body, "note", n.id, p.uid), bodyText: richTextToPlain(n.body),
        updatedBy: p.uid, updatedAt: ms(n.updatedAt),
      });
    }
    const pushNotification = (n: Obj, pending: boolean) => {
      assertKnownKeys(`notes[${n.id}]`, n, ["id", "kind", "taskId", "who", "to", "day", "time", "createdAt", "pre", "hl", "hlDate", "post", "commentId"]);
      const read = account.nState?.[n.id];
      if (read) assertKnownKeys(`nState.${n.id}`, read, ["read"]);
      rows.notifications.push({
        id: n.id, workspaceId: wsId, recipientId: p.uid, actorId: emptyToNull(n.who), kind: n.kind, taskId: n.taskId ?? null,
        commentId: n.commentId ?? null, parts: pick(n, ["pre", "hl", "hlDate", "post", "to"]), dedupeKey: null,
        readAt: read?.read ? frozenNow : null, clearedAt: null, pending, createdAt: ms(n.createdAt),
      });
    };
    for (const n of account.notes || []) pushNotification(n, false);
    for (const n of state.pendingNotes?.[p.uid] || []) pushNotification(n, true);
  }

  // Project notes.
  for (const [projectId, list] of Object.entries<Obj[]>(state.projNotes || {})) {
    list.forEach((n, position) => {
      assertKnownKeys(`projNotes.${projectId}[${n.id}]`, n, ["id", "title", "body", "color", "pinned", "by", "createdAt", "updatedAt", "editedBy"]);
      rows.notes.push({
        id: n.id, workspaceId: wsId, ownerId: emptyToNull(n.by), projectId, kind: "project", title: n.title, color: n.color,
        pinned: !!n.pinned, position, sharedWithWorkspace: false,
        bodyHtml: textImages(`projNotes.${n.id}`, n.body, "note", n.id, n.by), bodyText: richTextToPlain(n.body),
        updatedBy: emptyToNull(n.editedBy), updatedAt: ms(n.updatedAt), createdAt: ms(n.createdAt),
      });
    });
  }

  for (const imp of state.imports || []) {
    // Core fields are columns; the rest of an entry (an export's `parts`,
    // `places`, `projects`…) is its meta.
    const core = ["id", "kind", "by", "at", "status", "total", "done", "failed", "error"];
    const meta = omit(imp, core);
    rows.imports.push({
      id: imp.id, workspaceId: wsId, kind: imp.kind, by: emptyToNull(imp.by), at: ms(imp.at), status: imp.status,
      total: imp.total ?? null, done: imp.done ?? null, failed: imp.failed ?? null, error: imp.error ?? null,
      meta: Object.keys(meta).length ? meta : null,
    });
  }
  if (Object.keys(state.apiTokens || {}).length) throw new Error("seed: API tokens aren't imported (only hashes are stored)");

  // Rows without a timestamp in the seed get the frozen time, never the wall clock.
  for (const table of Object.values(rows)) for (const row of table) if (row.createdAt === null || row.createdAt === undefined) row.createdAt = frozenNow;
  return { rows, skippedImages: skipped, uploads };
}

// ---------------------------------------------------------------------------
// rows → state
// ---------------------------------------------------------------------------

const t = (d: unknown) => (d instanceof Date ? d.getTime() : d);
const bySeq = (a: Obj, b: Obj) => Number(a.seq ?? 0) - Number(b.seq ?? 0);

/** The prototype's state from rows, as `currentUid` sees it (per-account keys at the top level). */
export function rowsToState(rows: Rows, currentUid: string): Obj {
  const ws = rows.workspaces[0];
  const users = new Map(rows.user.map((u) => [u.id, u]));
  const memberships = [...rows.memberships].sort(bySeq);
  const projectName = new Map(rows.projects.map((p) => [p.id, p.name]));
  const nameOf = (uid: string | null) => (uid ? users.get(uid)?.name ?? "" : "");

  const person = (m: Obj) => {
    const u = m.userId ? users.get(m.userId) : null;
    return {
      uid: m.userId ?? "", name: u?.name ?? m.profile?.name ?? "", email: m.email, role: m.role,
      title: m.title, dept: m.dept, status: m.status, photo: u?.image ?? "",
    };
  };

  const accessList = (placeType: string, placeId: string, kind: string) =>
    rows.placeAccess
      .filter((a) => a.placeType === placeType && a.placeId === placeId && a.kind === kind)
      .sort((a, b) => a.position - b.position)
      .map((a) => a.userId);
  const withList = (o: Obj, key: string, list: string[]) => (list.length ? { ...o, [key]: list } : o);

  const spaces = [...rows.spaces].sort((a, b) => a.position - b.position).map((s) => {
    let space: Obj = { id: s.id, name: s.name };
    const folders = rows.folders.filter((f) => f.spaceId === s.id).sort((a, b) => a.position - b.position).map((f) => {
      let folder: Obj = { id: f.id, name: f.name };
      if (f.statuses) folder.statuses = f.statuses;
      folder = withList(folder, "shareIds", accessList("folder", f.id, "grant"));
      return withList(folder, "shareRemovedIds", accessList("folder", f.id, "revoke"));
    });
    if (folders.length) space.folders = folders;
    space.projects = rows.projects.filter((p) => p.spaceId === s.id).sort((a, b) => a.position - b.position).map((p) => {
      let project: Obj = { id: p.id, name: p.name };
      if (p.folderId) project.folderId = p.folderId;
      project.memberIds = accessList("project", p.id, "grant");
      project = withList(project, "removedIds", accessList("project", p.id, "revoke"));
      if (p.statuses) project.statuses = p.statuses;
      return project;
    });
    if (s.statuses) space.statuses = s.statuses;
    space = withList(space, "shareIds", accessList("space", s.id, "grant"));
    return withList(space, "shareRemovedIds", accessList("space", s.id, "revoke"));
  });

  /** A task's or comment's attachments (attachments.js records; comments have no addedBy), by when they were added. */
  const attachmentsOf = (ownerType: string, ownerId: string, withBy: boolean) =>
    rows.files
      .filter((f) => f.ownerType === ownerType && f.ownerId === ownerId && !f.inline && !f.deletedAt)
      .sort((a, b) => Number(t(a.createdAt)) - Number(t(b.createdAt)) || String(a.id).localeCompare(String(b.id)))
      .map((f) => ({ id: f.id, name: f.name, size: Number(f.size), type: f.mime, url: fileUrl(f.id), ...(withBy ? { addedBy: f.uploadedBy ?? "" } : {}), addedOn: t(f.createdAt) }));

  const timeEntriesOf = (taskId: string) =>
    rows.timeEntries.filter((e) => e.taskId === taskId).sort(bySeq).map((e) => ({
      id: e.id, who: e.userId ?? "", date: e.date, time: e.time, mins: e.mins, workMins: e.workMins, note: e.note, billable: e.billable,
    }));

  const taskObject = (r: Obj) => {
    const task: Obj = {
      name: r.name, project: projectName.get(r.projectId) ?? "", projectId: r.projectId, status: r.status, priority: r.priority,
      assignee: r.assigneeId ?? "", pm: r.pmId ?? "", due: r.due ?? "", start: r.start ?? "", time: r.time, startTime: r.startTime,
      dept: r.dept, ...r.estimate, desc: r.descHtml, logs: timeEntriesOf(r.id), links: r.links,
    };
    const optional: [string, unknown][] = [
      ["parent", r.parentId], ["sprintId", r.sprintId], ["outcome", r.outcome], ["pmEstimate", r.pmEstimate],
      ["completedAt", r.completedAt], ["lastDone", r.lastDone], ["blockNote", r.blockNoteHtml], ["repeat", r.repeat],
      ["outOfSprint", r.outOfSprint],
    ];
    for (const [k, v] of optional) if (v !== null && v !== undefined) task[k] = v;
    const files = attachmentsOf("task", r.id, true);
    if (files.length) task.attachments = files;
    return task;
  };

  const liveTasks = rows.tasks.filter((r) => !r.deletedAt);
  const commentObject = (c: Obj) => {
    const out: Obj = { id: c.id, who: c.authorId ?? "", createdAt: t(c.createdAt), text: c.html };
    if (c.replyTo) out.replyTo = c.replyTo;
    if (c.editedAt) out.editedAt = t(c.editedAt);
    const files = attachmentsOf("comment", c.id, false);
    if (files.length) out.attachments = files;
    return out;
  };
  const groupByTask = (list: Obj[], fn: (r: Obj) => Obj) => {
    const out: Obj = {};
    for (const r of [...list].sort(bySeq)) (out[r.taskId] ||= []).push(fn(r));
    return out;
  };

  const accountState = (m: Obj) => {
    const uid = m.userId;
    const prefs = { ...m.prefs };
    const extraNState = prefs.nState || {};
    delete prefs.nState;
    const favs: Obj = {};
    const favPlaces: string[] = [];
    for (const f of rows.favorites.filter((f) => f.userId === uid).sort((a, b) => a.position - b.position)) {
      if (f.targetType === "task") favs[f.targetId] = true;
      else favPlaces.push(`pj:${projectName.get(f.targetId)}`);
    }
    const inbox = rows.notifications.filter((n) => n.recipientId === uid && !n.pending).sort(bySeq);
    const nState: Obj = { ...extraNState };
    for (const n of inbox) if (n.readAt) nState[n.id] = { read: true };
    return {
      ...prefs,
      order: m.priorityOrder,
      favs,
      favPlaces,
      pnotes: rows.notes
        .filter((n) => n.kind === "personal" && n.ownerId === uid && !n.deletedAt)
        .sort((a, b) => a.position - b.position)
        .map((n) => {
          const note: Obj = {
            id: n.id, title: n.title, body: n.bodyHtml, color: n.color, project: n.projectId ? projectName.get(n.projectId) : "",
            updatedAt: t(n.updatedAt), ord: n.position,
          };
          if (n.pinned) note.pinned = true;
          if (n.sharedWithWorkspace) note.shared = true;
          return note;
        }),
      notes: inbox.map(notificationObject),
      nState,
      likes: Object.fromEntries(rows.commentLikes.filter((l) => l.userId === uid).map((l) => [l.commentId, true])),
      followed: Object.fromEntries(rows.taskFollowers.filter((f) => f.userId === uid).map((f) => [f.taskId, true])),
      timer: m.timer,
    };
  };
  function notificationObject(n: Obj) {
    const out: Obj = { id: n.id, kind: n.kind, taskId: n.taskId, who: n.actorId ?? "", createdAt: t(n.createdAt), ...n.parts };
    if (n.commentId) out.commentId = n.commentId;
    return out;
  }

  const active = memberships.filter((m) => m.userId);
  const accountStates = Object.fromEntries(active.map((m) => [m.userId, accountState(m)]));
  const current = memberships.find((m) => m.userId === currentUid);
  if (!current) throw new Error(`no membership for ${currentUid}`);

  const pendingNotes: Obj = {};
  for (const n of rows.notifications.filter((n) => n.pending).sort(bySeq)) (pendingNotes[n.recipientId] ||= []).push(notificationObject(n));

  const projNotes: Obj = {};
  for (const n of rows.notes.filter((n) => n.kind === "project" && !n.deletedAt).sort((a, b) => a.position - b.position)) {
    (projNotes[n.projectId] ||= []).push({
      id: n.id, title: n.title, body: n.bodyHtml, color: n.color, pinned: n.pinned, by: n.ownerId ?? "",
      createdAt: t(n.createdAt), updatedAt: t(n.updatedAt), editedBy: n.updatedBy ?? "",
    });
  }

  return {
    ...accountStates[currentUid],
    currentUid,
    ownerId: ws.ownerId,
    directory: active.map(person),
    profiles: Object.fromEntries(
      memberships.filter((m) => m.userId).map((m) => {
        const { settings: _settings, ...profile } = m.profile || {};
        void _settings;
        return [m.userId, profile];
      }),
    ),
    set: {
      ...ws.settings,
      ...(current.profile?.settings || {}),
      members: memberships.filter((m) => m.userId !== ws.ownerId).map(person),
    },
    spaces,
    tasks: Object.fromEntries(liveTasks.map((r) => [r.id, taskObject(r)])),
    taskComments: groupByTask(rows.comments.filter((c) => !c.deletedAt), commentObject),
    taskActivity: groupByTask(rows.activity, (a) => {
      const out: Obj = { id: a.id, at: t(a.at), who: a.actorId ?? "", type: a.type };
      if (a.from !== null) out.from = a.from;
      if (a.to !== null) out.to = a.to;
      if (a.subId) out.sub = a.subId;
      return out;
    }),
    taskMetadata: Object.fromEntries(
      liveTasks.filter((r) => r.createdBy).map((r) => [r.id, { createdBy: r.createdBy, createdAt: t(r.createdAt) }]),
    ),
    trash: [...rows.trash].sort((a, b) => t(b.deletedAt) as number - (t(a.deletedAt) as number)).map((e) => {
      const held = rows.tasks.filter((r) => r.trashId === e.id);
      return {
        id: e.id, type: e.type, name: e.name, rootId: e.rootId, projectId: e.projectId, owner: e.ownerId,
        deletedBy: nameOf(e.deletedBy), creatorId: held.find((r) => r.id === e.rootId)?.createdBy ?? "",
        deletedOn: t(e.deletedAt), items: Object.fromEntries(held.map((r) => [r.id, taskObject(r)])),
        comments: groupByTask(rows.comments.filter((c) => c.deletedBatch === e.deletedBatch), commentObject),
        priorityIds: e.priorityIds, favoriteIds: e.favoriteIds,
      };
    }),
    imports: [...rows.imports].sort(bySeq).map((i) => {
      const out: Obj = { id: i.id, kind: i.kind, by: i.by ?? "", at: t(i.at), status: i.status };
      for (const k of ["total", "done", "failed", "error"]) if (i[k] !== null && i[k] !== undefined) out[k] = i[k];
      return { ...out, ...(i.meta || {}) };
    }),
    apiTokens: {},
    sprints: {
      workspace: [...rows.sprints].sort(bySeq).map((s) => {
        const out: Obj = {
          id: s.id, name: s.name, goal: s.goal, start: s.start ?? "", end: s.end ?? "", status: s.status,
          createdAt: t(s.createdAt), createdBy: s.createdBy ?? "",
        };
        if (s.excludedDays?.length) out.excludedDays = s.excludedDays;
        if (s.startedAt) out.startedAt = t(s.startedAt);
        if (s.doneAt) out.doneAt = t(s.doneAt);
        if (s.doneStats) out.doneStats = s.doneStats;
        return out;
      }),
    },
    projNotes,
    pendingNotes,
    accountStates,
  };
}
