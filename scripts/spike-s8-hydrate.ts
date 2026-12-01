// Spike S8, client half: hydrate time in Chromium for the snapshot JSON that
// scripts/spike-s8.ts wrote. Times JSON.parse plus one pass that builds what
// the task views read first (tasks by project and by assignee, the My Tasks
// set sorted by due date), as the store's first render does.
//   node scripts/spike-s8-hydrate.ts <dir with owner.json>
import { readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const dir = path.resolve(process.argv[2] ?? ".s8");
const json = readFileSync(path.join(dir, "owner.json"), "utf8");
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent("<!doctype html><title>s8</title>");
const out = await page.evaluate((text) => {
  const runs: number[] = [];
  for (let r = 0; r < 7; r++) {
    const t0 = performance.now();
    const snap = JSON.parse(text) as { me: { id: string }; tasks: Record<string, { projectId: string; assignee: string; due: string; status: string }> };
    const byProject = new Map<string, string[]>();
    const byAssignee = new Map<string, string[]>();
    for (const [id, t] of Object.entries(snap.tasks)) {
      (byProject.get(t.projectId) ?? byProject.set(t.projectId, []).get(t.projectId)!).push(id);
      (byAssignee.get(t.assignee) ?? byAssignee.set(t.assignee, []).get(t.assignee)!).push(id);
    }
    const mine = (byAssignee.get(snap.me.id) ?? []).map((id) => snap.tasks[id]).filter((t) => t.status !== "done");
    mine.sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999"));
    runs.push(performance.now() - t0);
  }
  runs.sort((a, b) => a - b);
  return { medianMs: Math.round(runs[3]), maxMs: Math.round(runs[6]), cores: navigator.hardwareConcurrency };
}, json);
await browser.close();
process.stdout.write(JSON.stringify({ jsonKB: Math.round(json.length / 1024), ...out }) + "\n", () => process.exit(0));
