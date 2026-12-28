// The whole data model (architecture.md §4). Later phases add columns only.
//
// Conventions:
// - Text primary keys: client-made 10-char base36 IDs (R3), except Better
//   Auth's own tables. The parity seed keeps the prototype's IDs as they are,
//   so the database doesn't enforce the format; route handlers do (lib/ids).
// - Every domain row has workspace_id (cascade on workspace delete).
// - References are IDs, never names (R4).
// - Deletable rows have deleted_at + deleted_batch (the undo batch), and
//   trash_id where a Trash entry owns them.
// - `seq` (identity) keeps insertion order where the prototype keeps rows in
//   an array whose order no timestamp reproduces.
// - Calendar days are `date`; moments are `timestamptz`.
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const tstz = (name: string) => timestamp(name, { withTimezone: true });
const seq = () => bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity();

// ---------------------------------------------------------------------------
// Better Auth 1.7.29's core schema (user, session, account, verification),
// as `npx auth@1.7.29 generate` emits it for Drizzle + Postgres with our
// config (server/auth.ts). Regenerated in Phase 2: identical to the Phase 1
// placeholder column for column, so no migration was needed.
// tests/unit/auth-schema.test.ts fails if Better Auth's tables drift.
// ---------------------------------------------------------------------------

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at")
      .notNull()
      .$onUpdate(() => new Date()),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("session_userId_idx").on(t.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at")
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (t) => [index("account_userId_idx").on(t.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

// ---------------------------------------------------------------------------
// OAuth 2.1 provider for MCP clients (server/oauth.ts): Better Auth 1.7.29's
// jwt and mcp plugin tables, under the names its Drizzle adapter looks up.
// tests/unit/oauth-schema.test.ts fails if the plugins' fields drift.
// Secrets here are hashed (tokens) or encrypted (signing keys) by Better Auth.
// ---------------------------------------------------------------------------

export const jwks = pgTable("jwks", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: timestamp("created_at").notNull(),
  expiresAt: timestamp("expires_at"),
  alg: text("alg"),
  crv: text("crv"),
});

export const oauthClient = pgTable(
  "oauth_client",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull().unique(),
    clientSecret: text("client_secret"),
    clientDiscoveryId: text("client_discovery_id"),
    disabled: boolean("disabled").default(false),
    skipConsent: boolean("skip_consent"),
    enableEndSession: boolean("enable_end_session"),
    subjectType: text("subject_type"),
    scopes: text("scopes").array(),
    clientCredentialsScopes: text("client_credentials_scopes").array().default(sql`'{}'::text[]`),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at"),
    updatedAt: timestamp("updated_at"),
    name: text("name"),
    uri: text("uri"),
    icon: text("icon"),
    contacts: text("contacts").array(),
    tos: text("tos"),
    policy: text("policy"),
    softwareId: text("software_id"),
    softwareVersion: text("software_version"),
    softwareStatement: text("software_statement"),
    redirectUris: text("redirect_uris").array().notNull(),
    postLogoutRedirectUris: text("post_logout_redirect_uris").array(),
    backchannelLogoutUri: text("backchannel_logout_uri"),
    backchannelLogoutSessionRequired: boolean("backchannel_logout_session_required"),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
    applicationType: text("application_type"),
    jwks: text("jwks"),
    jwksUri: text("jwks_uri"),
    grantTypes: text("grant_types").array(),
    responseTypes: text("response_types").array(),
    requirePKCE: boolean("require_pkce"),
    dpopBoundAccessTokens: boolean("dpop_bound_access_tokens").default(false),
    referenceId: text("reference_id"),
    metadata: jsonb("metadata"),
  },
  (t) => [index("oauth_client_user_idx").on(t.userId)],
);

export const oauthResource = pgTable("oauth_resource", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull().unique(),
  name: text("name").notNull(),
  accessTokenTtl: integer("access_token_ttl"),
  refreshTokenTtl: integer("refresh_token_ttl"),
  signingAlgorithm: text("signing_algorithm"),
  signingKeyId: text("signing_key_id"),
  allowedScopes: text("allowed_scopes").array(),
  customClaims: jsonb("custom_claims"),
  dpopBoundAccessTokensRequired: boolean("dpop_bound_access_tokens_required").default(false),
  disabled: boolean("disabled").default(false),
  createdAt: timestamp("created_at"),
  updatedAt: timestamp("updated_at"),
  policyVersion: integer("policy_version").default(1),
  metadata: jsonb("metadata"),
});

