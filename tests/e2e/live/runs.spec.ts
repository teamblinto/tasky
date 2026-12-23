// The run panel on a task (differences.md #114) and the question before a change
// that would cancel Claude's work (#113). The test plays the AI runner through
// its API. Every test makes its own project with a workflow (Plan and In Review
// approve after, In Progress doesn't), which is deleted at the end; that
// cancels what is still running. View choices are put back.
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import pg from "pg";
import { fakeRunner } from "../support/runner";

const SLUG = "noor-studio";
const WS = "noorstudio";
const WEBSITE = "r4x8b3nf6a";
const GUEST = "demo-ibrahim";

const STATUSES = [
  { id: "todo", name: "To Do", color: "#9CA3AF", group: "notstarted", builtin: true, locked: true },
  { id: "e2eplan", name: "Plan", color: "#A855F7", group: "active" },
  { id: "progress", name: "In Progress", color: "#0091FF", group: "active", builtin: true },
  { id: "review", name: "In Review", color: "#F59E0B", group: "active", builtin: true },
  { id: "blocked", name: "Blocked", color: "#EF4444", group: "active", builtin: true },
  { id: "done", name: "Complete", color: "#22C55E", group: "closed", builtin: true, locked: true },
];
const AI: Record<string, { approveAfter: boolean }> = { e2eplan: { approveAfter: true }, progress: { approveAfter: false }, review: { approveAfter: true } };

function database() {
  const url = process.env.E2E_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw new Error("set E2E_DATABASE_URL for the run panel E2E");
  return new pg.Client({ connectionString: url });
}

