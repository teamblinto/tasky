// Phase 5 smoke check (new app only): every task screen renders for every
// seed role without a page error, and its first rows come from the seed.
// It only guards against a broken render.
// Then the two-browser check (implementation-plan §5.5, new app only): a
// task created with the Create task dialog, then completed, shows in another
// browser in under a second. The task is deleted again at the end.
import { expect, test, type Browser } from "@playwright/test";

const SLUG = "noor-studio";
const ROLES = ["demo-omar", "demo-amina", "demo-yusuf", "demo-ibrahim"] as const;
const PAGES = [
  { path: "/dashboard", text: "Priority List" },
  { path: "/my-tasks", text: "Search my tasks", placeholder: true },
  { path: "/managed", text: "Search tasks I manage", placeholder: true },
  { path: "/projects/r4x8b3nf6a", text: "Search tasks", placeholder: true },
];

for (const as of ROLES) {
  test(`task screens render for ${as}`, async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    const context = await browser.newContext();
    expect((await context.request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as } })).ok()).toBe(true);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    for (const p of PAGES) {
      await page.goto(`${APP_URL}/${SLUG}${p.path}`);
      if (p.placeholder) await expect(page.getByPlaceholder(p.text, { exact: true })).toBeVisible();
      else await expect(page.getByText(p.text).first()).toBeVisible();
    }
    // Board view and the filter panel on the project page.
    await page.getByRole("button", { name: "Board view" }).click();
    await expect(page.locator('[data-task-id][role="button"]').first()).toBeVisible();
    await page.getByRole("button", { name: "Filter tasks" }).click();
    await expect(page.getByRole("dialog", { name: "Filter tasks" })).toBeVisible();
    expect(errors).toEqual([]);
    await context.close();
  });
}

async function signedIn(browser: Browser, base: string, as: string, path: string) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  expect((await context.request.post(`${base}/api/test-auth/sign-in`, { data: { as } })).ok(), `sign in as ${as}`).toBe(true);
  const page = await context.newPage();
  await page.goto(`${base}/${SLUG}${path}`);
  await expect(page.getByPlaceholder("Search tasks", { exact: true })).toBeVisible();
  return { context, page };
}

test("a task created with the dialog, then completed, shows in the other browser in under a second", async ({ browser }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const path = "/projects/r4x8b3nf6a";
  const owner = await signedIn(browser, APP_URL, "demo-omar", path);
  const member = await signedIn(browser, APP_URL, "demo-yusuf", path);
  const name = `Live task ${Date.now().toString(36)}`;
  let id: string | null = null;
  try {
    // The keyboard layer attaches after first paint.
    await owner.page.waitForTimeout(500);
    await owner.page.locator("body").press("c");
    const dialog = owner.page.getByRole("dialog", { name: "Create task" });
    await dialog.getByRole("textbox", { name: "Task name" }).fill(name);
    await dialog.getByRole("button", { name: "Create task" }).click();
    const there = member.page.locator("main [data-task-id]", { hasText: name });
    await expect(there).toBeVisible({ timeout: 1000 });
    id = await there.getAttribute("data-task-id");
    await expect(there.getByRole("button", { name: "Status: To Do" })).toBeVisible();

    // Completed in the owner's browser: the member's row shows it as Complete.
    const here = owner.page.locator(`main [data-task-id="${id}"]`);
    await here.getByRole("button", { name: "Status: To Do" }).click();
    await owner.page.getByRole("listbox", { name: "Status" }).getByRole("option", { name: "Complete", exact: true }).click();
    // A completed task leaves the member's list (Show completed is off there).
    await expect(member.page.locator(`main [data-task-id="${id}"]`)).toHaveCount(0, { timeout: 1000 });
    await member.page.getByRole("button", { name: "Show completed tasks" }).click();
    await expect(member.page.locator(`main [data-task-id="${id}"]`).getByRole("button", { name: "Status: Complete" })).toBeVisible();
  } finally {
    if (id) {
      const status = await owner.page.evaluate(
        async ([slug, id]) => (await fetch(`/api/w/${slug}/m/task.delete`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) })).status,
        [SLUG, id] as const,
      );
      expect(status).toBe(200);
    }
    await Promise.all([owner.context.close(), member.context.close()]);
  }
});

// Phase 6 two-browser check (new app only): with the same task open in two
// browsers, a comment and a field edit made in one show in the other in
// under a second. Both are undone at the end.
test("a comment and a field edit on an open task show in the other browser in under a second", async ({ browser }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const DEV = "p8w4n1zr6t";
  const open = async (as: string) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    expect((await context.request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as } })).ok(), `sign in as ${as}`).toBe(true);
    const page = await context.newPage();
    await page.goto(`${APP_URL}/${SLUG}/tasks/${DEV}`);
    await expect(page.locator(".zt-task-detail .zt-comment").first()).toBeVisible();
    return { context, page };
  };
  const owner = await open("demo-omar");
  const member = await open("demo-yusuf");
  const text = `Live comment ${Date.now().toString(36)}`;
  const before = await owner.page.locator(".zt-task-detail").getByRole("button", { name: "Priority", exact: true }).innerText();
  try {
    await owner.page.locator('.zt-task-detail [data-rte="dt-comment"]').click();
    await owner.page.keyboard.type(text);
    await owner.page.keyboard.press("Enter");
    await expect(member.page.locator(".zt-task-detail .zt-comment", { hasText: text })).toBeVisible({ timeout: 1000 });

    await owner.page.locator(".zt-task-detail").getByRole("button", { name: "Priority", exact: true }).click();
    await owner.page.getByRole("listbox", { name: "Priority" }).getByRole("option", { name: "Low", exact: true }).click();
    await expect(member.page.locator(".zt-task-detail").getByRole("button", { name: "Priority", exact: true })).toContainText("Low", { timeout: 1000 });
  } finally {
    // Put it back: delete the comment, restore the priority.
    await owner.page.evaluate(
      async ([slug, id, text, priority]) => {
        const read = await (await fetch(`/api/w/${slug}/tasks/${id}`)).json();
        const mine = read.detail.comments.find((c: { html: string }) => c.html.includes(text));
        const post = (name: string, body: unknown) => fetch(`/api/w/${slug}/m/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        if (mine) await post("comment.delete", { id: mine.id });
        await post("task.update", { id, patch: { priority } });
      },
      [SLUG, DEV, text, before.trim()] as const,
    );
    await Promise.all([owner.context.close(), member.context.close()]);
  }
});

test("opening a task from the header search shows its project in the sidebar", async ({ browser }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const { context, page } = await signedIn(browser, APP_URL, "demo-omar", "/projects/r4x8b3nf6a");
  try {
    // The Spaces section closed, on a page of no project.
    await page.goto(`${APP_URL}/${SLUG}/dashboard`);
    const row = page.locator("#zt-project-r4x8b3nf6a");
    await expect(row).toBeVisible();
    await page.getByRole("button", { name: "Spaces", exact: true }).click();
    await expect(row).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 520 });
    await page.getByRole("combobox").first().fill("cookie banner");
    await page.locator("#search-result-0").click();
    await expect(row).toBeInViewport({ ratio: 1 });
    await expect(row).toHaveCSS("background-color", "rgb(241, 243, 245)");
  } finally {
    await context.close();
  }
});