const oauthClientRef = () =>
  text("client_id")
    .notNull()
    .references(() => oauthClient.clientId, { onDelete: "cascade" });

export const oauthClientResource = pgTable(
  "oauth_client_resource",
  {
    id: text("id").primaryKey(),
    clientId: oauthClientRef(),
    resourceId: text("resource_id")
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: "cascade" }),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at"),
  },
  (t) => [uniqueIndex("oauth_client_resource_uq").on(t.clientId, t.resourceId), index("oauth_client_resource_resource_idx").on(t.resourceId)],
);

export const oauthRefreshToken = pgTable(
  "oauth_refresh_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: oauthClientRef(),
    sessionId: text("session_id").references(() => session.id, { onDelete: "set null" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    expiresAt: timestamp("expires_at"),
    createdAt: timestamp("created_at"),
    revoked: timestamp("revoked"),
    rotatedAt: timestamp("rotated_at"),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: timestamp("rotation_replay_expires_at"),
    authTime: timestamp("auth_time"),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (t) => [
    index("oauth_refresh_token_client_idx").on(t.clientId),
    index("oauth_refresh_token_session_idx").on(t.sessionId),
    index("oauth_refresh_token_user_idx").on(t.userId),
    index("oauth_refresh_token_code_idx").on(t.authorizationCodeId),
  ],
);

export const oauthAccessToken = pgTable(
  "oauth_access_token",
  {
    id: text("id").primaryKey(),
    token: text("token").unique(),
    clientId: oauthClientRef(),
    sessionId: text("session_id").references(() => session.id, { onDelete: "set null" }),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    refreshId: text("refresh_id").references(() => oauthRefreshToken.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at"),
    createdAt: timestamp("created_at"),
    revoked: timestamp("revoked"),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (t) => [
    index("oauth_access_token_client_idx").on(t.clientId),
    index("oauth_access_token_session_idx").on(t.sessionId),
    index("oauth_access_token_user_idx").on(t.userId),
    index("oauth_access_token_code_idx").on(t.authorizationCodeId),
    index("oauth_access_token_refresh_idx").on(t.refreshId),
  ],
);

/** What a person allowed an app to do. Its row must exist for that app's tokens to work (activeGrant, server/oauth.ts). */
export const oauthConsent = pgTable(
  "oauth_consent",
  {
    id: text("id").primaryKey(),
    clientId: oauthClientRef(),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    scopes: text("scopes").array().notNull(),
    createdAt: timestamp("created_at"),
    updatedAt: timestamp("updated_at"),
  },
  (t) => [index("oauth_consent_client_idx").on(t.clientId), index("oauth_consent_user_idx").on(t.userId)],
);

export const oauthClientAssertion = pgTable("oauth_client_assertion", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
});

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const roleEnum = pgEnum("role", ["owner", "manager", "member", "guest"]);
export const membershipStatusEnum = pgEnum("membership_status", ["invited", "active"]);
export const placeTypeEnum = pgEnum("place_type", ["space", "folder", "project"]);
export const accessKindEnum = pgEnum("access_kind", ["grant", "revoke"]);
export const favoriteTargetEnum = pgEnum("favorite_target", ["task", "space", "folder", "project"]);
export const sprintStatusEnum = pgEnum("sprint_status", ["planned", "active", "done"]);
export const noteKindEnum = pgEnum("note_kind", ["personal", "project"]);
export const trashTypeEnum = pgEnum("trash_type", ["task", "note", "projnote"]);
export const fileOwnerTypeEnum = pgEnum("file_owner_type", ["task", "comment", "note", "taskdesc", "logo", "avatar", "teamphoto"]);
export const auditViaEnum = pgEnum("audit_via", ["session", "token", "job", "mcp", "ai"]);

// ---------------------------------------------------------------------------
// Tenancy and people
// ---------------------------------------------------------------------------

export const workspaces = pgTable("workspaces", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  ownerId: text("owner_id")
    .notNull()
    .references(() => user.id, { onDelete: "restrict" }),
  /** The workspace part of DEFAULT_SETTINGS (model/defaults.js:98-148). */
  settings: jsonb("settings").notNull().default({}),
  /** Status list; null means DEFAULT_STATUSES. */
  statuses: jsonb("statuses"),
  /** IANA zone captured from the creator's browser; "today" for jobs. Not shown. */
  timezone: text("timezone").notNull().default("UTC"),
  /** Soft delete (Settings → General → Danger zone): restorable by the owner for WORKSPACE_RESTORE_DAYS, then purged. */
  deletedAt: tstz("deleted_at"),
  deletedBy: text("deleted_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

const ws = () =>
  text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });

/** Emails allowed to create workspaces (replaces APPROVED_CREATORS; security.md F22). */
export const creatorAllowlist = pgTable("creator_allowlist", {
  email: text("email").primaryKey(),
  createdAt: createdAt(),
});

/**
 * The invite list and the members. An invited row has user_id null and is
 * linked on first sign-in. The role has no default (SEC-3).
 */
export const memberships = pgTable(
  "memberships",
  {
    workspaceId: ws(),
    email: text("email").notNull(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    role: roleEnum("role").notNull(),
    status: membershipStatusEnum("status").notNull(),
    invitedBy: text("invited_by").references(() => user.id, { onDelete: "set null" }),
    /** Team-list details set by managers (Settings → Team). */
    title: text("title").notNull().default(""),
    dept: text("dept").notNull().default(""),
    /** The person's own settings (PERSONAL_SETTING_KEYS, P:26-36, plus avatar). */
    profile: jsonb("profile").notNull().default({}),
    /** Per-person UI preferences only they read (PER_ACCOUNT_KEYS, mockData.js:222-283). */
    prefs: jsonb("prefs").notNull().default({}),
    /** Team → Priorities; a column because managers read it (TMB:8508-8512). */
    priorityOrder: text("priority_order").array().notNull().default(sql`'{}'::text[]`),
    timer: jsonb("timer"),
    lastSeenAt: tstz("last_seen_at"),
    seq: seq(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.email] }),
    uniqueIndex("memberships_ws_email_lower_uq").on(t.workspaceId, sql`lower(${t.email})`),
    uniqueIndex("memberships_ws_user_uq").on(t.workspaceId, t.userId),
  ],
);

// ---------------------------------------------------------------------------
// Places and access
// ---------------------------------------------------------------------------

const deletable = () => ({
  deletedAt: tstz("deleted_at"),
  deletedBatch: text("deleted_batch"),
});

export const spaces = pgTable(
  "spaces",
  {
    id: text("id").primaryKey(),
    workspaceId: ws(),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    statuses: jsonb("statuses"),
    ...deletable(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("spaces_ws_name_uq").on(t.workspaceId, t.name).where(sql`${t.deletedAt} is null`)],
);

export const folders = pgTable(
  "folders",
  {
    id: text("id").primaryKey(),
    workspaceId: ws(),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    statuses: jsonb("statuses"),
    ...deletable(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("folders_space_name_uq").on(t.spaceId, t.name).where(sql`${t.deletedAt} is null`)],
);

export const projects = pgTable(
  "projects",
  {
    id: text("id").primaryKey(),
    workspaceId: ws(),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    folderId: text("folder_id").references(() => folders.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    /** Order among the space's projects (folders' projects included). */
    position: integer("position").notNull(),
    statuses: jsonb("statuses"),
    ...deletable(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("projects_ws_name_uq").on(t.workspaceId, t.name).where(sql`${t.deletedAt} is null`)],
);

/**
 * The prototype's six share lists in one table (P:38-59): `grant` is a guest's
 * memberIds / shareIds, `revoke` a member's or manager's removedIds /
 * shareRemovedIds. A role change deletes the user's rows.
 */
export const placeAccess = pgTable(
  "place_access",
  {
    workspaceId: ws(),
    placeType: placeTypeEnum("place_type").notNull(),
    placeId: text("place_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: accessKindEnum("kind").notNull(),
    addedBy: text("added_by").references(() => user.id, { onDelete: "set null" }),
    /** Order within the prototype's list. */
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.placeType, t.placeId, t.userId] }),
    index("place_access_ws_user_idx").on(t.workspaceId, t.userId),
  ],
);

// ---------------------------------------------------------------------------
// Work
// ---------------------------------------------------------------------------

export const sprints = pgTable(
  "sprints",
  {
    id: text("id").primaryKey(),
    workspaceId: ws(),
    name: text("name").notNull(),
    goal: text("goal").notNull().default(""),
    start: date("start"),
    end: date("end"),
    /** Days between start and end that don't count (holidays, off-sites): no working day, no capacity. */
    excludedDays: date("excluded_days").array().notNull().default(sql`'{}'::date[]`),
    status: sprintStatusEnum("status").notNull(),
    startedAt: tstz("started_at"),
    doneAt: tstz("done_at"),
    doneStats: jsonb("done_stats"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    seq: seq(),
    createdAt: createdAt(),
  },
  (t) => [
    // One active sprint per workspace (model/sprints.js:11-13, 30-31).
    uniqueIndex("sprints_one_active_uq").on(t.workspaceId).where(sql`${t.status} = 'active'`),
  ],
);

/** Trash entries, one per visible entry (mockData.js:1365-1378). Rows stay in their tables. */
/**
 * Leave: the days a person is away (recorded in Tasky, not an HRMS). A leave
 * day isn't available in a sprint (no capacity) and shows as "Leave" in
 * Workload and Timesheet. Owners and managers set anyone's, everyone their own.
 */
export const leaveDays = pgTable(
  "leave_days",
  {
    workspaceId: ws(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId, t.day] })],
);

export const trash = pgTable(
  "trash",
  {
    id: text("id").primaryKey(),
    workspaceId: ws(),
    type: trashTypeEnum("type").notNull(),
    rootId: text("root_id").notNull(),
    name: text("name").notNull(),
    projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
    /** Whose entry it is (a personal note's entry is served to its owner only; F7). */
    ownerId: text("owner_id").references(() => user.id, { onDelete: "set null" }),
    deletedBy: text("deleted_by").references(() => user.id, { onDelete: "set null" }),
    deletedAt: tstz("deleted_at").notNull(),
    deletedBatch: text("deleted_batch").notNull(),
    priorityIds: text("priority_ids").array().notNull().default(sql`'{}'::text[]`),
    favoriteIds: text("favorite_ids").array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
  },
  (t) => [index("trash_ws_idx").on(t.workspaceId, t.deletedAt)],
);

export const tasks = pgTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    workspaceId: ws(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    parentId: text("parent_id"),
    name: text("name").notNull(),
    status: text("status").notNull(),
    priority: text("priority").notNull(),
    assigneeId: text("assignee_id").references(() => user.id, { onDelete: "set null" }),
    pmId: text("pm_id").references(() => user.id, { onDelete: "set null" }),
    dept: text("dept").notNull().default(""),
    due: date("due"),
    start: date("start"),
    /** "HH:MM" or "". */
    startTime: text("start_time").notNull().default(""),
    /** Due time, "HH:MM" or "". */
    time: text("time").notNull().default(""),
    /** The estimate fields: estimate, estimateDays, estimateWork, estimateWorkDays. */
    estimate: jsonb("estimate").notNull().default({}),
    /** The manager's estimate (model/managerTime.js:11). */
    pmEstimate: text("pm_estimate"),
    /** The manager's estimate per day (ISO date → working minutes as typed); null: all of pm_estimate on the due date. */
    pmEstimateDays: jsonb("pm_estimate_days"),
    repeat: jsonb("repeat"),
    sprintId: text("sprint_id").references(() => sprints.id, { onDelete: "set null" }),
    /** The sprint this task was unplanned work in (model/sprints.js:40). */
    outOfSprint: text("out_of_sprint").references(() => sprints.id, { onDelete: "set null" }),
    outcome: boolean("outcome"),
    blockNoteHtml: text("block_note_html"),
    /** [{ title, url }] */
    links: jsonb("links").notNull().default([]),
    /** TaskRepo (lib/workflow.ts): the task's change in the project's repository. */
    repo: jsonb("repo"),
    /** The day it was completed (the prototype keeps a day, not a moment). */
    completedAt: date("completed_at"),
    lastDone: date("last_done"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    descYdoc: bytea("desc_ydoc"),
    descHtml: text("desc_html").notNull().default(""),
    descText: text("desc_text").notNull().default(""),
    ...deletable(),
    trashId: text("trash_id").references(() => trash.id, { onDelete: "set null" }),
    /** Insertion order: lists break due-date ties by it, as the prototype's task map did (TMB:4838-4858). */
    seq: seq(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ columns: [t.parentId], foreignColumns: [t.id], name: "tasks_parent_id_fk" }).onDelete("cascade"),
    index("tasks_ws_project_idx").on(t.workspaceId, t.projectId).where(sql`${t.deletedAt} is null`),
    index("tasks_assignee_idx").on(t.assigneeId),
    index("tasks_sprint_idx").on(t.sprintId),
    index("tasks_parent_idx").on(t.parentId),
  ],
);

/**
 * A completed sprint's tasks, written once when it completes: those in it and
 * (`out`) its out-of-sprint work, with their status at that moment.
 * `tasks.sprint_id` and `out_of_sprint` move on to later sprints; this doesn't.
 */
export const sprintTasks = pgTable(
  "sprint_tasks",
  {
    sprintId: text("sprint_id")
      .notNull()
      .references(() => sprints.id, { onDelete: "cascade" }),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    out: boolean("out").notNull(),
    status: text("status").notNull(),
  },
  (t) => [primaryKey({ columns: [t.sprintId, t.taskId] }), index("sprint_tasks_task_idx").on(t.taskId)],
);

export const taskFollowers = pgTable(
  "task_followers",
  {
    workspaceId: ws(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    addedBy: text("added_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.userId] })],
);

/** Replaces `favs` (tasks) and `favPlaces` ("pj:<name>"); position keeps the sidebar order. */
export const favorites = pgTable(
  "favorites",
  {
    workspaceId: ws(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    targetType: favoriteTargetEnum("target_type").notNull(),
    targetId: text("target_id").notNull(),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.workspaceId, t.targetType, t.targetId] })],
);

export const comments = pgTable(
  "comments",
  {
    id: text("id").primaryKey(),
    workspaceId: ws(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    /** Set by the server, never from input (security.md F4). */
    authorId: text("author_id").references(() => user.id, { onDelete: "set null" }),
    replyTo: text("reply_to"),
    html: text("html").notNull(),
    text: text("text").notNull().default(""),
    editedAt: tstz("edited_at"),
    /** The AI run that made it. */
    runId: text("run_id").references(() => aiRuns.id, { onDelete: "set null" }),
    ...deletable(),
    seq: seq(),
    createdAt: createdAt(),
  },
  (t) => [index("comments_task_idx").on(t.taskId, t.createdAt), index("comments_run").on(t.runId).where(sql`${t.runId} is not null`)],
);

export const commentLikes = pgTable(
  "comment_likes",
  {
    workspaceId: ws(),
    commentId: text("comment_id")
      .notNull()
      .references(() => comments.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.commentId, t.userId] })],
);

/** Was task.logs; a table because Timesheet, Workload and reports query across tasks. */
export const timeEntries = pgTable(
  "time_entries",
  {
    id: text("id").primaryKey(),
    workspaceId: ws(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    date: date("date").notNull(),
    /** "HH:MM" start time, or "". */
    time: text("time").notNull().default(""),
    mins: integer("mins").notNull(),
    workMins: integer("work_mins"),
    note: text("note").notNull().default(""),
    billable: boolean("billable").notNull().default(false),
    ...deletable(),
    seq: seq(),
    createdAt: createdAt(),
  },
  (t) => [index("time_entries_ws_user_date_idx").on(t.workspaceId, t.userId, t.date)],
);

/** Task history, append-only (model/history.js, mockData.js:1271-1330). */
export const activity = pgTable(
  "activity",
  {
    id: text("id").primaryKey(),
    workspaceId: ws(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    type: text("type").notNull(),
    from: jsonb("from"),
    to: jsonb("to"),
    subId: text("sub_id"),
    /** The AI run that made it. */
    runId: text("run_id").references(() => aiRuns.id, { onDelete: "set null" }),
    at: tstz("at").notNull(),
    seq: seq(),
    createdAt: createdAt(),
  },
  (t) => [index("activity_task_at_idx").on(t.taskId, t.at), index("activity_run").on(t.runId).where(sql`${t.runId} is not null`)],
);

// ---------------------------------------------------------------------------
// Notes (collaborative from Phase 8)
// ---------------------------------------------------------------------------

export const notes = pgTable(
  "notes",
  {
    id: text("id").primaryKey(),
    workspaceId: ws(),
    ownerId: text("owner_id").references(() => user.id, { onDelete: "set null" }),
    /** Project notes: the project. Personal notes: an optional tag. */
    projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
    kind: noteKindEnum("kind").notNull(),
    title: text("title").notNull().default(""),
    color: text("color").notNull(),
    pinned: boolean("pinned").notNull().default(false),
    position: integer("position").notNull().default(0),
    sharedWithWorkspace: boolean("shared_with_workspace").notNull().default(false),
    bodyYdoc: bytea("body_ydoc"),
    bodyHtml: text("body_html").notNull().default(""),
    bodyText: text("body_text").notNull().default(""),
    updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
    updatedAt: tstz("updated_at"),
    ...deletable(),
    trashId: text("trash_id").references(() => trash.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("notes_ws_owner_idx").on(t.workspaceId, t.ownerId).where(sql`${t.deletedAt} is null`),
    index("notes_project_idx").on(t.projectId).where(sql`${t.deletedAt} is null`),
  ],
);

// ---------------------------------------------------------------------------
// Inbox, files, tokens, imports, audit, jobs
// ---------------------------------------------------------------------------

/**
 * One row per recipient. The ID is unique per recipient: one source event
 * fanned out to several people keeps one ID (as in the prototype's sample
 * inboxes), so the key is (recipient_id, id).
 */
export const notifications = pgTable(
  "notifications",
  {
    id: text("id").notNull(),
    workspaceId: ws(),
    recipientId: text("recipient_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    kind: text("kind").notNull(),
    taskId: text("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    commentId: text("comment_id"),
    /** The message pieces: { pre, hl, post, to? } (mockData.js:1008-1021). */
    parts: jsonb("parts").notNull().default({}),
    dedupeKey: text("dedupe_key"),
    readAt: tstz("read_at"),
    clearedAt: tstz("cleared_at"),
    /** Delivered while the recipient was away (the prototype's pendingNotes). */
    pending: boolean("pending").notNull().default(false),
    seq: seq(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.recipientId, t.id] }),
    uniqueIndex("notifications_recipient_dedupe_uq").on(t.recipientId, t.dedupeKey),
    index("notifications_ws_recipient_idx").on(t.workspaceId, t.recipientId, t.createdAt),
  ],
);

/**
 * A browser that gets push notifications (server/push.ts). It belongs to the
 * session that turned it on: signing out, or the session expiring, removes it.
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sessionId: text("session_id")
      .notNull()
      .references(() => session.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("push_subscriptions_user_idx").on(t.userId), index("push_subscriptions_session_idx").on(t.sessionId)],
);

/** Pushes still to send, one per notification and browser (server/pushSend.ts); a sent one's row is deleted. */
export const pushDeliveries = pgTable(
  "push_deliveries",
  {
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => pushSubscriptions.id, { onDelete: "cascade" }),
    recipientId: text("recipient_id").notNull(),
    notificationId: text("notification_id").notNull(),
    attempts: integer("attempts").notNull().default(0),
    /** Not before this moment: the backoff, and the lease while one is being sent. */
    nextAt: tstz("next_at").notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.subscriptionId, t.notificationId] }),
    foreignKey({ columns: [t.recipientId, t.notificationId], foreignColumns: [notifications.recipientId, notifications.id], name: "push_deliveries_notification_fk" }).onDelete("cascade"),
    index("push_deliveries_next_at_idx").on(t.nextAt),
  ],
);

/** Bucket objects. Access follows the owner row (architecture.md §9). */
export const files = pgTable(
  "files",
  {
    id: text("id").primaryKey(),
    workspaceId: ws(),
    key: text("key").notNull().unique(),
    name: text("name").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    mime: text("mime").notNull(),
    uploadedBy: text("uploaded_by").references(() => user.id, { onDelete: "set null" }),
    ownerType: fileOwnerTypeEnum("owner_type").notNull(),
    ownerId: text("owner_id").notNull(),
    /** An image inside the owner's text (a comment's), not one of its attachments. */
    inline: boolean("inline").notNull().default(false),
    /** The AI run that made it. */
    runId: text("run_id").references(() => aiRuns.id, { onDelete: "set null" }),
    ...deletable(),
    createdAt: createdAt(),
  },
  (t) => [index("files_owner_idx").on(t.ownerType, t.ownerId), index("files_run").on(t.runId).where(sql`${t.runId} is not null`)],
);

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    workspaceId: ws(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    description: text("description").notNull().default(""),
    /** SHA-256 of the token; the token itself is never stored. */
    tokenHash: bytea("token_hash").notNull().unique(),
    last4: text("last4").notNull(),
    scopes: text("scopes").array().notNull().default(sql`'{read}'::text[]`),
    expiresAt: tstz("expires_at"),
    lastUsedAt: tstz("last_used_at"),
    revokedAt: tstz("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [index("api_tokens_ws_user_idx").on(t.workspaceId, t.userId)],
);

/** Import history (mockData.js:1379-1424). */
export const imports = pgTable("imports", {
  id: text("id").primaryKey(),
  workspaceId: ws(),
  kind: text("kind").notNull(),
  by: text("by").references(() => user.id, { onDelete: "set null" }),
  at: tstz("at").notNull(),
  status: text("status").notNull(),
  total: integer("total"),
  done: integer("done"),
  failed: integer("failed"),
  error: text("error"),
  meta: jsonb("meta"),
  seq: seq(),
  createdAt: createdAt(),
});

/** Security events (security.md §8.5). Not task edits: `activity` covers those. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: text("id").primaryKey(),
    workspaceId: ws(),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    via: auditViaEnum("via").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    at: tstz("at").notNull().defaultNow(),
    ipHash: text("ip_hash"),
    details: jsonb("details"),
    createdAt: createdAt(),
  },
  (t) => [index("audit_log_ws_at_idx").on(t.workspaceId, t.at)],
);

/** Makes once-a-day jobs idempotent. */
export const jobRuns = pgTable(
  "job_runs",
  {
    job: text("job").notNull(),
    day: date("day").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.job, t.day] })],
);

