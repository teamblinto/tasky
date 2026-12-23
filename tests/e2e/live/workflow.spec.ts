// The status editor's AI workflow (differences.md #110), with an AI runner set
// up (tests/e2e/support/app-server.mjs): turn it on, edit and save, reopen, copy it to a
// second project, a failed load and save, a phone width, and a member. The two
// projects it makes are deleted at the end.
// Then the Workflow view (differences.md #111). It puts the view each person
// had chosen back.
import { expect, test, type Browser, type Page } from "@playwright/test";

const SLUG = "noor-studio";

async function mutate(page: Page, name: string, body: unknown) {
  const status = await page.evaluate(
    async ([slug, name, body]) => (await fetch(`/api/w/${slug}/m/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status,
    [SLUG, name, body] as const,
  );
  expect(status, name).toBe(200);
}

// The projects a test makes, deleted however it ends.
let made: { page: Page; ids: string[] } | null = null;
test.afterEach(async () => {
  for (const id of made?.ids ?? []) await mutate(made!.page, "project.delete", { id });
  made = null;
});

test("a workflow is set up, saved, reopened and copied", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  expect((await context.request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as: "demo-omar" } })).ok()).toBe(true);
  const page = await context.newPage();
  await page.goto(`${APP_URL}/${SLUG}/projects/r4x8b3nf6a`);
  await expect(page.locator(".zt-aside")).toBeVisible();
  const snapshot = (await (await context.request.get(`${APP_URL}/api/w/${SLUG}/snapshot`)).json()) as { projects?: { id: string; spaceId: string }[]; snapshot?: { projects: { id: string; spaceId: string }[] } };
  const spaceId = (snapshot.projects ?? snapshot.snapshot!.projects).find((p) => p.id === "r4x8b3nf6a")!.spaceId;
  const stamp = Date.now().toString(36).slice(-6);
  const [a, b] = [
    { id: `wfa${stamp}x`, name: `Flow A ${stamp}` },
    { id: `wfb${stamp}x`, name: `Flow B ${stamp}` },
  ];
  for (const p of [a, b]) await mutate(page, "project.create", { id: p.id, spaceId, folderId: null, name: p.name });
  made = { page, ids: [a.id, b.id] };

  const editor = page.getByRole("dialog", { name: "Edit task statuses" });
  const names = () => editor.getByRole("textbox", { name: "Status name", exact: true }).evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  const workflow = editor.getByRole("switch", { name: "Use as a workflow" });
  const apply = editor.getByRole("button", { name: "Apply changes" });
  const fields = editor.getByRole("group", { name: "Stage settings for In Progress" });
  const settings = editor.getByRole("region", { name: "Project settings" });
  const open = async (name: string) => {
    const row = page.locator("div:has(> button.zt-project)").filter({ has: page.getByRole("button", { name, exact: true }) }).first();
    await row.hover();
    await row.getByRole("button", { name: "Project options" }).click();
    await page.getByRole("menuitem", { name: "Edit task statuses" }).click();
    await expect(editor).toBeVisible();
  };
  const save = async () => {
    const saved = page.waitForResponse((r) => r.url().includes("/m/workflow.save"));
    await apply.click();
    expect((await saved).ok()).toBe(true);
    await expect(editor).toBeHidden();
  };
  const final = ["To Do", "In Progress", "Sign off", "Client check", "Blocked", "Complete"];
  const checkValues = async () => {
    expect(await names()).toEqual(final);
    await editor.getByRole("button", { name: "Stage settings for In Progress" }).click();
    await expect(fields.getByRole("combobox", { name: "Mode", exact: true })).toHaveValue("ai");
    await expect(fields.getByRole("textbox", { name: "Instruction" })).toHaveValue("Ship it");
    await expect(fields.getByRole("combobox", { name: "Approval" })).toHaveValue("both");
    await expect(fields.getByRole("combobox", { name: "Model" })).toHaveValue("opus");
    await expect(fields.getByRole("spinbutton", { name: "Turn limit" })).toHaveValue("12");
    await expect(fields.getByRole("spinbutton", { name: "Cost limit (USD)" })).toHaveValue("2.5");
    await expect(settings.getByRole("textbox", { name: "Instruction for every stage" })).toHaveValue("Write plainly");
    await expect(settings.getByRole("spinbutton", { name: "Runs per day" })).toHaveValue("7");
    await expect(settings.getByRole("combobox", { name: "Network" })).toHaveValue("open");
  };

  // A failed load: nothing to apply until it has been read.
  await page.route("**/projects/*/workflow", (r) => r.fulfill({ status: 500, json: { error: "internal" } }));
  await open(a.name);
  await expect(editor.getByText("Couldn't load the workflow")).toBeVisible();
  await expect(apply).toBeDisabled();
  await page.unroute("**/projects/*/workflow");
  await editor.getByRole("button", { name: "Try again" }).click();
  await expect(workflow).toHaveAttribute("aria-checked", "false");
  await expect(apply).toBeEnabled();

  await workflow.click();
  await expect(editor.getByRole("radio", { name: /^Inherit from/ })).toBeDisabled();
  await expect(editor.getByText("A workflow needs its own statuses")).toBeVisible();
  await editor.getByRole("button", { name: "Use the Workflow template" }).click();
  expect(await names()).toEqual(["To Do", "Plan", "In Progress", "In Review", "Blocked", "Complete"]);
  await expect(editor.getByRole("button", { name: "Stage settings for To Do" })).toHaveCount(0);

  await editor.getByRole("textbox", { name: "Status name", exact: true }).nth(1).fill("Scoping");
  await editor.getByRole("button", { name: "Add status to Active" }).click();
  await editor.getByRole("textbox", { name: "New status name in Active" }).fill("Client check");
  await editor.getByRole("textbox", { name: "New status name in Active" }).press("Enter");
  await editor.getByRole("button", { name: "Drag to reorder Client check" }).press("ArrowUp");
  await editor.getByRole("button", { name: "Remove Scoping" }).click();
  await editor.getByRole("textbox", { name: "Status name", exact: true }).nth(2).fill("Sign off");
  expect(await names()).toEqual(final);

  await editor.getByRole("button", { name: "Stage settings for In Progress" }).click();
  await expect(fields.getByRole("option", { name: "AI", exact: true })).toBeEnabled();
  await expect(fields.getByRole("combobox", { name: "Mode", exact: true })).toHaveValue("ai");
  await expect(fields.getByRole("textbox", { name: "Instruction" })).toHaveValue("Do the work in the approved plan. Save the outputs");
  await fields.getByRole("textbox", { name: "Instruction" }).fill("Ship it");
  await fields.getByRole("combobox", { name: "Approval" }).selectOption("both");
  await fields.getByRole("combobox", { name: "Model" }).selectOption("opus");
  await fields.getByRole("spinbutton", { name: "Turn limit" }).fill("12");
  await fields.getByRole("spinbutton", { name: "Cost limit (USD)" }).pressSequentially("2.5");
  await settings.getByRole("textbox", { name: "Instruction for every stage" }).fill("Write plainly");
  await settings.getByRole("spinbutton", { name: "Runs per day" }).fill("7");
  await settings.getByRole("combobox", { name: "Network" }).selectOption("open");

  // A refused save keeps the dialog and what was typed.
  await page.route("**/m/workflow.save", (r) => r.fulfill({ status: 409, json: { error: "runner_off" } }));
  await apply.click();
  await expect(editor.getByRole("alert")).toContainText("AI runner");
  await expect(fields.getByRole("textbox", { name: "Instruction" })).toHaveValue("Ship it");
  await page.unroute("**/m/workflow.save");
  await save();

  await page.reload();
  await open(a.name);
  await expect(workflow).toHaveAttribute("aria-checked", "true");
  await checkValues();

  // Nothing wider than the dialog, at a desktop width and on a phone.
  const sideways = () => editor.locator(".zt-scroll").first().evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(await sideways()).toBeLessThanOrEqual(0);

  // A phone: one column, the fields under their row, nothing wider than the dialog.
  await page.setViewportSize({ width: 390, height: 844 });
  const row = await editor.getByRole("button", { name: "Stage settings for In Progress" }).boundingBox();
  const panel = (await fields.boundingBox())!;
  expect(panel.y).toBeGreaterThan(row!.y);
  expect(panel.x).toBeGreaterThanOrEqual(0);
  expect(panel.x + panel.width).toBeLessThanOrEqual(390);
  expect(panel.width).toBeGreaterThan(280);
  expect(await sideways()).toBeLessThanOrEqual(0);
  await fields.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("phone.png") });

  // The repository's fields, by keyboard, on a narrow phone. Nothing is saved.
  await page.setViewportSize({ width: 375, height: 812 });
  await settings.getByRole("textbox", { name: "GitHub repository" }).focus();
  await page.keyboard.type("https://github.com/acme/site");
  await page.keyboard.press("Tab");
  const shell = settings.getByRole("checkbox", { name: "Let Claude run commands (shell)" });
  await expect(shell).toBeFocused();
  await page.keyboard.press("Space");
  await expect(shell).toBeChecked();
  await expect(settings).toContainText("only the package registry");
  await fields.getByRole("combobox", { name: "Repository step" }).selectOption("code");
  await expect(editor).toContainText("Turn off approval after");
  expect(await sideways()).toBeLessThanOrEqual(0);
  await settings.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("repo-phone.png") });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: testInfo.outputPath("desktop.png") });
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();

  await open(b.name);
  await workflow.click();
  await editor.getByRole("button", { name: "Copy workflow from another project" }).click();
  await editor.getByRole("list", { name: "Projects with a workflow" }).getByRole("button", { name: a.name }).click();
  await expect.poll(names).toEqual(final);
  await checkValues();
  await save();
  await page.reload();
  await open(b.name);
  await checkValues();
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();

  // A member has no way in.
  const member = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  expect((await member.request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as: "demo-yusuf" } })).ok()).toBe(true);
  const theirs = await member.newPage();
  await theirs.goto(`${APP_URL}/${SLUG}/projects/${a.id}`);
  const theirRow = theirs.locator("div:has(> button.zt-project)").filter({ has: theirs.getByRole("button", { name: a.name, exact: true }) }).first();
  await theirRow.hover();
  await theirRow.getByRole("button", { name: "Project options" }).click();
  await expect(theirs.getByRole("menuitem", { name: /favorites/ })).toBeVisible();
  await expect(theirs.getByRole("menuitem", { name: "Edit task statuses" })).toHaveCount(0);
  expect((await member.request.get(`${APP_URL}/api/w/${SLUG}/projects/${a.id}/workflow`)).status()).toBe(404);
  await member.close();
});

type Prefs = { mtView?: Record<string, string> };

// The view choices to put back (`mtView`, one for all projects), however the test ends.
let views: { page: Page; mtView: Record<string, string> }[] = [];
test.afterEach(async () => {
  for (const v of views) {
    await mutate(v.page, "me.prefs", { prefs: { mtView: v.mtView } });
    await v.page.context().close();
  }
  views = [];
});

/** Signs `as` in, stores `view` as their project view, and opens `path`. */
async function openAs(browser: Browser, base: string, as: string, path: string, view: "list" | "workflow") {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  expect((await context.request.post(`${base}/api/test-auth/sign-in`, { data: { as } })).ok(), `sign in as ${as}`).toBe(true);
  const body = (await (await context.request.get(`${base}/api/w/${SLUG}/snapshot`)).json()) as { membership?: { prefs: Prefs | null }; snapshot?: { membership: { prefs: Prefs | null } } };
  const mtView = (body.membership ?? body.snapshot!.membership).prefs?.mtView ?? {};
  const page = await context.newPage();
  await page.goto(`${base}/${SLUG}/dashboard`);
  await expect(page.locator(".zt-aside")).toBeVisible();
  views.push({ page, mtView });
  await mutate(page, "me.prefs", { prefs: { mtView: { ...mtView, project: view } } });
  await page.goto(`${base}/${SLUG}${path}`);
  await expect(page.getByPlaceholder("Search tasks", { exact: true })).toBeVisible();
  return { context, page };
}

test("the Workflow view: set up, columns, drag, keys and a phone; a member without a workflow sees the Board", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const stamp = Date.now().toString(36).slice(-6);
  const project = { id: `wfv${stamp}x`, name: `Flow view ${stamp}` };
  const path = `/projects/${project.id}`;

  const manager = await openAs(browser, APP_URL, "demo-amina", "/projects/r4x8b3nf6a", "list");
  const page = manager.page;
  const snapshot = (await (await manager.context.request.get(`${APP_URL}/api/w/${SLUG}/snapshot`)).json()) as { projects?: { id: string; spaceId: string }[]; snapshot?: { projects: { id: string; spaceId: string }[] } };
  const spaceId = (snapshot.projects ?? snapshot.snapshot!.projects).find((p) => p.id === "r4x8b3nf6a")!.spaceId;
  await mutate(page, "project.create", { id: project.id, spaceId, folderId: null, name: project.name });
  made = { page, ids: [project.id] };
  const names = [`First ${stamp}`, `Second ${stamp}`];
  for (const [i, name] of names.entries()) {
    await mutate(page, "task.create", {
      id: `wt${i}${stamp}x`, projectId: project.id, parent: "", name, status: "todo", priority: "Normal", assignee: "demo-amina", pm: "demo-amina",
      dept: "", due: "", start: "", startTime: "", time: "", estimate: {}, repeat: null, descHtml: "", links: [],
    });
  }

  // A member: the stored choice is the Workflow view, this project has none.
  const member = await openAs(browser, APP_URL, "demo-yusuf", path, "workflow");
  await expect(member.page.locator("main .zt-bcol").first()).toBeVisible();
  await expect(member.page.getByRole("button", { name: "Board view" })).toHaveAttribute("aria-pressed", "true");
  await expect(member.page.getByRole("button", { name: "Workflow view" })).toHaveCount(0);
  await expect(member.page.getByRole("button", { name: "Set up workflow" })).toHaveCount(0);

  // The manager sets it up from the view.
  await page.goto(`${APP_URL}/${SLUG}${path}`);
  const workflowView = page.getByRole("button", { name: "Workflow view" });
  const chosen = page.waitForResponse((r) => r.url().includes("/m/me.prefs") && !!r.request().postData()?.includes('"mtView"'));
  await workflowView.click();
  expect((await chosen).ok()).toBe(true);
  await page.getByRole("button", { name: "Set up workflow" }).click();
  const editor = page.getByRole("dialog", { name: "Edit task statuses" });
  await expect(editor.getByRole("switch", { name: "Use as a workflow" })).toHaveAttribute("aria-checked", "true");
  await editor.getByRole("button", { name: "Use the Workflow template" }).click();
  const saved = page.waitForResponse((r) => r.url().includes("/m/workflow.save"));
  await editor.getByRole("button", { name: "Apply changes" }).click();
  expect((await saved).ok()).toBe(true);
  await expect(editor).toBeHidden();

  // The columns, in list order, with their modes.
  const headers = page.locator("main .zt-bcol > div:first-child");
  await expect(headers).toHaveText([/^To Do2Manual$/, /^Plan0AI$/, /^In Progress0AI$/, /^In Review0AI$/, /^Blocked0Off path$/, /^Complete0Manual$/]);
  await expect(page.getByRole("button", { name: /^Group and sort/ })).toHaveCount(0);
  // The member's open page follows.
  await expect(member.page.getByRole("button", { name: "Workflow view" })).toHaveAttribute("aria-pressed", "true");

  // Dragged to Plan, and still there after a reload.
  const plan = page.getByRole("region", { name: /^Plan, / });
  const card = (name: string) => page.locator("main [data-task-id]", { hasText: name });
  const moved = page.waitForResponse((r) => r.url().includes("/m/task.update"));
  await card(names[0]).dragTo(plan);
  expect((await moved).ok()).toBe(true);
  await page.reload();
  await expect(workflowView).toHaveAttribute("aria-pressed", "true");
  await expect(plan.locator("[data-task-id]", { hasText: names[0] })).toBeVisible();

  // J and K reach the cards, column by column. The key layer attaches after first paint.
  const cards = page.locator("main [data-task-id]");
  await expect(cards).toHaveCount(2);
  await expect(async () => {
    await page.keyboard.press("j");
    await expect(cards.first()).toBeFocused({ timeout: 500 });
  }).toPass();
  await page.keyboard.press("j");
  await expect(cards.nth(1)).toBeFocused();
  await page.keyboard.press("k");
  await expect(cards.first()).toBeFocused();

  // A phone: one column per screen, and the card's menu moves a task.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(workflowView).toBeInViewport();
  await expect.poll(async () => (await page.locator("main .zt-bcol").first().boundingBox())!.width).toBeGreaterThan(300);
  expect((await page.locator("main .zt-bcol").first().boundingBox())!.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const second = card(names[1]);
  await second.getByRole("button", { name: "Task options" }).click();
  await page.getByRole("menuitem", { name: "Change status" }).click();
  await page.getByRole("listbox", { name: "Status" }).getByRole("option", { name: "Plan", exact: true }).click();
  await expect(plan.locator("[data-task-id]", { hasText: names[1] })).toBeAttached();
  await page.screenshot({ path: testInfo.outputPath("workflow-phone.png") });
});
