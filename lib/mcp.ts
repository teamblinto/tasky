// The MCP endpoint's fixed facts, shared by the server, the consent page and Settings.

export const MCP_PATH = "/api/mcp";
export const READ_SCOPE = "tasky:read";
export const WRITE_SCOPE = "tasky:write";

/** An AI app someone connected (Settings → AI apps). */
export type ConnectedApp = { clientId: string; name: string; host: string; canWrite: boolean; connectedAt: string };

/** "claude.ai", or what a sign-in that returns to the person's own computer is called. */
export function redirectHost(uri: string | undefined): string {
  try {
    const u = new URL(uri ?? "");
    if (u.protocol !== "https:" && u.protocol !== "http:") return `${u.protocol}//`;
    return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) ? "this computer" : u.host;
  } catch {
    return "unknown";
  }
}
