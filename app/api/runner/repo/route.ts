// GET and POST /api/runner/repo: the AI runner reads which pull requests to
// look at, and reports what became of one or asks "may I merge?"
// (server/repo.ts). Its own token only, never a session, and no lease: a
// change outlives its run. No text is logged.
import { repoReport } from "@/lib/runner";
import { logLine } from "@/server/log";
import { listChanges, reportChange } from "@/server/repo";
import { requireRunner } from "@/server/runnerAuth";
import { failed, readBody } from "@/server/runnerRoute";

const MAX_BODY = 1024 * 1024;
const headers = { "cache-control": "private, no-store" };

export async function GET(request: Request): Promise<Response> {
  const started = Date.now();
  try {
    requireRunner(request);
    return Response.json(await listChanges(), { headers });
  } catch (error) {
    return failed(error, "repo list", started);
  }
}

export async function POST(request: Request): Promise<Response> {
  const started = Date.now();
  try {
    requireRunner(request);
    const report = await readBody(request, MAX_BODY, repoReport);
    const reply = await reportChange(report);
    logLine({ level: "info", msg: "change reported", run: report.runId, task: report.taskId, state: report.state, answer: reply.answer, ms: Date.now() - started });
    return Response.json(reply, { headers });
  } catch (error) {
    return failed(error, "repo report", started);
  }
}