async function mutate(page: Page, name: string, body: unknown) {
  const status = await page.evaluate(
    async ([slug, name, body]) => (await fetch(`/api/w/${slug}/m/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status,
    [SLUG, name, body] as const,
  );
  expect(status, name).toBe(200);
}

// What a test made, undone however it ends.
let contexts: BrowserContext[] = [];
let cleanups: (() => Promise<unknown>)[] = [];
test.afterEach(async () => {
  for (const undo of cleanups.reverse()) await undo();
  await Promise.all(contexts.map((c) => c.close()));
  contexts = [];
  cleanups = [];
});

async function signedIn(browser: Browser, base: string, as: string, size = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ viewport: size });
  contexts.push(context);
  expect((await context.request.post(`${base}/api/test-auth/sign-in`, { data: { as } })).ok(), `sign in as ${as}`).toBe(true);
  return { context, page: await context.newPage() };
}

async function setup(browser: Browser, base: string) {
  const { context, page } = await signedIn(browser, base, "demo-omar");
  await page.goto(`${base}/${SLUG}/dashboard`);
  await expect(page.locator(".zt-aside")).toBeVisible();
  const read = (await (await context.request.get(`${base}/api/w/${SLUG}/snapshot`)).json()) as { projects?: { id: string; spaceId: string }[]; snapshot?: { projects: { id: string; spaceId: string }[] } };
  const spaceId = (read.projects ?? read.snapshot!.projects).find((p) => p.id === WEBSITE)!.spaceId;
  const stamp = Date.now().toString(36).slice(-6);
  // Ids have exactly 10 characters (lib/ids.ts).
  const project = `rnp${stamp}x`;
  await mutate(page, "project.create", { id: project, spaceId, folderId: null, name: `Runs ${stamp}` });
  cleanups.push(() => mutate(page, "project.delete", { id: project }));

  let made = 0;
  const addTask = async (status: string) => {
    const id = `rn${made++}${stamp}x`;
    const name = `Run task ${made} ${stamp}`;
    await mutate(page, "task.create", {
      id, projectId: project, parent: "", name, status, priority: "Normal", assignee: "demo-omar", pm: "demo-omar",
      dept: "", due: "", start: "", startTime: "", time: "", estimate: {}, repeat: null, descHtml: "", links: [],
    });
    return { id, name, path: `${base}/${SLUG}/tasks/${id}` };
  };
  const useWorkflow = () =>
    mutate(page, "workflow.save", {
      projectId: project,
      enabled: true,
      statuses: STATUSES,
      project: { instruction: "", model: null, dailyRunLimit: 20, shell: false, network: "restricted", repoUrl: null },
      stages: STATUSES.map((s) => ({ statusId: s.id, mode: AI[s.id] ? "ai" : s.id === "blocked" ? "off_path" : "manual", instruction: "", approveBefore: false, approveAfter: !!AI[s.id]?.approveAfter, model: null, limits: {} })),
    });
  const task = async (id: string) =>
    ((await (await context.request.get(`${base}/api/w/${SLUG}/tasks?ids=${id}`)).json()) as { tasks: Record<string, { status: string; parent: string }> }).tasks[id];
  return { context, page, project, addTask, useWorkflow, task, runner: fakeRunner(context.request, base) };
}

/** The task's detail and its run panel. */
function onTask(page: Page) {
  const detail = page.locator(".zt-task-detail");
  const panel = detail.getByRole("region", { name: "Claude" });
  const feed = panel.getByRole("group", { name: "What Claude did" });
  return { detail, panel, feed, rows: feed.getByRole("listitem"), state: panel.locator(".zt-run-chip"), button: (name: string) => panel.getByRole("button", { name, exact: true }) };
}
const QUEUED = /^(Queued|Waiting for the AI runner)$/;
const head = (panel: Locator, stage: string) => panel.getByText(`Claude · ${stage}`, { exact: true });

test("a run is followed from the task: question, answer, changes, approval and the next stage", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const { page, addTask, useWorkflow, runner } = await setup(browser, APP_URL);
  await useWorkflow();
  const task = await addTask("todo");
  await page.goto(task.path);
  const { detail, panel, state, button } = onTask(page);
  await expect(detail.getByRole("textbox", { name: "Task name" })).toHaveValue(task.name);
  await expect(panel).toHaveCount(0);

  // Until the server answers the move, there is nothing to start yet.
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/m/task.update", async (route) => {
    await held;
    await route.continue();
  });
  await detail.getByRole("button", { name: "Move to Plan", exact: true }).click();
  await expect(button("Start")).toBeDisabled();
  answer();
  await expect(head(panel, "Plan")).toBeVisible();
  await expect(state).toHaveText(QUEUED);
  await expect(panel.getByText("Waiting for Claude to start")).toBeVisible();

  let run = await runner.claim(task.id);
  await expect(state).toHaveText("Claude is working");
  await runner.say(run, "Reading the task");
  await expect(panel.getByText("Waiting for Claude to start")).toHaveCount(0);

  await runner.finish(run, { outcome: "needs_input", summary: "", questions: ["Which <b>tone</b>?"] });
  await expect(state).toHaveText("Claude has a question");
  await expect(panel.getByRole("list", { name: "Claude’s questions" }).getByRole("listitem")).toHaveText(["Which <b>tone</b>?"]);
  await expect(button("Answer")).toBeDisabled();
  await panel.getByRole("textbox", { name: /^Your answer/ }).fill("Friendly");
  await button("Answer").click();
  await expect(state).toHaveText(QUEUED);

  run = await runner.claim(task.id);
  expect(run.next.kind).toBe("answer");
  expect(run.next.text).toContain("Friendly");
  await runner.finish(run, { outcome: "completed", summary: "**The plan** is ready", files: [] });
  await expect(state).toHaveText("Needs approval");
  await expect(panel.locator(".zt-run-summary strong")).toHaveText("The plan");
  await expect(panel.getByText("5 of 5 rounds left")).toBeVisible();
  await expect(button("Request changes")).toBeDisabled();
  await panel.getByRole("textbox", { name: /^Changes/ }).fill("Shorter, please");
  await button("Request changes").click();
  await expect(state).toHaveText(QUEUED);

  run = await runner.claim(task.id);
  expect(run.next).toEqual({ kind: "changes", text: "Shorter, please" });
  const fileId = await runner.file(run, "plan.md", "# Plan");
  await runner.finish(run, { outcome: "completed", summary: "The shorter plan is ready", files: [fileId] });
  await expect(state).toHaveText("Needs approval");
  await expect(panel.getByText("4 of 5 rounds left")).toBeVisible();
  await expect(panel.getByRole("list", { name: "Output files" }).getByRole("link", { name: "plan.md" })).toBeVisible();
  await button("Approve").click();

  // The next stage, with its own run.
  await expect(head(panel, "In Progress")).toBeVisible();
  await expect(state).toHaveText(QUEUED);
  await button("Earlier runs").click();
  await panel.getByRole("button", { name: /^Plan · Done · / }).click();
  await expect(head(panel, "Plan")).toBeVisible();
  await expect(state).toHaveText("Done");
  await expect(panel.locator(".zt-run-summary")).toHaveText("The shorter plan is ready");
  await expect(button("Approve")).toHaveCount(0);
  // An older run shows what it did too.
  await expect(panel.getByRole("group", { name: "What Claude did" }).getByRole("listitem")).toHaveText(["Reading the task"]);
});

test("start, cancel and retry, and what the panel says about the runner", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const { page, addTask, useWorkflow, runner } = await setup(browser, APP_URL);
  // There before the workflow: nothing starts by itself.
  const task = await addTask("progress");
  await useWorkflow();
  await page.goto(task.path);
  const { panel, state, button } = onTask(page);
  await expect(panel.getByText("Claude hasn't worked on this stage")).toBeVisible();
  await button("Start").click();
  await expect(state).toHaveText(QUEUED);
  await expect(button("Start")).toHaveCount(0);

  const signedOut = panel.getByText("Claude needs to be signed in again. Runs will continue after that.");
  cleanups.push(() => runner.health(true));
  await runner.health(false);
  await expect(signedOut).toBeVisible();
  await runner.health(true);
  await expect(signedOut).toHaveCount(0);

  const asked = page.getByRole("dialog", { name: "Cancel Claude’s work?" });
  await button("Cancel").click();
  await asked.getByRole("button", { name: "Keep working" }).click();
  await expect(asked).toHaveCount(0);
  await expect(state).toHaveText(QUEUED);
  await button("Cancel").click();
  await asked.getByRole("button", { name: "Cancel work" }).click();
  await expect(state).toHaveText("Cancelled");

  await button("Retry").click();
  await expect(state).toHaveText(QUEUED);
  let run = await runner.claim(task.id);
  await runner.finish(run, { outcome: "failed", code: "claude_error", message: "The work stopped early.", retryable: false });
  await expect(state).toHaveText("Failed");
  await expect(panel.getByText("The work stopped early.")).toBeVisible();

  await button("Retry").click();
  await expect(state).toHaveText(QUEUED);
  run = await runner.claim(task.id);
  await runner.finish(run, { outcome: "completed", summary: "Done now", files: [] });
  await expect(head(panel, "In Review")).toBeVisible();
});

test("an earlier run can be looked at and left again in a stage without a run", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const { page, addTask, useWorkflow } = await setup(browser, APP_URL);
  await useWorkflow();
  const parent = await addTask("todo");
  const task = await addTask("e2eplan");
  // A subtask starts nothing: back as a task it is in an AI stage Claude hasn't worked on.
  await mutate(page, "task.setParent", { id: task.id, parent: parent.id });
  await mutate(page, "task.update", { id: task.id, patch: { status: "progress" } });
  await mutate(page, "task.setParent", { id: task.id, parent: "" });
  await page.goto(task.path);
  const { panel, state, button } = onTask(page);
  await expect(panel.getByText("Claude hasn't worked on this stage")).toBeVisible();
  await button("Earlier runs").click();
  await panel.getByRole("button", { name: /^Plan · Cancelled · / }).click();
  await expect(head(panel, "Plan")).toBeVisible();
  await expect(button("Start")).toHaveCount(0);
  await button("Back to this stage").click();
  await button("Start").click();
  await expect(head(panel, "In Progress")).toBeVisible();
  await expect(state).toHaveText(QUEUED);
  await expect(button("Start")).toHaveCount(0);
});

test("two people decide at once: the second is told and sees the run as it is", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const { page, addTask, useWorkflow, runner } = await setup(browser, APP_URL);
  await useWorkflow();
  const task = await addTask("e2eplan");
  const run = await runner.claim(task.id);
  await runner.finish(run, { outcome: "completed", summary: "Ready", files: [] });

  // The second person's page hears nothing live, so it still offers to decide.
  const other = await signedIn(browser, APP_URL, "demo-amina");
  await other.page.route("**/api/events*", (route) => route.fulfill({ status: 204 }));
  await other.page.goto(task.path);
  const second = onTask(other.page);
  await expect(second.button("Approve")).toBeVisible();
  await second.panel.getByRole("textbox", { name: /^Changes/ }).fill("Make it blue");

  await page.goto(task.path);
  const first = onTask(page);
  await first.button("Stop").click();
  await expect(first.state).toHaveText("Cancelled");

  await second.button("Request changes").click();
  await expect(second.panel.getByText("Someone else already decided")).toBeVisible();
  // What was typed stays, to copy.
  await expect(second.panel.getByRole("textbox", { name: "What you typed" })).toHaveValue("Make it blue");
  await expect(second.state).toHaveText("Cancelled");
  await expect(second.button("Approve")).toHaveCount(0);
});

test("your own move ends what was asked, without saying someone else decided", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const { page, addTask, useWorkflow, runner } = await setup(browser, APP_URL);
  await useWorkflow();
  const task = await addTask("review");
  const run = await runner.claim(task.id);
  await runner.finish(run, { outcome: "completed", summary: "Ready", files: [] });
  await page.goto(task.path);
  const { detail, panel, state } = onTask(page);
  await panel.getByRole("textbox", { name: /^Changes/ }).fill("Half a thought");
  await detail.getByRole("button", { name: "Move to Complete", exact: true }).click();
  await page.getByRole("dialog", { name: "Cancel Claude’s work?" }).getByRole("button", { name: "Move and cancel" }).click();
  await expect(state).toHaveText("Cancelled");
  await expect(panel.getByRole("textbox", { name: "What you typed" })).toHaveValue("Half a thought");
  await expect(panel.getByText("Someone else already decided")).toHaveCount(0);
});

test("the feed follows the run batch by batch, then its usage and Claude's limit", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const { page, addTask, useWorkflow, runner } = await setup(browser, APP_URL);
  await useWorkflow();
  const task = await addTask("e2eplan");
  const run = await runner.claim(task.id);
  // Read with the page: a new number alone doesn't reach an open one.
  cleanups.push(() => runner.health(true, []));
  await runner.health(true, [
    { window: "week", percent: 10, resetsAt: null },
    { window: "five_hour", percent: 62, resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString() },
  ]);
  await page.goto(task.path);
  const { panel, feed, rows } = onTask(page);
  await expect(panel.getByText("Waiting for Claude to start")).toBeVisible();
  await expect(panel.getByText(/^Claude limit: 62% used, resets at /)).toBeVisible();
  await expect(feed).toHaveCount(0);

  await runner.send(run, [
    { kind: "message", payload: { text: "Reading <b>the</b> task" } },
    { kind: "thinking", payload: { text: "Which way round" } },
    { kind: "tool", payload: { toolId: "t1", label: "Read a file", detail: "notes.md", state: "started" } },
  ]);
  await expect(rows).toHaveText(["Reading <b>the</b> task", /^Thinking/, "Read a file · Runningnotes.md"]);
  await expect(feed.getByText("Which way round")).toBeHidden();
  await feed.getByText("Thinking", { exact: true }).click();
  await expect(feed.getByText("Which way round")).toBeVisible();

  await runner.send(
    run,
    [
      { kind: "tool", payload: { toolId: "t1", label: "Read a file", detail: "notes.md", state: "done" } },
      { kind: "tool", payload: { toolId: "t2", label: "Search the web", detail: "", state: "failed" } },
      { kind: "progress", payload: { text: "Half way there" } },
      { kind: "human", payload: { text: "Add a line about rain" } },
      { kind: "file", payload: { name: "huge.mov", fileId: null, reason: "Too large" } },
    ],
    { sessionId: "e2e-session", usd: 0.42, input: 1000, output: 200, cacheRead: 30_000, cacheWrite: 34 },
  );
  await expect(rows).toHaveText([
    "Reading <b>the</b> task",
    /^Thinking/,
    "Read a file · Donenotes.md",
    "Search the web · Failed",
    "Half way there",
    "From the Claude appAdd a line about rain",
    "File: huge.mov · Too large",
  ]);
  await expect(panel.getByText("31,234 tokens · about $0.42 of work (an estimate)")).toBeVisible();
  // Pictures with the usage and limit lines in view, on a computer and a phone.
  for (const [name, width, height] of [
    ["run-feed-desktop.png", 1440, 900],
    ["run-feed-lines-phone.png", 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await panel.getByText(/^Claude limit:/).evaluate((el) => el.scrollIntoView({ block: "end" }));
    await expect(panel.getByText(/of work/)).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath(name) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  // Not announced: only the state is.
  await expect(panel.locator('[aria-live] li, [role="log"]')).toHaveCount(0);

  // A long feed follows its end, until it is scrolled away from it.
  const fromEnd = () => feed.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  const many = (from: string) => runner.say(run, ...Array.from({ length: 40 }, (_, i) => `${from} ${i}`));
  await many("Step");
  await expect(feed.getByText("Step 39")).toBeVisible();
  await expect.poll(fromEnd).toBeLessThan(2);
  const body = page.locator(".zt-task-detail .zt-task-body");
  const at = await body.evaluate((el) => el.scrollTop);
  await feed.evaluate((el) => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event("scroll"));
  });
  await many("Later");
  await expect(rows.filter({ hasText: "Later 39" })).toHaveCount(1);
  expect(await feed.evaluate((el) => el.scrollTop)).toBe(0);
  expect(await body.evaluate((el) => el.scrollTop)).toBe(at);
});

test("a long feed shows the newest 50 rows, and more with Show earlier", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const { page, addTask, useWorkflow, runner } = await setup(browser, APP_URL);
  await useWorkflow();
  const task = await addTask("e2eplan");
  const run = await runner.claim(task.id);
  const steps = (from: number, count: number) => runner.say(run, ...Array.from({ length: count }, (_, i) => `Step ${from + i}.`));
  await steps(0, 60);
  await steps(60, 60);
  await page.goto(task.path);
  const { panel, feed, rows, button } = onTask(page);
  const earlier = button("Show earlier");
  await expect(rows).toHaveCount(50);
  await expect(rows.first()).toHaveText("Step 70.");

  // Opening "Thinking" at the end stays put while more arrives.
  await runner.send(run, [{ kind: "thinking", payload: { text: "A long thought. ".repeat(200) } }]);
  await expect(rows.last()).toHaveText(/^Thinking/);
  await feed.getByText("Thinking", { exact: true }).click();
  const at = await feed.evaluate((el) => el.scrollTop);
  await steps(120, 1);
  await expect(rows.last()).toHaveText("Step 120.");
  expect(await feed.evaluate((el) => el.scrollTop)).toBe(at);

  // On a computer, then on a phone: the row that was first stays where it was.
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.reload();
    await expect(rows).toHaveCount(50);
    await earlier.scrollIntoViewIfNeeded();
    const first = panel.getByText((await rows.first().textContent())!, { exact: true });
    const y = (await first.boundingBox())!.y;
    await earlier.click();
    await expect(rows).toHaveCount(100);
    expect(Math.abs((await first.boundingBox())!.y - y), `row kept at ${width}`).toBeLessThan(2);
    await expect(feed).toBeFocused();
  }

  await earlier.click();
  await expect(rows).toHaveCount(122);
  await expect(earlier).toHaveCount(0);
  await expect(feed).toBeFocused();
  // New rows take away none of what was opened.
  await steps(121, 1);
  await expect(rows).toHaveCount(123);
  await expect(rows.first()).toHaveText("Step 0.");
});

test("a guest sees state, questions, result and files, but no buttons and no error text", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const { page, project, addTask, useWorkflow, runner } = await setup(browser, APP_URL);
  await mutate(page, "access.set", { placeType: "project", placeId: project, guests: [GUEST], removed: [] });
  await useWorkflow();
  const task = await addTask("e2eplan");
  await page.goto(task.path);
  const mine = onTask(page);
  const guest = await signedIn(browser, APP_URL, GUEST);
  const askedFor: string[] = [];
  guest.page.on("request", (request) => askedFor.push(new URL(request.url()).pathname));
  await guest.page.goto(task.path);
  const theirs = onTask(guest.page);
  await expect(theirs.state).toHaveText(/^(Queued|Waiting for the AI runner)$/);
  const nothingToPress = async () => {
    await expect(theirs.panel.getByRole("button")).toHaveCount(0);
    await expect(theirs.panel.getByRole("textbox")).toHaveCount(0);
  };

  let run = await runner.claim(task.id);
  await runner.send(run, [{ kind: "message", payload: { text: "A step for members" } }], { sessionId: "e2e-guest", usd: 0.1, input: 10, output: 10, cacheRead: 0, cacheWrite: 0 });
  await expect(mine.rows).toHaveText(["A step for members"]);
  await runner.finish(run, { outcome: "needs_input", summary: "", questions: ["Which colour?"] });
  await expect(theirs.state).toHaveText("Claude has a question");
  await expect(theirs.panel.getByRole("listitem")).toHaveText(["Which colour?"]);
  await nothingToPress();

  await mine.panel.getByRole("textbox", { name: /^Your answer/ }).fill("Blue");
  await mine.button("Answer").click();
  await expect(mine.state).toHaveText(QUEUED);
  run = await runner.claim(task.id);
  const fileId = await runner.file(run, "colours.txt", "Blue");
  await runner.finish(run, { outcome: "completed", summary: "Blue it is", files: [fileId] });
  await expect(theirs.state).toHaveText("Needs approval");
  await expect(theirs.panel.locator(".zt-run-summary")).toHaveText("Blue it is");
  await expect(theirs.panel.getByRole("link", { name: "colours.txt" })).toBeVisible();
  await nothingToPress();

  await mine.panel.getByRole("textbox", { name: /^Changes/ }).fill("Darker");
  await mine.button("Request changes").click();
  await expect(mine.state).toHaveText(QUEUED);
  run = await runner.claim(task.id);
  await runner.finish(run, { outcome: "failed", code: "claude_error", message: "Internal detail 42", retryable: false });
  await expect(mine.panel.getByText("Internal detail 42")).toBeVisible();
  await expect(theirs.state).toHaveText("Failed");
  await expect(guest.page.getByText("Internal detail 42")).toHaveCount(0);
  await nothingToPress();
  // No feed, usage or limit, and none of it asked for.
  await expect(theirs.feed).toHaveCount(0);
  await expect(theirs.panel.getByText(/A step for members|of work|Claude limit/)).toHaveCount(0);
  expect(askedFor.filter((path) => /\/runs\/[^/]+$/.test(path)).length).toBeGreaterThan(0);
  expect(askedFor.filter((path) => /\/runs\/[^/]+\/events$/.test(path))).toEqual([]);
});

test("the panel keeps up while a comment is being typed", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const { page, addTask, useWorkflow, runner } = await setup(browser, APP_URL);
  await useWorkflow();
  const task = await addTask("e2eplan");
  await page.goto(task.path);
  const { detail, panel, state } = onTask(page);
  await expect(state).toHaveText(QUEUED);
  const composer = detail.locator('[data-rte="dt-comment"]');
  await composer.click();
  await composer.pressSequentially("Still writing");

  const run = await runner.claim(task.id);
  await expect(state).toHaveText("Claude is working");
  await runner.say(run, "First step");
  await expect(panel.getByText("First step")).toBeVisible();
  await composer.pressSequentially(" this");
  await runner.say(run, "Second step");
  await expect(panel.getByText("Second step")).toBeVisible();
  await expect(composer).toBeFocused();
  await runner.finish(run, { outcome: "completed", summary: "Ready", files: [] });
  await expect(state).toHaveText("Needs approval");
  await expect(composer).toBeFocused();
  await expect(composer).toHaveText("Still writing this");
});

test("on a phone the panel's buttons are stacked, at least 44 px high", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const { page, addTask, useWorkflow, runner } = await setup(browser, APP_URL);
  await useWorkflow();
  const task = await addTask("e2eplan");
  const run = await runner.claim(task.id);
  await runner.send(
    run,
    [
      { kind: "message", payload: { text: `A long address: https://example.com/${"averylongpart".repeat(12)}` } },
      { kind: "tool", payload: { toolId: "p1", label: "Read a file", detail: "a/".repeat(80), state: "done" } },
      { kind: "human", payload: { text: "Keep it short" } },
      { kind: "thinking", payload: { text: "Short it is" } },
    ],
    { sessionId: "e2e-phone", usd: 0.42, input: 900, output: 100, cacheRead: 0, cacheWrite: 0 },
  );
  await runner.say(run, ...Array.from({ length: 20 }, (_, i) => `Step ${i}`));
  await runner.finish(run, { outcome: "completed", summary: "Ready to check on a phone", files: [] });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(task.path);
  const { panel, button } = onTask(page);
  await expect(button("Stop")).toBeVisible();
  let under = 0;
  for (const name of ["Approve", "Request changes", "Stop"]) {
    const box = (await button(name).boundingBox())!;
    expect(box.height, name).toBeGreaterThanOrEqual(44);
    expect(box.y, name).toBeGreaterThanOrEqual(under);
    expect(box.x, name).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, name).toBeLessThanOrEqual(390);
    under = box.y + box.height;
  }
  expect((await panel.boundingBox())!.width).toBeGreaterThan(300);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("run-panel-phone.png") });
  // The feed wraps and scrolls with the page, not in a box of its own.
  const { feed } = onTask(page);
  expect(await feed.evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight])).toEqual([0, 0]);
  expect((await feed.getByText("Thinking", { exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await feed.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: testInfo.outputPath("run-feed-phone.png") });
});

