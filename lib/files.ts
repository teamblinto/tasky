// Files (Phase 7, architecture.md §9, security.md §8.7): the limits, the
// type allowlist checked against magic bytes, and the display helpers of the
// prototype's lib/attachments.js. Pure: the server's upload route and the
// client both use it.

export const OWNER_TYPES = ["task", "comment", "note", "taskdesc", "logo", "avatar", "teamphoto"] as const;
export type OwnerType = (typeof OWNER_TYPES)[number];

const MiB = 1024 * 1024;
/** O10 (owner sign-off pending): 25 MB per attachment. */
export const ATTACHMENT_LIMIT = 25 * MiB;
/** O10: 1 MiB per editor image (the prototype's ATTACHMENT_INLINE_LIMIT, attachments.js:8). */
export const INLINE_IMAGE_LIMIT = MiB;
/** security.md §8.7: 2 MB for avatars, the logo and team photos. */
export const PICTURE_LIMIT = 2 * MiB;

/** Shown inline (`<img>`, the lightbox); every other type downloads. */
export const INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Owners whose files are pictures in text or profiles: images only, and the smaller limit. */
const PICTURE_OWNERS = new Set<OwnerType>(["note", "taskdesc", "logo", "avatar", "teamphoto"]);

/** The size limit and whether only images are allowed, for an upload. */
export function uploadRule(ownerType: OwnerType, inline: boolean): { limit: number; imagesOnly: boolean } {
  if (ownerType === "logo" || ownerType === "avatar" || ownerType === "teamphoto") return { limit: PICTURE_LIMIT, imagesOnly: true };
  if (inline || PICTURE_OWNERS.has(ownerType)) return { limit: INLINE_IMAGE_LIMIT, imagesOnly: true };
  return { limit: ATTACHMENT_LIMIT, imagesOnly: false };
}

/**
 * Names refused whatever their bytes: active content and executables
 * (security.md §8.7), and macro-enabled Office files (a zip like any .docx).
 */
const BLOCKED_NAME = /\.(html?|xhtml|svgz?|xml|js|mjs|cjs|exe|bat|cmd|com|msi|scr|ps1|vbs|vbe|wsf|hta|jar|apk|dll|sh|docm|dotm|xlsm|xltm|xlam|pptm|potm|ppsm|ppam|sldm)$/i;

/** Bytes needed before sniff() can decide (the text check reads up to this). */
export const SNIFF_BYTES = 4096;

const starts = (b: Uint8Array, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);

/** Whether `b` is UTF-8 text with no NUL and no markup at its start (HTML, SVG and XML are refused). */
function isPlainText(b: Uint8Array, complete: boolean): boolean {
  if (!b.length || b.includes(0)) return false;
  // A multi-byte character may be cut at the end of a partial head.
  let end = b.length;
  if (!complete) for (let k = 0; k < 3 && end > 0 && (b[end - 1] & 0xc0) === 0x80; k++) end--;
  if (!complete && end > 0 && b[end - 1] >= 0xc0) end--;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(b.subarray(0, end));
  } catch {
    return false;
  }
  return !/^\uFEFF?\s*</.test(text) && !/[\u0001-\u0008\u000E-\u001F\u007F]/.test(text);
}

/**
 * The file's type from its first bytes, or null when it isn't allowed:
 * png, jpeg, gif, webp, pdf, zip (docx, xlsx, pptx, odt…) and plain UTF-8
 * text. `complete` says `head` is the whole file. Images only for pictures.
 */
export function sniff(head: Uint8Array, complete: boolean, imagesOnly: boolean): string | null {
  if (starts(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts(head, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts(head, [0x47, 0x49, 0x46, 0x38]) && (head[4] === 0x37 || head[4] === 0x39) && head[5] === 0x61) return "image/gif";
  if (starts(head, [0x52, 0x49, 0x46, 0x46]) && starts(head, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (imagesOnly) return null;
  if (starts(head, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  if (starts(head, [0x50, 0x4b, 0x03, 0x04]) || (complete && starts(head, [0x50, 0x4b, 0x05, 0x06]))) return "application/zip";
  if (isPlainText(head, complete)) return "text/plain";
  return null;
}

/** A file name as stored and offered on download: no path, no control characters, ≤ 200 characters. */
export function cleanFileName(raw: unknown): string {
  const name = String(raw ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .split(/[\\/]/)
    .pop()!
    .trim()
    .slice(0, 200);
  return name || "file";
}

/** Whether the name alone refuses the file (active content, executables, macros). */
export const blockedName = (name: string) => BLOCKED_NAME.test(name);

/** The URL a file is read from (R3): same-origin, cookie-authenticated. */
export const fileUrl = (id: string) => `/api/files/${id}`;

/** The only image source rich text keeps (R7, security.md F19). */
export const FILE_SRC = /^\/api\/files\/[a-z0-9]{10}$/;

/** "820 KB", "1.4 MB" (attachments.js:11-16). */
export function fileSizeLabel(bytes = 0): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MiB) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / MiB).toFixed(1).replace(/\.0$/, "")} MB`;
}

/** Which icon a file shows (attachments.js:98-102). */
export function attachmentKind(type = "", name = ""): "image" | "pdf" | "file" {
  if (type.startsWith("image/")) return "image";
  if (type === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
  return "file";
}

/** `Content-Disposition` for a download: an ASCII fallback plus the UTF-8 name (RFC 6266). */
export function contentDisposition(name: string, inline: boolean): string {
  const ascii = name.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
