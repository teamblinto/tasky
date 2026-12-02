/* eslint-disable @typescript-eslint/no-explicit-any -- compares untyped prototype JSON */
// The documented mapping for the seed round-trip: seed state → DB → state.
//
// "Lossless" means every field of the seed state is either reproduced
// exactly by rowsToState (no rule needed: this covers every name → ID
// reference, which rowsToState turns back into the same name), or listed
// below as intentionally transformed. A rule with `verify` checks its own
// claim on the data; the round-trip test fails on any difference no rule
// explains, and on any rule whose check fails.

export type Transform = {
  /** Dot path in the state; `*` matches one segment. */
  path: string;
  kind: "dropped" | "rewritten";
  why: string;
  /** Proves the claim for this value (seed side, exported side). */
  verify?: (seedValue: any, exported: any, ctx: TransformContext) => boolean;
};

export type TransformContext = {
  /** The prototype's DEFAULT_UI_STATE (model/defaults.js). */
  defaultUiState: Record<string, unknown>;
  /** The exported state (whole). */
  exportedState: Record<string, any>;
};

const FILE_SRC = /^\/api\/files\/[a-z0-9]{10}$/;
const SNIFFED_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "application/zip", "text/plain"];

/** `exported` is `seed` with each data-URL image source replaced, in order, by an /api/files/<id> (R7). */
function onlyImageSourcesChanged(seed: unknown, exported: unknown): boolean {
  if (typeof seed !== "string" || typeof exported !== "string") return false;
  const srcs = [...exported.matchAll(/src="(\/api\/files\/[a-z0-9]{10})"/g)].map((m) => m[1]);
  let i = 0;
  const rebuilt = seed.replace(/(<img\b[^>]*?\bsrc=")data:[^"]*"/g, (_all, pre: string) => `${pre}${srcs[i++] ?? "?"}"`);
  return i > 0 && i === srcs.length && rebuilt === exported;
}

const ATTACHMENT_BASES = ["tasks.*.attachments.*", "taskComments.*.*.attachments.*", "trash.*.items.*.attachments.*", "trash.*.comments.*.*.attachments.*"];
const TEXT_PATHS = [
  "tasks.*.desc", "tasks.*.blockNote", "taskComments.*.*.text", "trash.*.items.*.desc", "trash.*.items.*.blockNote", "trash.*.comments.*.*.text",
  "pnotes.*.body", "accountStates.*.pnotes.*.body", "projNotes.*.*.body",
];

const SHARED_UI_KEYS = ["collapsed", "wsSecOpen", "detailFull", "tab", "view", "timeOpen", "nextId", "priorityReferenceV2", "referenceV2"];

const stripLabels = (n: any) => {
  const { day: _d, time: _t, ...rest } = n;
  void _d;
  void _t;
  return rest;
};

const sameJson = (a: unknown, b: unknown) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as any)[k])]));
  return v;
}

/** One entry per path pattern, so every rule can be checked on its own. */
export const TRANSFORMS: Transform[] = [
  ...SHARED_UI_KEYS.map(
    (key): Transform => ({
      path: key,
      kind: "dropped",
      why: "Tab UI state the prototype saves in the shared blob. v2 keeps UI state per viewer on the client; the seed holds the default.",
      verify: (seed, exported, ctx) => exported === undefined && sameJson(seed, ctx.defaultUiState[key]),
    }),
  ),
  {
    path: "closed",
    kind: "dropped",
    why: "Sidebar collapse state per space, saved in the shared blob. Per viewer in v2. Every entry is false (expanded), the same as the default {}.",
    verify: (seed, exported) => exported === undefined && Object.values(seed).every((v) => v === false),
  },
  {
    path: "demoNotifications",
    kind: "dropped",
    why: "The sample notifications the prototype hands out at an account's first sign-in. Every one is already in its recipients' inboxes (notifications rows), so the source list isn't stored.",
    verify: (seed: any[], exported, ctx) =>
      exported === undefined &&
      seed.every((n) =>
        Object.values<any>(ctx.exportedState.accountStates).some((a) =>
          a.notes.some((m: any) => m.id === n.id && sameJson(stripLabels(m), stripLabels(n))),
        ),
      ),
  },
  ...["tasks.*.logs.*.made", "trash.*.items.*.logs.*.made"].map(
    (path): Transform => ({
      path,
      kind: "dropped",
      why: "A label the sample-data generator writes on 4 time entries (demo/mockData.js:448). Nothing in the prototype reads it.",
      verify: (_seed, exported) => exported === undefined,
    }),
  ),
  ...["taskComments.*.*.time", "trash.*.comments.*.*.time"].map(
    (path): Transform => ({
      path,
      kind: "dropped",
      why: "Display label (\"Today, 10:05 AM\") baked into the sample comment. v2 renders it from created_at; Phase 6 matches the prototype's text in parity captures.",
      verify: (_seed, exported) => exported === undefined,
    }),
  ),
  ...["notes.*", "accountStates.*.notes.*", "pendingNotes.*.*"].flatMap((base) =>
    ["day", "time"].map(
      (label): Transform => ({
        path: `${base}.${label}`,
        kind: "dropped",
        why: "Inbox display label. The prototype recomputes `day` on load (DemoStore.js:126 withDayLabels); v2 renders both from created_at (Phase 10 parity).",
        verify: (_seed, exported) => exported === undefined,
      }),
    ),
  ),
  ...["pnotes.*", "accountStates.*.pnotes.*"].flatMap((base) => [
    {
      path: `${base}.updated`,
      kind: "dropped" as const,
      why: "Display label (\"Today\") baked into the sample note; v2 renders it from updated_at (Phase 8 parity).",
      verify: (_seed: unknown, exported: unknown) => exported === undefined,
    },
    {
      path: `${base}.updatedLong`,
      kind: "dropped" as const,
      why: "Display label (\"today\"), as `updated`.",
      verify: (_seed: unknown, exported: unknown) => exported === undefined,
    },
    {
      path: `${base}.formatted`,
      kind: "dropped" as const,
      why: "True on every seed note: the body is rich HTML. v2 note bodies are always rich HTML.",
      verify: (seed: unknown, exported: unknown) => seed === true && exported === undefined,
    },
  ]),
];

// Files (Phase 7, R7): with a bucket, db:seed uploads every data URL and
// the state then points at the file instead. Without one, nothing changes
// (the data URLs stay in the text and attachments aren't imported).
TRANSFORMS.push(
  ...ATTACHMENT_BASES.flatMap((base): Transform[] => [
    {
      path: `${base}.url`,
      kind: "rewritten",
      why: "The attachment's bytes are in the private bucket; its URL is the file route (architecture.md §9), never a data URL.",
      verify: (seed, exported) => typeof seed === "string" && seed.startsWith("data:") && FILE_SRC.test(String(exported)),
    },
    {
      path: `${base}.type`,
      kind: "rewritten",
      why: "The type is the one the server read from the file's first bytes (security.md §8.7), not the browser's guess from the name.",
      verify: (_seed, exported) => SNIFFED_TYPES.includes(String(exported)),
    },
  ]),
  ...TEXT_PATHS.map(
    (path): Transform => ({
      path,
      kind: "rewritten",
      why: "Images inside text are uploaded to the bucket; only their src changes, to /api/files/<id> (R7, security.md F19).",
      verify: onlyImageSourcesChanged,
    }),
  ),
);

export type Difference = { path: string; seed: unknown; exported: unknown };

/** Every path where the two values differ (objects by key, arrays by index). */
export function differences(seed: unknown, exported: unknown, path: string[] = []): Difference[] {
  if (Object.is(seed, exported)) return [];
  const bothObjects = seed && exported && typeof seed === "object" && typeof exported === "object";
  if (bothObjects && Array.isArray(seed) === Array.isArray(exported)) {
    const keys = new Set([...Object.keys(seed as object), ...Object.keys(exported as object)]);
    return [...keys].flatMap((k) => differences((seed as any)[k], (exported as any)[k], [...path, k]));
  }
  return [{ path: path.join("."), seed, exported }];
}

const matches = (pattern: string, path: string) => {
  const p = pattern.split(".");
  const s = path.split(".");
  return p.length === s.length && p.every((seg, i) => seg === "*" || seg === s[i]);
};

export type RoundTripReport = {
  unexplained: Difference[];
  failedChecks: { rule: string; path: string }[];
  applied: Map<string, number>;
};

/** Diffs the seed with the exported state and sorts each difference into a rule, or not. */
export function checkRoundTrip(seedState: Record<string, unknown>, exportedState: Record<string, any>, ctx: Omit<TransformContext, "exportedState">): RoundTripReport {
  const report: RoundTripReport = { unexplained: [], failedChecks: [], applied: new Map() };
  for (const d of differences(seedState, exportedState)) {
    const rule = TRANSFORMS.find((r) => matches(r.path, d.path));
    if (!rule) {
      report.unexplained.push(d);
      continue;
    }
    report.applied.set(rule.path, (report.applied.get(rule.path) ?? 0) + 1);
    if (rule.verify && !rule.verify(d.seed, d.exported, { ...ctx, exportedState })) {
      report.failedChecks.push({ rule: rule.path, path: d.path });
    }
  }
  return report;
}
