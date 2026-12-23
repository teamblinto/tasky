"use client";
import { z } from "zod";

// zod probes `new Function("")` to decide whether to compile parsers; the
// CSP has no 'unsafe-eval', so every page load sent a violation report
// (security.md §8.8). Interpreted parsing is fast enough for our schemas.
z.config({ jitless: true });

/** Rendered once in the root layout so the setting runs before any parse. */
export function ZodConfig(): null {
  return null;
}
