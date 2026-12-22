// What Tasky and the AI runner share. It may import zod only, because the runner's type check reads it.

export const RUN_STATES = ["awaiting_start", "queued", "running", "awaiting_input", "awaiting_approval", "succeeded", "failed", "canceled"] as const;
export type RunState = (typeof RUN_STATES)[number];

/** `percent` is 0-100, `resetsAt` an ISO time. */
export type UsageWindow = { window: string; percent: number | null; resetsAt: string | null };
