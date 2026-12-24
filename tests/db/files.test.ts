// Phase 7 A against real Postgres, the parity seed and an S3-compatible
// bucket (MinIO in dev and CI), through the real routes: SEC-19. A
// disallowed type is refused, an oversize upload is cut off with nothing
// stored, a guest without access gets 403, SVG and HTML are never served
// inline, and every response carries nosniff. Also the owner rules for
// pending owners, the logo and avatars (Phase 9 has no UI yet).
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { ATTACHMENT_LIMIT, INLINE_IMAGE_LIMIT } from "@/lib/files";
import type { DetailResult, TaskDetail } from "@/lib/taskDetail";
import type { Routed } from "@/server/events";
import { objectsOf } from "./bucketObjects";

const hasDb = !!process.env.DATABASE_URL;
const hasS3 = !!process.env.S3_ENDPOINT;
if (process.env.REQUIRE_DB === "1" && (!hasDb || !hasS3)) throw new Error("REQUIRE_DB=1 but DATABASE_URL or S3_ENDPOINT is not set");

const ORIGIN = "https://tasky.test";
Object.assign(process.env, {
  BETTER_AUTH_URL: ORIGIN,
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789abcdef",
  GOOGLE_CLIENT_ID: "fake",
  GOOGLE_CLIENT_SECRET: "fake",
});

const { getAuth } = await import("@/server/auth");
const { setPublisher } = await import("@/server/events");
const { fileKey, getObject, putObject } = await import("@/server/bucket");
const uploadRoute = await import("@/app/api/w/[ws]/files/route");
const downloadRoute = await import("@/app/api/files/[id]/route");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");
const detailRoute = await import("@/app/api/w/[ws]/tasks/[id]/route");

const SLUG = "noor-studio";
const db = () => getDb();
const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";
/** Website (shared with the guest) and Campaign (not shared). */
const DEV = "p8w4n1zr6t";
const TEMPLATES = "emf2k3pveu";

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const text = (s: string) => new TextEncoder().encode(s);

async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}
const params = <T>(p: T) => ({ params: Promise.resolve(p) });
const cookies: Record<string, string> = {};

// Unique per run: the bucket outlives the database rows between runs.
const RUN = Math.random().toString(36).slice(2, 6).padEnd(4, "0");
let n = 0;
const fid = () => `${RUN}${(n++).toString(36).padStart(6, "0")}`;

type Up = { ownerType?: string; ownerId?: string; id?: string; name?: string; inline?: boolean; origin?: string; length?: number };
/** An upload; `body` may be a stream (then `length` is the declared Content-Length). */
async function upload(who: string | null, body: Uint8Array | ReadableStream<Uint8Array>, o: Up = {}) {
  const id = o.id ?? fid();
  const q = new URLSearchParams({ ownerType: o.ownerType ?? "task", ownerId: o.ownerId ?? DEV, id, name: o.name ?? "file.png", ...(o.inline ? { inline: "1" } : {}) });
  const headers: Record<string, string> = { origin: o.origin ?? ORIGIN, "content-length": String(o.length ?? (body as Uint8Array).length) };
  if (who) headers.cookie = cookies[who];
  const res = await uploadRoute.POST(new Request(`${ORIGIN}/api/w/${SLUG}/files?${q}`, { method: "POST", headers, body, duplex: "half" } as RequestInit), params({ ws: SLUG }));
  return { id, res, body: (await res.json()) as { id?: string; error?: string } };
}
async function download(who: string | null, id: string, headers: Record<string, string> = {}) {
  return downloadRoute.GET(new Request(`${ORIGIN}/api/files/${id}`, { headers: { ...headers, ...(who ? { cookie: cookies[who] } : {}) } }), params({ id }));
}
async function call(who: string, name: string, body: unknown) {
  const res = await mutationRoute.POST(
    new Request(`${ORIGIN}/api/w/${SLUG}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookies[who] }, body: JSON.stringify(body) }),
    params({ ws: SLUG, name }),
  );
  return { status: res.status, body: (await res.json()) as { result?: DetailResult; error?: string } };
}
async function detail(who: string, id: string): Promise<TaskDetail | undefined> {
  const res = await detailRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/tasks/${id}`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG, id }));
  return ((await res.json()) as { detail?: TaskDetail }).detail;
}
const row = async (id: string) => (await db().select().from(schema.files).where(eq(schema.files.id, id)))[0];
/** Nothing stored: no row and no object. */
async function nothingStored(id: string) {
  expect(await row(id)).toBeUndefined();
  expect(await objectsOf(SEED_WORKSPACE_ID, id)).toEqual([]);
}
/** A stream of `total` bytes that starts like a PNG. */
function pngStream(total: number): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream({
    pull(ctl) {
      if (sent >= total) return ctl.close();
      const chunk = new Uint8Array(Math.min(64 * 1024, total - sent));
      if (sent === 0) chunk.set(PNG.subarray(0, 8));
      sent += chunk.length;
      ctl.enqueue(chunk);
    },
  });
}

