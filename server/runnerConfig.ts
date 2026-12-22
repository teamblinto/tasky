// Whether this server has an AI runner (docs/ai-workflow-implementation-plan.md).
// Imports nothing, so anything may import it without a cycle.

/** True when RUNNER_TOKEN_HASH holds at least one SHA-256 hash in hex (two, comma-separated, while rotating). */
export function runnerConfigured(): boolean {
  return (process.env.RUNNER_TOKEN_HASH ?? "").split(",").some((h) => /^[0-9a-f]{64}$/i.test(h.trim()));
}
