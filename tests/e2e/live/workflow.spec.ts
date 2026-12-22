// The status editor's AI workflow (differences.md #110), with no AI runner set
// up, as on the live server: turn it on, edit and save, reopen, copy it to a
// second project, a failed load and save, a phone width, and a member. The two
// projects it makes are deleted at the end.
import { expect, test, type Page } from "@playwright/test";

const SLUG = "noor-studio";

async function mutate(page: Page, name: string, body: unknown) {
  const status = await page.evaluate(
    async ([slug, name, body]) => (await fetch(`/api/w/${slug}/m/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status,
    [SLUG, name, body] as const,
  );
  expect(status, name).toBe(200);
}

// The two projects, deleted however the test ends.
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
    await expect(fields.getByRole("combobox", { name: "Mode", exact: true })).toHaveValue("manual");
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
  await expect(fields.getByRole("option", { name: "AI", exact: true })).toBeDisabled();
  await expect(fields.getByText("Available once the AI runner is connected")).toBeVisible();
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
