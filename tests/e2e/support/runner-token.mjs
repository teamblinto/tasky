// The E2E AI runner's token: a fixed test value, not a secret. Only the hash of
// it that tests/e2e/support/app-server.mjs gives its test server accepts it.
export const RUNNER_TOKEN = `tskr_${"e2e-runner-only-not-a-secret".padEnd(43, "0")}`;