// ---------------------------------------------------------------------------
// AI workflow (docs/ai-workflow-implementation-plan.md). Checks carry the
// names Postgres gives unnamed ones.
// ---------------------------------------------------------------------------

/** A project's AI settings. No row: the project has no workflow. */
export const projectWorkflows = pgTable(
  "project_workflows",
  {
    projectId: text("project_id")
      .primaryKey()
      .references(() => projects.id, { onDelete: "cascade" }),
    workspaceId: ws(),
    enabled: boolean("enabled").notNull().default(false),
    instruction: text("instruction").notNull().default(""),
    /** Null: DEFAULT_MODEL. */
    model: text("model"),
    dailyRunLimit: integer("daily_run_limit").notNull().default(20),
    shell: boolean("shell").notNull().default(false),
    network: text("network").notNull().default("restricted"),
    repoUrl: text("repo_url"),
    /** Why the repository's queue is stopped; null: it isn't. */
    repoStopped: text("repo_stopped"),
    updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    check("project_workflows_daily_run_limit_check", sql`${t.dailyRunLimit} between 1 and 500`),
    check("project_workflows_network_check", sql`${t.network} in ('restricted', 'open')`),
  ],
);

/** What a status does in a project's workflow. No row: a manual stage. */
export const workflowStages = pgTable(
  "workflow_stages",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projectWorkflows.projectId, { onDelete: "cascade" }),
    statusId: text("status_id").notNull(),
    workspaceId: ws(),
    mode: text("mode").notNull().default("manual"),
    instruction: text("instruction").notNull().default(""),
    approveBefore: boolean("approve_before").notNull().default(false),
    approveAfter: boolean("approve_after").notNull().default(false),
    model: text("model"),
    /** RepoStep (lib/runner.ts). */
    repoStep: text("repo_step"),
    /** { turns?, minutes?, usd? } */
    limits: jsonb("limits").notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.statusId] }), check("workflow_stages_mode_check", sql`${t.mode} in ('ai', 'manual', 'off_path')`)],
);

