// Spike S4 fixture (test builds only): the editor schema in a real DOM.
// tests/e2e/spikes/s4-roundtrip.spec.ts loads HTML through it and reads the
// editor's HTML back; it also mounts one <Editor> for the behaviour checks.
// The result note is in architecture.md §16.
import { S4Harness } from "./harness.testonly";

export default function Page() {
  return <S4Harness />;
}
