// Uploads from the browser (Phase 7): the raw bytes to
// POST /api/w/:ws/files (server/files.ts handleUpload), under a client-made
// id (R3, regenerated once on 409). Pending files (a comment's before it is
// sent, the Create task dialog's before the task exists) wait in UI state
// as File objects with a blob: thumbnail.
import { createId } from "@/lib/ids";
import { ATTACHMENT_LIMIT, type OwnerType } from "@/lib/files";

export type UploadTarget = { ownerType: OwnerType; ownerId: string; inline?: boolean };

/** What the views need: an upload (the file's id, or null when it was refused) and a detail re-read. */
export type FileDeps = {
  upload: (target: UploadTarget, body: Blob, name: string) => Promise<string | null>;
  reloadDetail: (taskId: string) => Promise<unknown>;
};

/** A file picked but not uploaded yet: `url` is a blob: URL of it, `thumb` the same for images. */
export type PendingFile = { id: string; name: string; size: number; type: string; file: File; url: string; thumb: string };

/** Picked or dropped files as pending files. Over the attachment limit they aren't taken (differences.md). */
export function pendingFiles(files: Iterable<File>): PendingFile[] {
  return [...files]
    .filter((file) => file.size <= ATTACHMENT_LIMIT)
    .map((file) => {
      const url = URL.createObjectURL(file);
      return { id: createId(), name: file.name, size: file.size, type: file.type, file, url, thumb: /^image\//.test(file.type) ? url : "" };
    });
}

export async function uploadFile(slug: string, tab: string, target: UploadTarget, body: Blob, name: string): Promise<string | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const id = createId();
    const q = new URLSearchParams({ ownerType: target.ownerType, ownerId: target.ownerId, id, name, ...(target.inline ? { inline: "1" } : {}) });
    try {
      const res = await fetch(`/api/w/${encodeURIComponent(slug)}/files?${q}`, { method: "POST", headers: { "x-tab-id": tab }, body });
      if (res.ok) return id;
      if (res.status !== 409) return null;
    } catch {
      return null;
    }
  }
  return null;
}