/** One AI run of a task's stage; also the queue the runner claims from. */
export const aiRuns = pgTable(
  "ai_runs",
  {
    id: text("id").primaryKey(),
    workspaceId: ws(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    statusId: text("status_id").notNull(),
    state: text("state").notNull(),
    startedBy: text("started_by").references(() => user.id, { onDelete: "set null" }),
    /** RunConfig, saved at the first claim. */
    config: jsonb("config"),
    sessionId: text("session_id"),
    remoteSessionId: text("remote_session_id"),
    remoteUrl: text("remote_url"),
    remoteState: text("remote_state").notNull().default("off"),
    attempt: integer("attempt").notNull().default(0),
    leaseToken: text("lease_token"),
    /** Null: nobody holds it. */
    leaseUntil: tstz("lease_until"),
    nextAt: tstz("next_at").notNull().defaultNow(),
    waitReason: text("wait_reason"),
    /** { summary, files: string[] } */
    result: jsonb("result"),
    /** { code, message, retryable } */
    error: jsonb("error"),
    /** RunUsage. */
    usage: jsonb("usage").notNull().default({}),
    createdAt: createdAt(),
    /** The first claim. */
    startedAt: tstz("started_at"),
    finishedAt: tstz("finished_at"),
  },
  (t) => [
    check("ai_runs_state_check", sql`${t.state} in ('awaiting_start', 'queued', 'running', 'awaiting_input', 'awaiting_approval', 'succeeded', 'failed', 'canceled')`),
    check("ai_runs_remote_state_check", sql`${t.remoteState} in ('off', 'connected', 'unavailable')`),
    check("ai_runs_wait_reason_check", sql`${t.waitReason} in ('usage_limit', 'daily_limit', 'retry')`),
    uniqueIndex("ai_runs_one_active_per_task").on(t.taskId).where(sql`${t.state} in ('awaiting_start', 'queued', 'running', 'awaiting_input', 'awaiting_approval')`),
    index("ai_runs_due").on(t.nextAt).where(sql`${t.state} = 'queued'`),
    index("ai_runs_leased").on(t.leaseUntil).where(sql`${t.leaseUntil} is not null`),
    // Drizzle's desc() alone is NULLS LAST, which a plain ORDER BY created_at DESC can't use.
    index("ai_runs_task").on(t.taskId, t.createdAt.desc().nullsFirst()),
    index("ai_runs_project_day").on(t.projectId, t.startedAt),
  ],
);

/** What a run did, in order; the live panel's feed. */
export const aiRunEvents = pgTable(
  "ai_run_events",
  {
    runId: text("run_id")
      .notNull()
      .references(() => aiRuns.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.seq] }), index("ai_run_events_age").on(t.createdAt)],
);

