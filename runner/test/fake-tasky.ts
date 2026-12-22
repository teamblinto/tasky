// A stand-in for Tasky: a real HTTP server that keeps what it got.
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

export type Call = { method: string; url: string; headers: IncomingHttpHeaders; body: Buffer };
export type Answer = { status?: number; json?: unknown; bytes?: Uint8Array; headers?: Record<string, string> };

export async function fakeTasky(answer: (call: Call) => Answer | Promise<Answer>) {
  const calls: Call[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const call = { method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks) };
    calls.push(call);
    const { status = 200, json, bytes, headers } = await answer(call);
    res.writeHead(status, { "content-type": bytes ? "application/octet-stream" : "application/json", ...headers });
    res.end(bytes ?? JSON.stringify(json ?? {}));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    close: () => new Promise<void>((done) => void (server.closeAllConnections(), server.close(() => done()))),
  };
}
