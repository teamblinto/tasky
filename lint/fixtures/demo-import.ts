// Must fail no-restricted-imports (SEC-27): demo code and prototype modules.
import { DemoStore } from "../../vendor/tasky-app/src/demo/DemoStore.js";
import { createDemoState } from "@/demo/mockData";
import { todayIso } from "@prototype/lib/dates";
export { DemoStore, createDemoState, todayIso };
