// Parity fixture (test builds only): the shared primitives on one page, for
// the keyboard behaviour scripts (tests/e2e/parity/behaviour.spec.ts). The
// sortable rows use the sidebar project row's markup (data-sort-id, a
// data-sort-handle button with aria-keyshortcuts), so the same script runs
// here and on the prototype's sidebar projects. Phase 3 moves the script to
// the real sidebar.
import { PrimitivesHarness } from "./harness.testonly";

export default function Page() {
  return <PrimitivesHarness />;
}