test("a change that would cancel Claude's work asks first, also from Convert to subtask", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const { context, page, project, addTask, useWorkflow, task: read, runner } = await setup(browser, APP_URL);
  await useWorkflow();
  const parent = await addTask("todo");
  const task = await addTask("e2eplan");

  type Prefs = { mtView?: Record<string, string> };
  const snapshot = (await (await context.request.get(`${APP_URL}/api/w/${SLUG}/snapshot`)).json()) as { membership?: { prefs: Prefs | null }; snapshot?: { membership: { prefs: Prefs | null } } };
  const mtView = (snapshot.membership ?? snapshot.snapshot!.membership).prefs?.mtView ?? {};
  cleanups.push(() => mutate(page, "me.prefs", { prefs: { mtView } }));
  await mutate(page, "me.prefs", { prefs: { mtView: { ...mtView, project: "workflow" } } });
  await page.goto(`${APP_URL}/${SLUG}/projects/${project}`);

  // The chip on a card, and on a list row.
  const card = page.locator(`main [data-task-id="${task.id}"]`);
  await expect(card.locator(".zt-run-chip")).toHaveText(QUEUED);
  await runner.claim(task.id);
  await expect(card.locator(".zt-run-chip")).toHaveText("Claude is working");
  await page.screenshot({ path: testInfo.outputPath("run-chip-card.png") });
  const chosen = page.waitForResponse((r) => r.url().includes("/m/me.prefs"));
  await page.getByRole("button", { name: "List view" }).click();
  expect((await chosen).ok()).toBe(true);
  await expect(card.locator(".zt-run-chip")).toHaveText("Claude is working");
  await page.screenshot({ path: testInfo.outputPath("run-chip-row.png") });

  await card.getByText(task.name, { exact: true }).click();
  const { detail, panel, state } = onTask(page);
  await expect(state).toHaveText("Claude is working");
  const asked = page.getByRole("dialog", { name: "Cancel Claude’s work?" });
  const onwards = detail.getByRole("button", { name: "Move to In Progress", exact: true });

  await onwards.click();
  await page.keyboard.press("Escape");
  await expect(asked).toHaveCount(0);
  await expect(detail).toBeVisible();
  await onwards.click();
  await asked.getByRole("button", { name: "Keep working" }).click();
  await expect(asked).toHaveCount(0);
  await expect(state).toHaveText("Claude is working");
  expect((await read(task.id)).status).toBe("e2eplan");

  await onwards.click();
  await asked.getByRole("button", { name: "Move and cancel" }).click();
  await expect(head(panel, "In Progress")).toBeVisible();
  await expect(state).toHaveText(QUEUED);
  expect((await read(task.id)).status).toBe("progress");

  // "Convert to subtask" closes its own dialog before the question opens.
  const convert = async () => {
    await detail.getByRole("button", { name: "Task options" }).click();
    await page.getByRole("menuitem", { name: "Convert to subtask" }).click();
    await page.getByRole("dialog", { name: "Convert to subtask" }).getByRole("button", { name: parent.name }).click();
    await expect(asked).toBeVisible();
    await expect(asked.getByRole("button", { name: "Keep working" })).toBeFocused();
  };
  await convert();
  await page.keyboard.press("Escape");
  await expect(asked).toHaveCount(0);
  await expect(detail).toBeVisible();
  await convert();
  await asked.getByRole("button", { name: "Keep working" }).click();
  await expect(asked).toHaveCount(0);
  await expect(state).toHaveText(QUEUED);
  expect((await read(task.id)).parent).toBe("");

  await convert();
  await asked.getByRole("button", { name: "Move and cancel" }).click();
  // A subtask has no panel.
  await expect(panel).toHaveCount(0);
  await expect.poll(async () => (await read(task.id)).parent).toBe(parent.id);
});

