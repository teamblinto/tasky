// What the AI runner's routes (/api/runner/*) share: how a body is read, and
// how a call fails.
import type { z } from "zod";
import { logLine } from "./log.ts";
import { HttpError } from "./policy.ts";

/** The JSON body, checked. Throws 400 when it doesn't match or is over `max` bytes; it stops reading there. */
export async function readBody<S extends z.ZodType>(request: Request, max: number, schema: S): Promise<z.infer<S>> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early cancels the stream. (The DOM types don't know that a stream can be iterated.)
  for await (const chunk of (request.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > max) throw new HttpError(400, "invalid");
    chunks.push(chunk);
  }
  let json: unknown;
  try {
    json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    // Answered below: undefined doesn't match.
  }
  const body = schema.safeParse(json);
  if (!body.success) throw new HttpError(400, "invalid");
  return body.data;
}

/** The answer to a call that threw. `ids` go into the log line of an error nobody expected. */
export function failed(error: unknown, call: string, started: number, ids: Record<string, string> = {}): Response {
  if (error instanceof HttpError) return error.toResponse();
  // Never the message: a failed query's holds its parameters, the lease and the instructions or events among them.
  logLine({ level: "error", msg: `${call} failed`, ...ids, error: (error as Error)?.name ?? "Error", code: (error as { cause?: { code?: string } })?.cause?.code ?? null, ms: Date.now() - started });
  return Response.json({ error: "server_error" }, { status: 500 });
}
