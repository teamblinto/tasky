// GET /api/runner/runs/:id/task: what the AI runner tells Claude about a run's
// task, as plain text (server/runs.ts). Its own token and the run's lease
// token only, never a session. No text is logged.
import { failed } from "@/server/runnerRoute";
import { loadTaskForRun, runForLease } from "@/server/runs";

export async function GET(request: Request, ctx: RouteContext<"/api/runner/runs/[id]/task">): Promise<Response> {
  const started = Date.now();
  const { id } = await ctx.params;
  try {
    await runForLease(request, id);
    return Response.json(await loadTaskForRun(id), { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return failed(error, "run task", started, { run: id });
  }
}