describe.skipIf(!hasDb || !hasS3)("Phase 7: files (SEC-19)", () => {
  const events: Routed[] = [];

  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), SEED_WORKSPACE_ID);
    await insertRows(db(), seedToRows(seed).rows);
    for (const uid of [OWNER, MANAGER, MEMBER, GUEST]) cookies[uid] = await cookieFor(uid);
    events.length = 0;
  });
  afterAll(async () => {
    setPublisher(undefined);
    await closePool();
  });

  it("stores an allowed file and streams it back to someone who can open the task", async () => {
    const up = await upload(MEMBER, PNG, { name: "shot.png" });
    expect(up.res.status).toBe(200);
    expect(up.body).toEqual({ id: up.id });
    expect(await row(up.id)).toMatchObject({ workspaceId: SEED_WORKSPACE_ID, key: expect.stringMatching(new RegExp(`^ws/${SEED_WORKSPACE_ID}/${up.id}-[0-9a-z]{10}$`)), name: "shot.png", size: PNG.length, mime: "image/png", uploadedBy: MEMBER, ownerType: "task", ownerId: DEV, inline: false });
    // The task's history and its live event (ids only, to the project).
    const [line] = await db().select().from(schema.activity).where(and(eq(schema.activity.taskId, DEV), eq(schema.activity.type, "attach")));
    expect(line).toMatchObject({ actorId: MEMBER, to: "shot.png" });
    expect(events).toEqual([{ event: { type: "file", id: DEV, op: "new" }, to: { places: [{ type: "project", id: expect.any(String) }] } }]);

    const res = await download(GUEST, up.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-disposition")).toBe(`inline; filename="shot.png"; filename*=UTF-8''shot.png`);
    expect(res.headers.get("cache-control")).toMatch(/^private/);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    // Revalidation: same ETag, 304, still checked against the policy first.
    const again = await download(GUEST, up.id, { "if-none-match": res.headers.get("etag")! });
    expect(again.status).toBe(304);
  });

  describe("type allowlist (magic bytes, not the name or the browser's type)", () => {
    it.each([
      ["an SVG", text(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`), "pic.png"],
      ["HTML", text("<!doctype html><script>alert(1)</script>"), "notes.txt"],
      ["HTML after a BOM and spaces", text("﻿  \n<html><body>x</body></html>"), "notes.txt"],
      ["a Windows executable", Uint8Array.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]), "setup.pdf"],
      ["a legacy Office file (macros)", Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]), "budget.xls"],
      ["PNG bytes named .svg", PNG, "logo.svg"],
      ["a zip named .docm (macros)", Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]), "report.docm"],
      ["a PDF into a description (images only)", text("%PDF-1.7\n"), "a.pdf", "taskdesc"],
    ])("refuses %s, storing nothing", async (_label, bytes, name, ownerType = "task") => {
      const up = await upload(OWNER, bytes, { name, ownerType });
      expect(up.res.status).toBe(415);
      expect(up.res.headers.get("x-content-type-options")).toBe("nosniff");
      await nothingStored(up.id);
    });
    it("takes a PDF, a zip (docx) and plain text as attachments", async () => {
      for (const [bytes, name, mime] of [
        [text("%PDF-1.7\n%âãÏÓ\n"), "spec.pdf", "application/pdf"],
        [Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0]), "brief.docx", "application/zip"],
        [text("name,total\nA,1\n"), "export.csv", "text/plain"],
      ] as const) {
        const up = await upload(OWNER, bytes, { name });
        expect(up.res.status, name).toBe(200);
        expect((await row(up.id)).mime).toBe(mime);
      }
    });
  });

  describe("size limits", () => {
    it("refuses a declared size over the limit before reading anything", async () => {
      const up = await upload(OWNER, pngStream(16), { length: ATTACHMENT_LIMIT + 1 });
      expect(up.res.status).toBe(413);
      await nothingStored(up.id);
    });
    it("cuts off a body that runs past its limit, storing nothing", async () => {
      // An inline image declared at the 1 MiB limit that keeps sending.
      const up = await upload(OWNER, pngStream(INLINE_IMAGE_LIMIT * 2), { ownerType: "comment", ownerId: "comment-omar-1", inline: true, length: INLINE_IMAGE_LIMIT });
      expect(up.res.status).toBe(413);
      await nothingStored(up.id);
    });
    it("needs a Content-Length", async () => {
      const id = fid();
      const q = new URLSearchParams({ ownerType: "task", ownerId: DEV, id, name: "a.png" });
      const res = await uploadRoute.POST(
        new Request(`${ORIGIN}/api/w/${SLUG}/files?${q}`, { method: "POST", headers: { origin: ORIGIN, cookie: cookies[OWNER] }, body: pngStream(100), duplex: "half" } as RequestInit),
        params({ ws: SLUG }),
      );
      expect(res.status).toBe(411);
      await nothingStored(id);
    });
  });

  describe("access", () => {
    it("a guest without access gets 403 on the file and can't upload to the task", async () => {
      const up = await upload(OWNER, PNG, { ownerId: TEMPLATES });
      expect(up.res.status).toBe(200);
      const res = await download(GUEST, up.id);
      expect(res.status).toBe(403);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect((await download(MEMBER, up.id)).status).toBe(200);
      const denied = await upload(GUEST, PNG, { ownerId: TEMPLATES });
      expect(denied.res.status).toBe(403);
      await nothingStored(denied.id);
    });
    it("checks the policy on every request: unsharing the project closes the file", async () => {
      const up = await upload(OWNER, PNG);
      expect((await download(GUEST, up.id)).status).toBe(200);
      await db().delete(schema.placeAccess).where(and(eq(schema.placeAccess.workspaceId, SEED_WORKSPACE_ID), eq(schema.placeAccess.userId, GUEST)));
      expect((await download(GUEST, up.id)).status).toBe(403);
    });
    it("a removed file, a missing one and one of a deleted task are 404; no session is 401", async () => {
      const up = await upload(OWNER, PNG);
      expect((await download(null, up.id)).status).toBe(401);
      expect((await download(OWNER, "nosuchfile")).status).toBe(404);
      await db().update(schema.tasks).set({ deletedAt: new Date() }).where(eq(schema.tasks.id, DEV));
      expect((await download(OWNER, up.id)).status).toBe(404);
      await db().update(schema.tasks).set({ deletedAt: null }).where(eq(schema.tasks.id, DEV));
      await db().update(schema.files).set({ deletedAt: new Date() }).where(eq(schema.files.id, up.id));
      expect((await download(OWNER, up.id)).status).toBe(404);
    });
    it("refuses a foreign Origin, no session and a bad id", async () => {
      expect((await upload(OWNER, PNG, { origin: "https://evil.test" })).res.status).toBe(403);
      expect((await upload(null, PNG)).res.status).toBe(401);
      expect((await upload(OWNER, PNG, { id: "Not-An-Id" })).res.status).toBe(400);
      expect((await upload(OWNER, PNG, { ownerType: "project" })).res.status).toBe(400);
    });
    it("two uploads at once under one id: one is saved, with its own bytes", async () => {
      const id = fid();
      let arrived = 0;
      let go = () => {};
      const both = new Promise<void>((resolve) => (go = resolve));
      /** A body that waits until both uploads are past the id check. */
      const body = (bytes: Uint8Array) =>
        new ReadableStream<Uint8Array>(
          {
            async pull(ctl) {
              if (++arrived === 2) go();
              await both;
              ctl.enqueue(bytes);
              ctl.close();
            },
          },
          { highWaterMark: 0 },
        );
      const sent = [text("the first one"), text("and the second, which is longer")];
      const ups = await Promise.all(sent.map((bytes) => upload(OWNER, body(bytes), { id, name: "a.txt", length: bytes.length })));
      expect(ups.map((x) => x.res.status).sort()).toEqual([200, 409]);
      const winner = sent[ups.findIndex((x) => x.res.status === 200)];
      expect((await row(id)).size).toBe(winner.length);
      const res = await download(OWNER, id);
      expect(res.status).toBe(200);
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(winner);
      // The other attempt took only its own object with it.
      expect(await objectsOf(SEED_WORKSPACE_ID, id)).toEqual([(await row(id)).key]);
    });

    it("an id in use is a 409 (R3)", async () => {
      const up = await upload(OWNER, PNG);
      expect((await upload(OWNER, PNG, { id: up.id })).res.status).toBe(409);
    });
    it("a comment's files: its author adds them; a comment not yet written is the uploader's alone", async () => {
      // comment-omar-1 is Omar's: Amina can read it but not add to it.
      expect((await upload(MANAGER, PNG, { ownerType: "comment", ownerId: "comment-omar-1", inline: true })).res.status).toBe(403);
      const mine = await upload(OWNER, PNG, { ownerType: "comment", ownerId: "comment-omar-1", inline: true });
      expect(mine.res.status).toBe(200);
      expect((await download(GUEST, mine.id)).status).toBe(200);
      // A comment being written (R3 client id): nobody else reads it until it exists.
      const pending = await upload(MEMBER, PNG, { ownerType: "comment", ownerId: "zcpending01" });
      expect(pending.res.status).toBe(200);
      expect((await download(MEMBER, pending.id)).status).toBe(200);
      expect((await download(OWNER, pending.id)).status).toBe(403);
      expect(events).toHaveLength(0);
    });
    it("the logo is the owner's to change and every member's to see; an avatar is its person's", async () => {
      const logo = await upload(OWNER, PNG, { ownerType: "logo", ownerId: SEED_WORKSPACE_ID });
      expect(logo.res.status).toBe(200);
      expect((await download(GUEST, logo.id)).status).toBe(200);
      expect((await upload(MANAGER, PNG, { ownerType: "logo", ownerId: SEED_WORKSPACE_ID })).res.status).toBe(403);
      expect((await upload(OWNER, PNG, { ownerType: "logo", ownerId: "otherwsid1" })).res.status).toBe(404);
      const avatar = await upload(MEMBER, PNG, { ownerType: "avatar", ownerId: MEMBER });
      expect(avatar.res.status).toBe(200);
      expect((await download(GUEST, avatar.id)).status).toBe(200);
      expect((await upload(MEMBER, PNG, { ownerType: "avatar", ownerId: OWNER })).res.status).toBe(403);
      expect((await upload(MEMBER, text("plain text"), { ownerType: "avatar", ownerId: MEMBER, name: "me.txt" })).res.status).toBe(415);
    });
  });

  describe("serving", () => {
    /** A file stored with a type the upload never accepts (an old or hand-made row). */
    async function stored(mime: string, name: string, bytes: Uint8Array) {
      const id = fid();
      const key = fileKey(SEED_WORKSPACE_ID, id);
      await putObject(key, bytes, bytes.length, mime);
      await db().insert(schema.files).values({ id, workspaceId: SEED_WORKSPACE_ID, key, name, size: bytes.length, mime, uploadedBy: OWNER, ownerType: "task", ownerId: DEV });
      return id;
    }
    it("never serves SVG or HTML inline, nor as their own type", async () => {
      for (const [mime, name] of [["image/svg+xml", "x.svg"], ["text/html", "x.html"]]) {
        const res = await download(OWNER, await stored(mime, name, text("<svg onload=alert(1)>")));
        expect(res.status).toBe(200);
        expect(res.headers.get("content-disposition")).toMatch(/^attachment;/);
        expect(res.headers.get("content-type")).toBe("application/octet-stream");
        expect(res.headers.get("content-security-policy")).toMatch(/sandbox/);
      }
    });
    it("only png, jpeg, gif and webp are inline; the rest download", async () => {
      const pdf = await upload(OWNER, text("%PDF-1.4\n"), { name: "a b “c”.pdf" });
      const res = await download(OWNER, pdf.id);
      expect(res.headers.get("content-type")).toBe("application/pdf");
      expect(res.headers.get("content-disposition")).toBe(`attachment; filename="a b _c_.pdf"; filename*=UTF-8''a%20b%20%E2%80%9Cc%E2%80%9D.pdf`);
    });
    it("every response has nosniff", async () => {
      const up = await upload(OWNER, PNG);
      const responses = [
        up.res,
        (await upload(OWNER, text("<svg/>"))).res,
        (await upload(GUEST, PNG, { ownerId: TEMPLATES })).res,
        await download(OWNER, up.id),
        await download(null, up.id),
        await download(OWNER, "nosuchfile"),
        await download(OWNER, up.id, { "if-none-match": (await download(OWNER, up.id)).headers.get("etag")! }),
      ];
      for (const res of responses) expect(res.headers.get("x-content-type-options"), String(res.status)).toBe("nosniff");
    });
  });

  describe("attachments (Phase 7 B)", () => {
    it("the task's attachments are in its detail, metadata only, oldest first", async () => {
      const a = await upload(MEMBER, PNG, { name: "one.png" });
      const b = await upload(OWNER, text("%PDF-1.4\n"), { name: "two.pdf" });
      // An image inside the description isn't an attachment.
      await upload(OWNER, PNG, { ownerType: "taskdesc", name: "inline.png" });
      const d = await detail(GUEST, DEV);
      expect(d?.attachments).toEqual([
        { id: a.id, name: "one.png", size: PNG.length, type: "image/png", addedBy: MEMBER, addedOn: expect.any(Number) },
        { id: b.id, name: "two.pdf", size: 9, type: "application/pdf", addedBy: OWNER, addedOn: expect.any(Number) },
      ]);
      expect(Object.keys(d!.attachments[0]).sort()).toEqual(["addedBy", "addedOn", "id", "name", "size", "type"]);
      expect(d?.activity.filter((x) => x.type === "attach").map((x) => x.to)).toEqual(["one.png", "two.pdf"]);
    });

    it("remove is soft, in a batch, by anyone who can edit the task; restore brings it back (Undo is Phase 13)", async () => {
      const a = await upload(OWNER, PNG, { ownerId: TEMPLATES });
      // The guest can't open Campaign: as if it didn't exist.
      expect([403, 404]).toContain((await call(GUEST, "file.remove", { id: a.id })).status);
      events.length = 0;
      const removed = await call(MEMBER, "file.remove", { id: a.id });
      expect(removed.status).toBe(200);
      const batch = removed.body.result!.batch!;
      expect(removed.body.result?.detail?.attachments).toEqual([]);
      expect(await row(a.id)).toMatchObject({ deletedBatch: batch, deletedAt: expect.any(Date) });
      expect(events.map((e) => e.event)).toEqual([{ type: "file", id: TEMPLATES, op: "del" }]);
      expect((await download(OWNER, a.id)).status).toBe(404);
      // The object stays until the owner is purged.
      expect(await getObject((await row(a.id)).key)).not.toBeNull();
      expect((await call(MEMBER, "file.remove", { id: a.id })).status).toBe(404);

      const back = await call(OWNER, "file.restore", { batch });
      expect(back.status).toBe(200);
      expect(back.body.result?.detail?.attachments.map((f) => f.id)).toEqual([a.id]);
      expect((await download(OWNER, a.id)).status).toBe(200);
      expect((await call(OWNER, "file.restore", { batch })).status).toBe(404);
    });

    it("a comment's files: uploaded under its id first, then sent with it (files only is allowed)", async () => {
      const cid = "zcfiles001";
      expect((await call(MEMBER, "comment.create", { id: cid, taskId: DEV, html: "" })).status).toBe(400);
      const f = await upload(MEMBER, text("%PDF-1.4\n"), { ownerType: "comment", ownerId: cid, name: "brief.pdf" });
      const img = await upload(MEMBER, PNG, { ownerType: "comment", ownerId: cid, name: "shot.png" });
      const notes = await db().select().from(schema.notifications).where(eq(schema.notifications.workspaceId, SEED_WORKSPACE_ID));
      const res = await call(MEMBER, "comment.create", { id: cid, taskId: DEV, html: "" });
      expect(res.status).toBe(200);
      const c = res.body.result?.detail?.comments.find((x) => x.id === cid);
      expect(c?.html).toBe("");
      expect(c?.files.map((x) => [x.id, x.name, x.type])).toEqual([
        [f.id, "brief.pdf", "application/pdf"],
        [img.id, "shot.png", "image/png"],
      ]);
      // Now anyone who can open the task reads them.
      expect((await download(GUEST, img.id)).status).toBe(200);
      // The task's people hear "Attached 2 files" (TM:1398-1405).
      const after = await db().select().from(schema.notifications).where(eq(schema.notifications.workspaceId, SEED_WORKSPACE_ID));
      const fresh = after.filter((x) => !notes.some((y) => y.id === x.id));
      expect(fresh.length).toBeGreaterThan(0);
      expect(JSON.stringify(fresh.map((x) => x.parts))).toContain("Attached 2 files");
    });

    it("someone else's files under a comment id don't make an empty comment sendable", async () => {
      const cid = "zcfiles002";
      expect((await upload(OWNER, PNG, { ownerType: "comment", ownerId: cid })).res.status).toBe(200);
      expect((await call(MEMBER, "comment.create", { id: cid, taskId: DEV, html: "" })).status).toBe(400);
    });
  });

  describe("images in text (Phase 7 C, R7)", () => {
    const DATA = `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`;
    it("no data: or web image is stored by a comment, an edit or a description; our own images stay", async () => {
      const img = await upload(MEMBER, PNG, { ownerType: "comment", ownerId: "zcinline01", inline: true, name: "shot.png" });
      const html = `<p>a<img src="${DATA}"><img src="https://tracker.test/p.gif"><img src="/api/files/${img.id}" alt="shot"></p>`;
      expect((await call(MEMBER, "comment.create", { id: "zcinline01", taskId: DEV, html })).status).toBe(200);
      const [c] = await db().select().from(schema.comments).where(eq(schema.comments.id, "zcinline01"));
      expect(c.html).toBe(`<p>a<img src="/api/files/${img.id}" alt="shot" /></p>`);
      // An inline image isn't one of the comment's attachments, and reads like the comment.
      expect((await detail(GUEST, DEV))?.comments.find((x) => x.id === "zcinline01")?.files).toEqual([]);
      expect((await download(GUEST, img.id)).status).toBe(200);

      expect((await call(MEMBER, "comment.edit", { id: "zcinline01", html: `<p>b<img src="${DATA}"></p>` })).status).toBe(200);
      const [edited] = await db().select().from(schema.comments).where(eq(schema.comments.id, "zcinline01"));
      expect(edited.html).toBe("<p>b</p>");

      // The description is collaborative since Phase 8 (no data: URL in any Y.Doc: tests/e2e/collab); the Blocked reason still goes through task.setText.
      await call(OWNER, "task.update", { id: DEV, patch: { status: "blocked" } });
      expect((await call(OWNER, "task.setText", { id: DEV, field: "blockNote", html: `<p>d<img src="${DATA}"></p>` })).status).toBe(200);
      const [t] = await db().select({ blockNoteHtml: schema.tasks.blockNoteHtml }).from(schema.tasks).where(eq(schema.tasks.id, DEV));
      expect(t.blockNoteHtml).not.toMatch(/data:/);
    });
  });

  describe("pictures of a duplicated task (task.duplicate)", () => {
    const tag = (id: string) => `<img src="/api/files/${id}" alt="shot" />`;
    const describeTask = (html: string) => db().update(schema.tasks).set({ descHtml: html, descYdoc: null }).where(eq(schema.tasks.id, DEV));
    const picture = async () => (await upload(MEMBER, PNG, { ownerType: "taskdesc", inline: true, name: "shot.png" })).id;
    const descOf = async (id: string) => (await db().select({ html: schema.tasks.descHtml }).from(schema.tasks).where(eq(schema.tasks.id, id)))[0]?.html;
    const shown = (html: string) => [...html.matchAll(/\/api\/files\/([a-z0-9]{10})/g)].map((m) => m[1]);
    const duplicate = async (who = OWNER) => {
      const newId = fid();
      return { newId, ...(await call(who, "task.duplicate", { id: DEV, newId })) };
    };
    /** Deletes a task and its Trash entry for good, as Settings → Trash does. */
    const purge = async (id: string) => {
      expect((await call(OWNER, "task.delete", { id })).status).toBe(200);
      const [entry] = await db().select().from(schema.trash).where(eq(schema.trash.rootId, id));
      expect((await call(OWNER, "trash.delete", { id: entry.id })).status).toBe(200);
    };

    it("each task has its own: they load after the other is deleted for good", async () => {
      const id = await picture();
      // Shown twice, copied once.
      await describeTask(`<p>a${tag(id)}b${tag(id)}</p>`);
      const [one, two] = [await duplicate(), await duplicate()];
      expect([one.status, two.status]).toEqual([200, 200]);
      const [mine, same] = shown((await descOf(one.newId))!);
      expect(same).toBe(mine);
      expect(mine).not.toBe(id);
      expect(await descOf(one.newId)).toBe(`<p>a${tag(mine)}b${tag(mine)}</p>`);
      expect(await row(mine)).toMatchObject({ ownerType: "taskdesc", ownerId: one.newId, inline: true, uploadedBy: MEMBER, name: "shot.png", size: PNG.length, mime: "image/png" });
      expect(shown((await descOf(DEV))!)).toEqual([id, id]);

      await purge(two.newId);
      expect((await download(GUEST, id)).status).toBe(200);
      await purge(DEV);
      expect((await download(GUEST, id)).status).toBe(404);
      const res = await download(GUEST, mine);
      expect(res.status).toBe(200);
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    });

    it("a picture of a task in another project keeps its address, so the copy opens it to nobody new", async () => {
      const { id } = await upload(OWNER, PNG, { ownerType: "taskdesc", ownerId: TEMPLATES, inline: true });
      await describeTask(`<p>${tag(id)}</p>`);
      const { newId, status } = await duplicate();
      expect(status).toBe(200);
      expect(await descOf(newId)).toBe(`<p>${tag(id)}</p>`);
      expect((await download(GUEST, id)).status).toBe(403);
    });

    it("a copy that fails makes no task and leaves nothing in the bucket", async () => {
      await describeTask(`<p>${tag(await picture())}${tag(await picture())}</p>`);
      const before = await objectsOf(SEED_WORKSPACE_ID, "");
      // The first picture is stored; the bucket can't be reached for the second.
      const real = globalThis.fetch;
      let puts = 0;
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => (input instanceof Request && input.method === "PUT" && ++puts === 2 ? Promise.reject(new TypeError("fetch failed")) : real(input, init)));
      const { newId, status, body } = await duplicate().finally(() => spy.mockRestore());
      expect(puts).toBe(2);
      expect([status, body.error]).toEqual([503, "storage_unavailable"]);
      expect(await descOf(newId)).toBeUndefined();
      expect(await db().select().from(schema.files).where(eq(schema.files.ownerId, newId))).toEqual([]);
      expect(await objectsOf(SEED_WORKSPACE_ID, "")).toEqual(before);
    });
  });
});
