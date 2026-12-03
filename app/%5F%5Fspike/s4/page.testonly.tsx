// Spike S4 fixture (test builds only): the editor schema in a real DOM.
// tests/e2e/spikes/s4-roundtrip.spec.ts loads HTML through it and reads the
// editor's HTML back; it also mounts one <Editor> for the behaviour checks.
// The result note is in architecture.md §16.
import { connection } from "next/server";
import { S4Harness } from "./harness.testonly";

export default async function Page() {
  // Rendered per request: the CSP nonce only reaches dynamically rendered pages (security.md §8.8).
  await connection();
  return <S4Harness />;
}
