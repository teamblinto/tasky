import type { NextConfig } from "next";

// Test-only routes (`*.testonly.ts(x)`) exist only in builds made with
// TASKY_TEST_BUILD=1. A normal build never sees the files, so those routes 404
// in production no matter what the runtime environment says. The flag also
// picks a separate build directory, so a test build can't be started by
// `pnpm start` by mistake.
const testBuild = process.env.TASKY_TEST_BUILD === "1";

const nextConfig: NextConfig = {
  distDir: testBuild ? ".next-test" : ".next",
  pageExtensions: testBuild ? ["testonly.tsx", "testonly.ts", "tsx", "ts"] : ["tsx", "ts"],
  // As in the prototype (next.config.mjs): it rendered without StrictMode, so
  // effects run once in dev, and without the dev badge.
  reactStrictMode: false,
  devIndicators: false,
  experimental: {
    agentFeedback: true,
  },
  // A new service worker must reach browsers at once, past any CDN in front.
  headers() {
    return Promise.resolve([
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }] },
      // The page that gives an app access is never framed, also while the CSP only reports; its address holds a signed request.
      { source: "/oauth/:path*", headers: [{ key: "X-Frame-Options", value: "DENY" }, { key: "Referrer-Policy", value: "same-origin" }] },
    ]);
  },
  // As in the prototype: browsers ask for /favicon.ico; the icon is app/icon.svg.
  redirects() {
    return Promise.resolve([{ source: "/favicon.ico", destination: "/icon.svg", permanent: false }]);
  },
};

export default nextConfig;
