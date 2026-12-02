# Prompt: Implement Phase 7 (Files) of Tasky v2

You are a senior full-stack engineer in `D:\Blinto\tasky\tasky`. Phases 1–6 are merged on `main`. Your job is **Phase 7**: task and comment attachments, and inline images in the local editors. Every file lives in a private bucket, goes in and out through the server, and is checked against policy on every request.

Out of scope:
- Collaborative docs (Phase 8). Make the image-insert path work for the local `<Editor>` now; Phase 8 reuses it.
- The logo and avatar UI (Phase 9). Allow `ownerType = logo | avatar` in the upload policy and leave a test; there is no UI yet.
- Undo toasts (Phase 13). "Remove" is a soft delete; the undo is Phase 13's. Record it in `differences.md`.

## 1. Read first

1. `docs/implementation-plan.md` **§4 Phase 7 (your spec)**, R3, R7, owner decision **O10** (no answer yet: use 25 MB per attachment and 1 MiB per inline image).
2. `docs/architecture.md` **§9 (your design)**, §11 (R2 bucket), §13 (`aws4fetch`).
3. `docs/security.md` **§8.7 (uploads)**, §8.8 (CSP `img-src 'self'`), §5 (rows for files), and the §10 "Files" item (SEC-19).
4. `docs/feature-inventory.md` A **§2.10, §3.7, §3.8**.
5. The prototype's `TaskAttachments`, `CommentAttachments`, `lib/attachments.js` and `readInlineImage` (in RTB), at `D:\Blinto\tasky\tasky-app` @ `07e43a7`. **Read-only.**

**Reuse; don't rebuild:**
- `db/schema.ts` `files` (already has `key`, `owner_type`, `owner_id`, `deleted_at`/`deleted_batch`). Key format: `ws/<workspaceId>/<fileId>`. IDs follow R3: the client generates them, the server validates.
- `server/policy.ts` (`canAccessProject`, `canComment`) and `server/taskDetail.ts`. The owner's access rule decides file access. Don't write a second rule.
- `server/mutation.ts` for the file-row writes (remove/restore), and `server/events.ts` routing. Uploads and downloads are their own route handlers, because they carry raw bodies.
- `ui/tasks/TaskAttachments.tsx`, `ui/tasks/CommentAttachments.tsx` (markup already ported, data empty), `ui/ImageLightbox.tsx`.
- `ui/editor/behavior.ts:261`: the marked shortcut that keeps images as `data:` URLs. Replace it. This is the R7 fix.
- `db/seed/mapping.ts` `scanDataImages`: Phase 1 only reports seed images. Seed attachments aren't imported at all.
- `.env.example` already names `S3_ENDPOINT`, `S3_BUCKET`, `S3_KEY`, `S3_SECRET`.

## 2. Gate: a bucket for dev and CI

No bucket is provisioned (owner step, `docs/deploy.md`). Add an S3-compatible container (MinIO) to `docker-compose.yml` and the CI services, with a private bucket created at startup. Code talks to it only through `S3_*` and `aws4fetch`, so R2 works unchanged. No cloud resources, no secrets in the repo.

## 3. Work packages (in order; each ends with its check green)

**A. Storage + routes.**
- `server/files.ts`: a thin `aws4fetch` client (put, get stream, delete).
- `POST /api/w/:ws/files?ownerType=&ownerId=&id=`:
  - Origin check, membership, and the policy that the user can **edit** the owner.
  - Stream the raw body to the server-chosen key while checking magic bytes against the allowlist and enforcing the size limit. Abort and store nothing on failure.
  - Insert the `files` row and emit a routed event.
- `GET /api/files/:id`:
  - The policy runs on every request; a missing or forbidden file returns 404/403.
  - Stream the object with `nosniff`, `Cache-Control: private`, and `Content-Disposition: attachment`. Only png, jpeg, gif and webp are served inline. SVG and HTML are never served inline.

*Check:* DB/integration tests for SEC-19: a disallowed type is refused, an oversize upload is cut off with nothing stored, a guest without access gets 403, an SVG is never inline, and every response has `nosniff`.

**B. Attachments.** Remove and restore mutations (soft delete with a batch). Attachments in the snapshot or the detail read: metadata only, scoped to the owner. Wire `TaskAttachments` (task detail and the Create task dialog; draft tasks upload once the task is created, per `differences.md` #19) and `CommentAttachments`. Opening an image shows the lightbox; any other type downloads.

**C. Inline images (R7).** Port `readInlineImage` verbatim (≤1200 px, PNG→JPEG at 400 KB, JPEG 0.85, 1 MiB cap) producing a Blob. Paste, drop and pick upload with `ownerType = comment | taskdesc`, then insert `image {src: "/api/files/<id>"}`. Pasted `data:` images upload the same way; remote `https:` images are dropped. The server sanitiser drops any other `src`. *Check:* a unit test that no `data:` URL survives save.

**D. Seed import.** `db:seed` uploads the seed's data-URL images and attachments to the bucket as `files` rows (same IDs where the seed has them), rewrites the HTML `src`, and keeps the round-trip test green under its documented mapping. Without `S3_*` it falls back to Phase 1's skip report.

**E. Parity.** `captures.ts` rows (`phase: 7`) × 4 roles × 3 viewports, for:
- attachment lists on a task and on a comment
- the lightbox open
- an image inside a comment

Behaviour scripts on both apps: attach, open and remove. Leave undo for Phase 13. Two-browser check (new app only): an attachment added in one browser shows in the other in < 1 s.

Then update `differences.md`: drop the attach part of #26, and add entries for remove-without-undo and any security-driven change (for example, the 1 MB localStorage limit becoming 25 MB).

## 4. Rules

- Dependencies: only `aws4fetch` (exact pin). No AWS SDK, no presigned URLs, no `multer`/`busboy`: stream the raw body.
- Never log file names, keys or bytes beyond the file ID and size.
- Conflicts: `security.md` beats other docs. List them in the report; don't edit docs to fit the code.
- Branch `phase-7-files`, one commit per package. Don't push or open a PR unless asked.

## 5. Done when

- [ ] SEC-19 passes, every item.
- [ ] No `data:` image is stored anywhere new (test).
- [ ] The Phase 7 `captures.ts` rows and behaviour scripts are green against the prototype (pixel compares in CI), and the two-browser check is green.
- [ ] The seed round-trip is still lossless under the updated mapping.
- [ ] `pnpm typecheck`, `lint`, `test`, `build` and `test:e2e` are green locally and in CI with MinIO.

## 6. Report (your last message)

1. What you built, per package, with file paths, and the type allowlist and limits you enforced.
2. The commands you ran for each done item, with their real output. Don't claim a check you didn't run.
3. `differences.md` changes and doc conflicts.
4. Owner actions: the R2 bucket with versioning, `S3_*` secrets, and O10 sign-off on the limits.
5. What you skipped, and why.
