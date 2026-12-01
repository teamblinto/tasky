// Loads fixtures/seed.json into the prototype exactly as the browser does
// (DemoStore reading its localStorage key → TaskyModel), signed in as one
// seed person, and returns renderVals() for a page. Node only: the clock is
// the seed's frozen time and a minimal `window` stands in for the browser.
import { readFileSync } from "node:fs";
import path from "node:path";
import { freezeTimeAndRandomness } from "../../scripts/lib/freeze.ts";
import { importPrototype } from "../../scripts/lib/prototype.ts";

type Vals = Record<string, unknown>;

/** `patch`: more prototype state for the route (e.g. `projName`, a grouping), merged like DemoStore.applyRoute. */
export async function prototypeRenderVals(opts: { uid: string; page?: string; patch?: Record<string, unknown>; seedPath?: string }): Promise<Vals> {
  freezeTimeAndRandomness();
  const seed = JSON.parse(readFileSync(opts.seedPath ?? path.resolve(import.meta.dirname, "../../fixtures/seed.json"), "utf8"));
  const memory = new Map<string, string>([[seed.storage.dataKey, JSON.stringify(seed.data)]]);
  const storage = {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => void memory.set(k, String(v)),
    removeItem: (k: string) => void memory.delete(k),
    key: (i: number) => [...memory.keys()][i] ?? null,
    get length() {
      return memory.size;
    },
  };
  const g = globalThis as Record<string, unknown>;
  g.window ??= { localStorage: storage, sessionStorage: storage, innerWidth: 1440, innerHeight: 900, matchMedia: () => ({ matches: false }) };

  const { DemoStore } = await importPrototype<{ DemoStore: new (...args: unknown[]) => { model: { renderVals(): Vals; setState(p: object): void; state: Vals }; applyRoute(p: object): void } }>("demo/DemoStore.js");
  const { DEMO_WORKSPACE } = await importPrototype<{ DEMO_WORKSPACE: object }>("demo/workspaces.js");
  const store = new DemoStore(storage, () => {}, {}, DEMO_WORKSPACE, opts.uid);
  if (opts.page || opts.patch) store.applyRoute({ ...(opts.page ? { page: opts.page } : {}), ...opts.patch });
  return store.model.renderVals();
}

if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  const vals = await prototypeRenderVals({ uid: process.argv[2] || "demo-omar", page: process.argv[3] });
  const simple = Object.entries(vals).filter(([, v]) => typeof v === "string" && v.length < 60).slice(0, 60);
  console.log(Object.keys(vals).length, "fields");
  process.stdout.write(JSON.stringify(Object.fromEntries(simple), null, 1) + "\n", () => process.exit(0));
}
