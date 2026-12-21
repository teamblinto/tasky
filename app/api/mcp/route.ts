// The MCP endpoint AI apps connect to (server/mcp/http.ts, docs/mcp.md).
import { handleMcp } from "@/server/mcp/http";

export const POST = handleMcp;
export const GET = handleMcp;
export const DELETE = handleMcp;
export const OPTIONS = handleMcp;
