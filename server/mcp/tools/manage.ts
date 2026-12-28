// Spaces, folders, projects, statuses, access, members and settings.
import { z } from "zod";
import { createId } from "../../../lib/ids.ts";
import { NOTIF_KEYS, personalOf, SETTINGS_SCHEMAS } from "../../../lib/settings.ts";
import { MEMBER_ROLES } from "../../../lib/settingsAccess.ts";
import { statusPlaces } from "../../../lib/taskMutations.ts";
import { nameTaken } from "../../../lib/places.ts";
import { isValidWorkspaceSlug } from "../../../lib/routes.ts";
import { DEFAULT_STATUSES, projectStatuses, type Status } from "../../../lib/tasks.ts";
import { executeMutation } from "../../mutation.ts";
import { MUTATIONS } from "../../mutations.ts";
import { canAccessProject, type AccessRow } from "../../policy.ts";
import type { Snapshot } from "../../snapshot.ts";
import { findFolder, findPerson, findPlace, findProject, findSpace, folderArg, personArg, projectArg, spaceArg, statusesOf, type PlaceKind } from "../find.ts";
import { tool, ToolError, wsTool, type ToolDef } from "../tool.ts";

const nameArg = z.string().trim().min(1).max(200);
const placeKind = z.enum(["space", "folder", "project"]);
const placeArg = z.string().min(1).max(200).describe("Its id or exact name");
const colorArg = z.string().regex(/^#[0-9a-fA-F]{6}$/).describe("#RRGGBB");

const lower = (x: string) => x.trim().toLowerCase();
type Fields = Record<string, unknown>;

/**
 * A tool that saves one section of the settings, with the app's own fields.
 * The browser sends whole lists and maps it has just shown; an AI app sends
 * what it was asked to change. `fill` turns the second into the first.
 */
const settingsTool = (
  mutation: "settings.company" | "settings.tasks" | "settings.work" | "settings.sprints" | "settings.teams" | "settings.depts" | "me.settings",
  name: string,
  title: string,
  description: string,
  { kind = "write", omit = [], fields = {}, fill = (_s, a) => a }: { kind?: ToolDef["kind"]; omit?: string[]; fields?: Record<string, z.ZodType>; fill?: (s: Snapshot, a: Fields) => Fields } = {},
): ToolDef =>
  wsTool({
    name,
    title,
    description,
    kind,
    input: { ...Object.fromEntries(Object.entries(SETTINGS_SCHEMAS[mutation].shape as Record<string, z.ZodType>).filter(([k]) => !omit.includes(k))), ...fields },
    run: async (ws, a) => {
      if (!Object.keys(a).length) throw new ToolError("Nothing to change.");
      await ws.mutate(mutation, fill(await ws.snapshot(), a));
      return { ok: true };
    },
  });

/** Maps by person or weekday: only the entries given change. */
const mergeMaps = (keys: ("workHours" | "fullHours" | "breaks")[]) => (s: Snapshot, a: Fields): Fields => ({
  ...a,
  ...Object.fromEntries(keys.filter((k) => a[k]).map((k) => [k, { ...((s.wsSettings as Fields)[k] as object), ...(a[k] as object) }])),
});

const removalArg = z.boolean().optional().describe("Must be true if any existing one is left out on purpose");
function checkRemoved(what: string, gone: string[], allowed: unknown) {
  if (gone.length && !allowed) throw new ToolError(`That would remove ${what}: ${gone.join(", ")}. Include them, or pass allow_removal: true if the person asked for that.`);
}

/** The projects in a place, with what one person can open there under these access rows. */
const opened = (s: Snapshot, who: Snapshot["people"][number], type: PlaceKind, placeId: string, access: readonly AccessRow[]) =>
  s.projects.filter((p) => (type === "project" ? p.id : type === "folder" ? p.folderId : p.spaceId) === placeId).map((p) => ({ p, open: canAccessProject(who.role, who.id, p, access) }));

export const MANAGE_TOOLS: ToolDef[] = [
  wsTool({
    name: "create_space",
    title: "Create space",
    description: "Creates a space, the top level that holds folders and projects (owners and managers).",
    kind: "write",
    input: { name: nameArg },
    run: async (ws, a) => {
      if (nameTaken((await ws.snapshot()).spaces, a.name)) throw new ToolError(`There already is a space called "${a.name}".`);
      const id = createId();
      await ws.mutate("space.create", { id, name: a.name });
      return { id, name: a.name, url: ws.url(`/spaces/${id}`) };
    },
  }),
  wsTool({
    name: "create_folder",
    title: "Create folder",
    description: "Creates a folder in a space (owners and managers).",
    kind: "write",
    input: { name: nameArg, space: spaceArg },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const spaceId = findSpace(s, a.space).id;
      if (nameTaken(s.folders.filter((f) => f.spaceId === spaceId), a.name)) throw new ToolError(`That space already has a folder called "${a.name}".`);
      const id = createId();
      await ws.mutate("folder.create", { id, spaceId, name: a.name });
      return { id, name: a.name };
    },
  }),
  wsTool({
    name: "create_project",
    title: "Create project",
    description: "Creates a project in a space or in one of its folders (owners and managers).",
    kind: "write",
    input: { name: nameArg, space: spaceArg.optional().describe("The space's id or name. Not needed with a folder."), folder: folderArg.optional() },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const folder = a.folder ? findFolder(s, a.folder) : null;
      if (!folder && !a.space) throw new ToolError("Say which space the project goes in.");
      const spaceId = a.space ? findSpace(s, a.space).id : folder!.spaceId;
      if (folder && folder.spaceId !== spaceId) throw new ToolError("That folder is in another space.");
      if (nameTaken(s.projects.filter((p) => p.spaceId === spaceId), a.name)) throw new ToolError(`That space already has a project called "${a.name}".`);
      const id = createId();
      await ws.mutate("project.create", { id, spaceId, folderId: folder?.id ?? null, name: a.name });
      return { id, name: a.name, url: ws.url(`/projects/${id}`) };
    },
  }),
  wsTool({
    name: "rename_place",
    title: "Rename space, folder or project",
    description: "Renames a space, folder or project (owners and managers).",
    kind: "write",
    input: { type: placeKind, place: placeArg, name: nameArg },
    run: async (ws, a) => {
      const { id } = findPlace(await ws.snapshot(), a.type, a.place);
      await ws.mutate(`${a.type}.rename`, { id, name: a.name });
      return { id, name: a.name };
    },
  }),
  wsTool({
    name: "move_place",
    title: "Move folder or project",
    description: "Moves a folder to another space, or a project to another space or folder (owners and managers).",
    kind: "write",
    input: { type: z.enum(["folder", "project"]), place: placeArg, to_space: spaceArg, to_folder: folderArg.optional().describe("Projects only; left out: directly in the space") },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const { id } = findPlace(s, a.type, a.place);
      const spaceId = findSpace(s, a.to_space).id;
      if (a.type === "folder") {
        if (a.to_folder) throw new ToolError("A folder can't go inside a folder.");
        await ws.mutate("folder.move", { id, spaceId });
      } else {
        const folder = a.to_folder ? findFolder(s, a.to_folder) : null;
        if (folder && folder.spaceId !== spaceId) throw new ToolError("That folder is in another space.");
        await ws.mutate("project.move", { id, spaceId, folderId: folder?.id ?? null });
      }
      return { ok: true };
    },
  }),
  wsTool({
    name: "reorder_project",
    title: "Reorder project",
    description: "Moves a project to where another project of the same space is in the sidebar (owners and managers).",
    kind: "write",
    input: { project: projectArg, to_position_of: projectArg },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      await ws.mutate("project.reorder", { from: findProject(s, a.project).id, to: findProject(s, a.to_position_of).id });
      return { ok: true };
    },
  }),
  wsTool({
    name: "delete_place",
    title: "Delete space, folder or project",
    description: "Deletes a space with everything in it, a project with its tasks and notes, or a folder (its projects stay in the space). Owners and managers. Projects and spaces can't be restored from Trash: do this only when the person asked for exactly this. `confirm_name` must be its exact name.",
    kind: "danger",
    input: { type: placeKind, place: placeArg, confirm_name: z.string().max(200) },
    run: async (ws, a) => {
      const p = findPlace(await ws.snapshot(), a.type, a.place);
      if (p.name.trim() !== a.confirm_name.trim()) throw new ToolError(`confirm_name doesn't match: that ${a.type} is called "${p.name}".`);
      await ws.mutate(`${a.type}.delete`, { id: p.id });
      return { ok: true };
    },
  }),
  wsTool({
    name: "set_place_access",
    title: "Give or take away access",
    description: "Lets one person open a space, folder or project, or takes that away (owners and managers). Guests see only what they are given; members and managers see everything they aren't taken off. Access given or taken away on a space or folder counts for everything in it and is changed there.",
    kind: "danger",
    input: { type: placeKind, place: placeArg, person: personArg, can_open: z.boolean() },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      if (ws.ctx.role !== "owner" && ws.ctx.role !== "manager") throw new ToolError("Only owners and managers can change access.");
      const { id } = findPlace(s, a.type, a.place);
      const who = findPerson(s, a.person);
      const here = s.placeAccess.filter((x) => x.placeType === a.type && x.placeId === id && x.userId !== who.id);
      const ids = (kind: "grant" | "revoke") => here.filter((x) => x.kind === kind).map((x) => x.userId);
      const guest = who.role === "guest";
      // What it comes to for this person, before saving: a grant or removal higher up still counts.
      const kind = guest ? "grant" : "revoke";
      const after = [...s.placeAccess.filter((x) => !(x.placeType === a.type && x.placeId === id && x.userId === who.id)), ...(guest === a.can_open ? [{ placeType: a.type, placeId: id, userId: who.id, kind } as const] : [])];
      const projects = opened(s, who, a.type, id, after);
      const wrong = projects.filter((x) => x.open !== a.can_open).map((x) => x.p);
      if (wrong.length && wrong.length === projects.length) {
        if (who.role === "owner") throw new ToolError("The owner can open everything.");
        const from = after.filter((x) => x.userId === who.id && x.kind === kind && x.placeType !== "project").filter((x) => wrong.some((p) => p.spaceId === x.placeId || p.folderId === x.placeId));
        const names = from.map((x) => `the ${x.placeType} "${(x.placeType === "space" ? s.spaces : s.folders).find((y) => y.id === x.placeId)?.name ?? x.placeId}"`).join(" and ");
        throw new ToolError(`Nothing was changed: ${who.name} ${a.can_open ? "still couldn't" : "could still"} open it, because access was ${guest ? "given on" : "taken away on"} ${names || "the projects in it"}. Change it there, if the person agrees to what else that affects.`);
      }
      await ws.mutate("access.set", {
        placeType: a.type satisfies PlaceKind,
        placeId: id,
        guests: [...ids("grant"), ...(guest && a.can_open ? [who.id] : [])],
        removed: [...ids("revoke"), ...(!guest && !a.can_open ? [who.id] : [])],
      });
      return { ok: true, ...(wrong.length ? { [a.can_open ? "still_closed" : "still_open"]: wrong.map((p) => p.name) } : {}) };
    },
  }),
  wsTool({
    name: "set_favorite",
    title: "Set favourite",
    description: "Adds a folder or project to the person's own favourites, or removes it.",
    kind: "write",
    input: { type: z.enum(["folder", "project"]), place: placeArg, favorite: z.boolean() },
    run: async (ws, a) => {
      await ws.mutate(a.favorite ? "favorite.add" : "favorite.remove", { targetType: a.type, targetId: findPlace(await ws.snapshot(), a.type, a.place).id });
      return { ok: true };
    },
  }),
  wsTool({
    name: "set_statuses",
    title: "Set statuses",
    description: "Sets the statuses tasks go through in the whole workspace, a space, a folder or a project (owners and managers). Give the full list in order. To Do and Complete always stay. To rename one, give its old name as `was`. Tasks in a status that is left out go back to To Do, which needs `reset_tasks: true`. `inherit: true` uses the list of the place above instead.",
    kind: "danger",
    input: {
      type: z.enum(["workspace", "space", "folder", "project"]),
      place: placeArg.optional().describe("Its id or exact name; not for the workspace"),
      statuses: z.array(z.object({ name: z.string().trim().min(1).max(50), color: colorArg.optional(), group: z.enum(["notstarted", "active"]).optional(), was: z.string().max(50).optional().describe("Its name now, when it is being renamed") }).strict()).max(48).optional().describe("The statuses besides To Do and Complete, in order"),
      inherit: z.boolean().optional(),
      reset_tasks: z.boolean().optional().describe("Tasks may go back to To Do because their status is gone. Only if the person agreed."),
    },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      if (a.type !== "workspace" && !a.place) throw new ToolError(`Say which ${a.type}.`);
      if (!a.inherit === !a.statuses) throw new ToolError("Pass either statuses or inherit: true.");
      const placeId = a.type === "workspace" ? "" : findPlace(s, a.type, a.place!).id;
      let list: Status[] | null = null;
      if (a.statuses) {
        // A status keeps its id by name, so its tasks stay in it.
        const inside = s.projects.filter((p) => a.type === "workspace" || (a.type === "project" ? p.id : a.type === "folder" ? p.folderId : p.spaceId) === placeId);
        // The place's own list first: another list may have a status of the same name.
        const folder = a.type === "folder" ? s.folders.find((f) => f.id === placeId) : undefined;
        const space = s.spaces.find((x) => x.id === (a.type === "space" ? placeId : folder?.spaceId));
        const own = a.type === "project" ? statusesOf(s, placeId) : (folder?.statuses ?? space?.statuses ?? s.workspace.statuses ?? []);
        const known = [...own, ...inside.flatMap((p) => statusesOf(s, p.id)), ...(s.workspace.statuses ?? []), ...DEFAULT_STATUSES];
        const [todo, done] = ["todo", "done"].map((id) => known.find((k) => k.id === id)!);
        const middle = a.statuses
          .filter((x) => lower(x.name) !== lower(todo.name) && lower(x.name) !== lower(done.name))
          .map((x): Status => {
            const old = known.find((k) => lower(k.name) === lower(x.was ?? x.name));
            if (x.was && !old) throw new ToolError(`There is no status "${x.was}" there to rename.`);
            return { ...(old ?? { id: createId(), color: "#6B7280", group: "active" }), name: x.name, ...(x.color ? { color: x.color } : {}), ...(x.group ? { group: x.group } : {}) };
          });
        if (new Set(middle.map((x) => lower(x.name))).size !== middle.length) throw new ToolError("Two statuses have the same name.");
        if (new Set(middle.map((x) => x.id)).size !== middle.length) throw new ToolError("Two of these are the same status renamed.");
        list = [todo, ...middle, done];
      }
      if (!a.reset_tasks) {
        const now = statusPlaces(s);
        const put = <T extends { id: string }>(rows: T[], type: PlaceKind) => (a.type === type ? rows.map((x) => (x.id === placeId ? { ...x, statuses: list } : x)) : rows);
        const after = { workspaceStatuses: a.type === "workspace" ? list : now.workspaceStatuses, spaces: put(now.spaces, "space"), folders: put(now.folders, "folder"), projects: put(now.projects, "project") };
        const lost = new Map<string, number>();
        for (const p of s.projects) {
          const stays = new Set(projectStatuses(after, p.id).map((x) => x.id));
          const names = new Map(statusesOf(s, p.id).map((x) => [x.id, x.name]));
          for (const t of Object.values(s.tasks)) if (t.projectId === p.id && !stays.has(t.status)) lost.set(names.get(t.status) ?? t.status, (lost.get(names.get(t.status) ?? t.status) ?? 0) + 1);
        }
        if (lost.size) throw new ToolError(`Nothing was changed: ${[...lost].map(([n, c]) => `${c} task${c === 1 ? "" : "s"} in "${n}"`).join(" and ")} would go back to To Do. Keep the status, rename it with \`was\`, or pass reset_tasks: true if the person agrees.`);
      }
      await ws.mutate("statuses.set", { placeType: a.type, placeId, statuses: list });
      return { statuses: (list ?? []).map((x) => x.name), inherited: !list };
    },
  }),
  wsTool({
    name: "invite_member",
    title: "Invite member",
    description: "Invites someone to the workspace by their Google email address (owners and managers).",
    kind: "danger",
    input: { email: z.string().trim().min(3).max(254), role: z.enum(MEMBER_ROLES) },
    run: async (ws, a) => {
      await ws.mutate("member.invite", a);
      return { ok: true };
    },
  }),
  wsTool({
    name: "set_member_role",
    title: "Set member's role",
    description: "Changes someone's role in the workspace. Who may do this follows the app's own rules.",
    kind: "danger",
    input: { email: z.string().trim().min(3).max(254), role: z.enum(MEMBER_ROLES) },
    run: async (ws, a) => {
      await ws.mutate("member.setRole", a);
      return { ok: true };
    },
  }),
  wsTool({
    name: "remove_member",
    title: "Remove member",
    description: "Removes someone, or a pending invite, from the workspace. Their tasks and logged time stay. Do this only when the person asked for exactly this.",
    kind: "danger",
    input: { email: z.string().trim().min(3).max(254) },
    run: async (ws, a) => {
      await ws.mutate("member.remove", a);
      return { ok: true };
    },
  }),
  settingsTool("settings.company", "update_company_settings", "Update company details", "Changes the company name, website, email and address (the owner only).", { omit: ["coLogo"] }),
  settingsTool("settings.tasks", "update_task_settings", "Update task settings", "Changes the default priority and how deep subtasks may go (owners and managers), and whether logged time is billable by default (the owner only)."),
  settingsTool("settings.work", "update_work_schedule", "Update work schedule", "Changes working days (0 is Sunday), hours and breaks. Read them first with get_settings. In `breaks` only the weekdays given change.", { fill: mergeMaps(["breaks"]) }),
  settingsTool("settings.sprints", "update_sprint_settings", "Update sprint settings", "Changes the sprint length and planning limits, and people's own hours a day (by person id; only the people given change).", { fill: mergeMaps(["workHours", "fullHours"]) }),
  settingsTool("settings.depts", "set_departments", "Set departments", "Sets the whole list of departments. Read it first with get_settings. `prev` is only for a rename: the name before, so its tasks and people follow.", {
    kind: "danger",
    fields: { depts: z.array(z.object({ name: z.string().trim().min(1).max(100), color: z.string().min(1).max(40).describe("As get_settings shows it, or #RRGGBB"), prev: z.string().max(100).nullable().optional() }).strict()).max(200), allow_removal: removalArg },
    fill: (s, { depts, allow_removal }) => {
      const before = s.wsSettings.depts.map((d) => d.name);
      const rows = depts as { name: string; color: string; prev?: string | null }[];
      const renamed = new Set(rows.flatMap((d) => (d.prev ? [d.prev] : [])));
      // One that is there already keeps its tasks, whether or not the app said so.
      const list = rows.map((d) => ({ name: d.name, color: d.color, prev: d.prev || (before.find((b) => !renamed.has(b) && lower(b) === lower(d.name)) ?? null) }));
      checkRemoved("departments, and clear them from their tasks and people", before.filter((b) => !list.some((d) => d.prev === b)), allow_removal);
      return { depts: list };
    },
  }),
  settingsTool("settings.teams", "set_teams", "Set teams", "Sets the whole list of teams, each with all its members (email addresses). Read it first with get_settings and keep each team's id; a new team needs a new one.", {
    kind: "danger",
    omit: ["teamPhotos"],
    fields: { allow_removal: removalArg },
    fill: (s, { allow_removal, ...a }) => {
      if (a.teams) checkRemoved("teams", s.wsSettings.teams.filter((t) => !(a.teams as { id: string }[]).some((x) => x.id === t.id)).map((t) => t.name), allow_removal);
      return a;
    },
  }),
  settingsTool("me.settings", "update_my_settings", "Update my settings", "Changes the person's own name, job title, notification choices and date format in this workspace. In `notif` only the choices given change.", {
    omit: ["avatar", "navHidden"],
    fields: { notif: z.partialRecord(z.enum([...NOTIF_KEYS, "digest"]), z.boolean()).optional() },
    fill: (s, a) => (a.notif ? { ...a, notif: { ...personalOf(s.membership.profile).notif, ...(a.notif as object) } } : a),
  }),
  tool({
    name: "create_workspace",
    title: "Create workspace",
    description: "Creates a new, empty workspace owned by the person. Only approved people can.",
    kind: "write",
    input: { name: z.string().trim().min(2).max(50), slug: z.string().max(24).describe("Its address: lowercase letters, digits and hyphens"), time_zone: z.string().max(64).describe("IANA name, such as Asia/Dhaka") },
    run: async (session, a) => {
      if (!isValidWorkspaceSlug(a.slug)) throw new ToolError("That address can't be used. Use 3 to 24 lowercase letters, digits and hyphens.");
      const id = createId();
      return executeMutation(MUTATIONS["workspace.create"], { user: session.user, member: null, headers: new Headers() }, { id, name: a.name, slug: a.slug, timezone: a.time_zone }, session.audit(id, "workspace.create", id));
    },
  }),
];
