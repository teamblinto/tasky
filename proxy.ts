// A fresh CSP nonce for every page request (security.md §8.8; Next's CSP guide).
// Next reads it from the request's policy header and puts it on its own
// scripts; the same policy goes on the response. /api is left out: a proxy
// buffers request bodies (10 MB by default), which would cut 25 MB uploads,
// and server.ts gives API responses the policy without a nonce.
import { type NextRequest, NextResponse } from "next/server";
import { contentSecurityPolicy, cspHeaderName } from "@/server/headers";

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  const policy = contentSecurityPolicy(nonce);
  const name = cspHeaderName();
  const headers = new Headers(request.headers);
  headers.set(name, policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set(name, policy);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!api/|_next/static|_next/image|icon.svg|favicon.ico|assets/|sw.js|offline.html|manifest.webmanifest).*)",
      // Prefetches render nothing a nonce applies to.
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
