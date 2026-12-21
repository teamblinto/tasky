// OAuth discovery for AI apps (RFC 9728, RFC 8414): the mcp() plugin answers
// the addresses that exist, and 404s the rest.
import { getAuth } from "@/server/auth";

export const GET = (request: Request) => getAuth().handler(request);
