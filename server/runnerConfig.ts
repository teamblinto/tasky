// Whether this server has an AI runner (docs/ai-workflow-implementation-plan.md).
// Imports nothing, so anything may import it without a cycle.

/** The SHA-256 hashes in hex that RUNNER_TOKEN_HASH holds (two, comma-separated, while rotating). Other values are ignored. */
export function runnerHashes(): string[] {
  return (process.env.RUNNER_TOKEN_HASH ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter((h) => /^[0-9a-f]{64}$/i.test(h));
}

/** True when the runner is on: at least one hash is set. */
export function runnerConfigured(): boolean {
  return runnerHashes().length > 0;
}