/** A run's question or approval, waiting for a person or decided by one. */
export const aiRunRequests = pgTable(
  "ai_run_requests",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => aiRuns.id, { onDelete: "cascade" }),
    workspaceId: ws(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull().default({}),
    state: text("state").notNull().default("pending"),
    decidedBy: text("decided_by").references(() => user.id, { onDelete: "set null" }),
    decidedAt: tstz("decided_at"),
    response: text("response"),
    createdAt: createdAt(),
  },
  (t) => [
    check("ai_run_requests_kind_check", sql`${t.kind} in ('start', 'result', 'input', 'tool')`),
    check("ai_run_requests_state_check", sql`${t.state} in ('pending', 'approved', 'changes', 'stopped', 'answered', 'canceled')`),
    uniqueIndex("ai_run_requests_one_pending").on(t.runId).where(sql`${t.state} = 'pending'`),
    index("ai_run_requests_run").on(t.runId, t.createdAt),
  ],
);

/** The runner's last report. One row at most. */
export const aiRunnerStatus = pgTable(
  "ai_runner_status",
  {
    id: text("id").primaryKey().default("runner"),
    lastSeen: tstz("last_seen").notNull(),
    version: text("version").notNull().default(""),
    /** { ok, endsAt } */
    login: jsonb("login").notNull().default({}),
    /** UsageWindow[] */
    usage: jsonb("usage").notNull().default([]),
    pausedUntil: tstz("paused_until"),
    state: text("state").notNull().default("ok"),
  },
  (t) => [check("ai_runner_status_id_check", sql`${t.id} = 'runner'`), check("ai_runner_status_state_check", sql`${t.state} in ('ok', 'offline', 'login', 'limit')`)],
);