test("the owner is told in the Inbox when the runner's sign-in is lost", async ({ browser }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const { page, useWorkflow, runner } = await setup(browser, APP_URL);
  await useWorkflow();
  const note = "Claude needs to be signed in again on the runner. Runs are waiting.";
  // At most one a day, and an earlier test or run may have made today's: straight
  // from the database, since a deleted one still counts as sent.
  const db = database();
  await db.connect();
  const forget = () => db.query("delete from notifications where workspace_id = $1 and kind = 'runner'", [WS]);
  cleanups.push(async () => {
    await forget();
    await db.end();
  });
  await forget();
  // A change of what the runner says is what makes Tasky look.
  await runner.health(true);
  cleanups.push(() => runner.health(true));
  await runner.health(false);

  await page.goto(`${APP_URL}/${SLUG}/inbox`);
  const row = page.locator(".zt-inbox-note", { hasText: note });
  await expect(row).toBeVisible();
  await expect(row).toContainText("Tasky AI");
  for (const [name, width, height] of [
    ["runner-note-desktop.png", 1440, 900],
    ["runner-note-phone.png", 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    // All of the text, inside the row and the screen.
    const message = row.getByText(note);
    await expect(message).toBeInViewport({ ratio: 1 });
    expect(await message.evaluate((el) => el.scrollWidth - el.clientWidth), name).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath(name) });
  }
});

