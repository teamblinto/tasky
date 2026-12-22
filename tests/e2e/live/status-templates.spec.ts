// The status editor's inherit / custom choice and its templates
// (differences.md #109): save a list as a template, use it, delete it. The
// project inherits again at the end.
import { expect, test } from "@playwright/test";

test("a project takes a template, saves its own, and inherits again", async ({ browser }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  expect((await context.request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as: "demo-omar" } })).ok()).toBe(true);
  const page = await context.newPage();
  await page.goto(`${APP_URL}/noor-studio/projects/r4x8b3nf6a`);
  const name = `Agency ${Date.now().toString(36)}`;
  const editor = page.getByRole("dialog", { name: "Edit task statuses" });
  const template = editor.getByRole("button", { name: /^Status template/ });
  const names = () => editor.getByRole("textbox", { name: "Status name", exact: true }).evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  const open = async () => {
    const row = page.locator("div:has(> button.zt-project)").filter({ has: page.getByRole("button", { name: "Website", exact: true }) }).first();
    await row.hover();
    await row.getByRole("button", { name: "Project options" }).click();
    await page.getByRole("menuitem", { name: "Edit task statuses" }).click();
    await expect(editor).toBeVisible();
  };
  const apply = async () => {
    const saved = page.waitForResponse((r) => r.url().includes("/m/statuses.set"));
    await editor.getByRole("button", { name: "Apply changes" }).click();
    expect((await saved).ok()).toBe(true);
    await expect(editor).toBeHidden();
  };

  await open();
  await expect(editor.getByRole("radio", { name: /^Inherit from/ })).toBeChecked();
  await expect(editor.getByRole("button", { name: /^Add status/ })).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Save as template" })).toBeDisabled();
  const inherited = await names();

  await template.click();
  await editor.getByRole("button", { name: "Development", exact: true }).click();
  await expect(editor.getByRole("radio", { name: "Use custom statuses" })).toBeChecked();
  await expect(template).toContainText("Development");
  expect(await names()).toEqual(["To Do", "Backlog", "In Progress", "Code Review", "Testing", "Blocked", "Complete"]);

  await expect(editor.getByRole("status")).toContainText("will move to To Do");

  // Standard plus one status: no seed task moves.
  await template.click();
  await editor.getByRole("button", { name: "Standard", exact: true }).click();
  await editor.getByRole("button", { name: "Add status to Active" }).click();
  await editor.getByRole("textbox", { name: "New status name in Active" }).fill("Client check");
  await editor.getByRole("textbox", { name: "New status name in Active" }).press("Enter");
  await expect(editor.getByRole("status")).toHaveCount(0);
  await expect(template).toContainText("Custom");
  await editor.getByRole("button", { name: "Save as template" }).click();
  await editor.getByRole("textbox", { name: "Template name" }).fill("standard");
  await expect(editor.getByRole("alert")).toBeVisible();
  await editor.getByRole("textbox", { name: "Template name" }).fill(name);
  await editor.getByRole("textbox", { name: "Template name" }).press("Enter");
  await expect(template).toContainText(name);
  await apply();

  // Saved with the workspace: still there after a reload, and the project uses it.
  await page.reload();
  await open();
  await expect(template).toContainText(name);
  await template.click();
  await editor.getByRole("button", { name: `Delete template ${name}` }).click();
  await editor.getByRole("button", { name: `Confirm: delete template ${name}` }).click();
  await expect(template).toContainText("Custom");
  // Escape closes the open list first, not the editor.
  await template.press("Escape");
  await expect(editor.getByRole("button", { name: "Standard", exact: true })).toHaveCount(0);
  await expect(editor).toBeVisible();

  await editor.getByRole("radio", { name: /^Inherit from/ }).check();
  expect(await names()).toEqual(inherited);
  await apply();
  await context.close();
});
