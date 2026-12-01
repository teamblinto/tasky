// Spike S7 fixture (test builds only). Under Next 16.4.6: manual
// history.pushState / replaceState keeps usePathname in sync, and the
// Navigation API traverse veto behaves as in the prototype
// (TaskyDemo.jsx:199-252, 327-348). tests/e2e/spikes/s7-history.spec.ts
// drives it; the result note is in architecture.md §16.
import { S7Harness } from "./harness.testonly";

export default function Page() {
  return <S7Harness />;
}
