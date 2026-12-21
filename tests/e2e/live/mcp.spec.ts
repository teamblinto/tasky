// Connecting an AI app, through the real server and a real browser
// (docs/mcp.md): the MCP SDK's client finds Tasky from its address alone,
// the person agrees on /oauth/consent, tools work, and Settings → AI apps
// ends it at once.
import { auth, Client, StreamableHTTPClientTransport, type OAuthClientInformationMixed, type OAuthClientProvider, type OAuthTokens } from "@modelcontextprotocol/client";
import { expect, test } from "@playwright/test";

const CALLBACK = "http://127.0.0.1:9/callback";

class App implements OAuthClientProvider {
  info: OAuthClientInformationMixed | undefined;
  saved: OAuthTokens | undefined;
  verifier = "";
  url: URL | undefined;
  readonly redirectUrl = CALLBACK;
  readonly clientMetadata = { client_name: "E2E Assistant", redirect_uris: [CALLBACK], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
  state = () => "e2e-state";
  clientInformation = () => this.info;
  saveClientInformation = (info: OAuthClientInformationMixed) => void (this.info = info);
  tokens = () => this.saved;
  saveTokens = (t: OAuthTokens) => void (this.saved = t);
  redirectToAuthorization = (url: URL) => void (this.url = url);
  saveCodeVerifier = (v: string) => void (this.verifier = v);
  codeVerifier = () => this.verifier;
}

test("an AI app connects, works with the person's access, and is disconnected in Settings", async ({ browser }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const serverUrl = `${APP_URL}/api/mcp`;
  const context = await browser.newContext();
  expect((await context.request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as: "member" } })).ok()).toBe(true);
  const page = await context.newPage();

  const app = new App();
  expect(await auth(app, { serverUrl })).toBe("REDIRECT");
  let answer: URL | undefined;
  await page.route(`${CALLBACK}*`, (route) => {
    answer = new URL(route.request().url());
    return route.fulfill({ contentType: "text/html", body: "<title>back</title>" });
  });
  await page.goto(app.url!.href);
  await expect(page.getByRole("heading", { name: "Connect E2E Assistant to Tasky?" })).toBeVisible();
  await expect(page.getByText("this computer")).toBeVisible();
  await expect(page.getByRole("radio", { name: /View and make changes/ })).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath("consent.png") });
  await page.getByRole("radio", { name: /View only/ }).check();
  await page.getByRole("button", { name: "Connect" }).click();
  await expect.poll(() => answer?.searchParams.get("code")).toBeTruthy();
  expect(answer!.searchParams.get("state")).toBe("e2e-state");
  await auth(app, { serverUrl, authorizationCode: answer!.searchParams.get("code")!, iss: answer!.searchParams.get("iss") ?? undefined });

  const client = new Client({ name: "e2e", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await client.connect(new StreamableHTTPClientTransport(new URL(serverUrl), { authProvider: app }));
  const names = (await client.listTools()).tools.map((t) => t.name);
  expect(names).toContain("list_tasks");
  expect(names).not.toContain("create_task"); // view only
  const tasks = await client.callTool({ name: "list_tasks", arguments: { workspace: "noor-studio" } });
  expect(tasks.isError).toBeFalsy();

  await page.goto(`${APP_URL}/noor-studio/settings/ai-apps`);
  await expect(page.getByText(/Can only view · this computer/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("ai-apps.png") });
  await page.getByRole("button", { name: /^Claude Code/ }).click();
  await expect(page.getByText(`claude mcp add --transport http tasky ${serverUrl}`)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("guide.png") });
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Disconnect E2E Assistant" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("No apps connected yet.")).toBeVisible();
  // The token hasn't expired, and no longer works.
  const res = await fetch(serverUrl, {
    method: "POST",
    headers: { authorization: `Bearer ${app.saved!.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  expect(res.status).toBe(401);
  await expect(client.callTool({ name: "list_workspaces", arguments: {} })).rejects.toThrow();
  await context.close();
});

test("the consent page can't be framed, and a link without a request says so", async ({ request, page }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  expect((await page.context().request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as: "guest" } })).ok()).toBe(true);
  const res = await page.goto(`${APP_URL}/oauth/consent?client_id=x&scope=tasky:write`);
  expect(res!.headers()["x-frame-options"]).toBe("DENY");
  await expect(page.getByText("This link doesn't work")).toBeVisible();
  // A guest has the tab too.
  await page.goto(`${APP_URL}/noor-studio/settings/ai-apps`);
  await expect(page.getByRole("heading", { name: "Connect an AI app" })).toBeVisible();
  expect((await request.get(`${APP_URL}/api/connected-apps`)).status()).toBe(401);
});
