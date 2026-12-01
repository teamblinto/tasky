// Better Auth's endpoints (architecture.md §8). Resolved per request so a
// build without auth env vars still compiles.
import { getAuth } from "@/server/auth";

export const GET = (request: Request) => getAuth().handler(request);
export const POST = (request: Request) => getAuth().handler(request);