test("a risky change shows why and where to review it, on a phone and by keyboard, and both browsers follow", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const { page, project, addTask, runner } = await setup(browser, APP_URL);
  const name = `acme/e2e-${project}`;
  const url = `https://github.com/${name}`;
  await mutate(page, "workflow.save", {
    projectId: project,
    enabled: true,
    statuses: STATUSES,
    project: { instruction: "", model: null, dailyRunLimit: 20, shell: false, network: "restricted", repoUrl: url },
    stages: STATUSES.map((s) => ({ statusId: s.id, mode: s.id === "progress" || s.id === "review" ? "ai" : s.id === "blocked" ? "off_path" : "manual", instruction: "", approveBefore: false, approveAfter: false, model: null, limits: {}, repoStep: s.id === "progress" ? "code" : s.id === "review" ? "review" : null })),
  });
  const task = await addTask("progress");
  const phone = await signedIn(browser, APP_URL, "demo-omar", { width: 375, height: 812 });
  await page.goto(task.path);
  await phone.page.goto(task.path);
  const box = (on: Page) => on.locator(".zt-task-detail").getByRole("region", { name: "Pull request" });

  const commit = "a".repeat(40);
  let run = await runner.claim(task.id, [name]);
  await runner.change(run, { state: "open", number: 7, url: `${url}/pull/7`, n: 1, commit });
  await expect(box(page).getByText("Not live yet")).toBeVisible();
  await runner.finish(run, { outcome: "completed", summary: "Opened it", files: [] });

  run = await runner.claim(task.id, [name]);
  await runner.change(run, { state: "waiting", number: 7, commit, reasons: [{ file: "db/schema.ts", reason: "<b>The database</b>" }] });
  await runner.finish(run, { outcome: "blocked", summary: "It looks right.", reason: "A risky change.", files: [] });

  for (const on of [page, phone.page]) {
    await expect(box(on).getByRole("link", { name: "Pull request #7" })).toHaveAttribute("href", `${url}/pull/7`);
    await expect(box(on).getByText("This goes to the live site. This can’t be undone automatically.")).toBeVisible();
    await expect(box(on).getByRole("list", { name: "Why it is risky" }).getByRole("listitem")).toHaveText(["db/schema.ts: <b>The database</b>"]);
    await expect(onTask(on).state).toHaveText("Needs a person");
    await expect(onTask(on).panel.getByText("It looks right.")).toBeVisible();
  }
  const review = box(phone.page).getByRole("link", { name: "Review on GitHub" });
  expect((await review.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await box(phone.page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await box(phone.page).getByRole("link", { name: "Pull request #7" }).focus();
  await phone.page.keyboard.press("Tab");
  await expect(review).toBeFocused();
});
