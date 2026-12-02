// The prototype's readInlineImage (lib/attachments.js:44-95), ported as is
// but producing a Blob to upload instead of a data URL (R7): scaled to at
// most 1200 px wide; PNG and GIF re-encoded as PNG and kept while ≤ 400 KB,
// otherwise (and for JPEG and WebP) JPEG at 0.85 on white; up to 4 tries,
// ×0.7 each, until ≤ 1 MiB, else null. The limits are on the Blob's bytes,
// where the prototype measured the data URL's characters (differences.md).
import { INLINE_IMAGE_LIMIT, INLINE_TYPES } from "@/lib/files";

const INLINE_IMAGE_MAX_WIDTH = 1200;
const PNG_KEEP_LIMIT = 400 * 1024;

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

export function readInlineImage(file: Blob): Promise<Blob | null> {
  if (!file || !INLINE_TYPES.has(file.type)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const src = URL.createObjectURL(file);
    const img = new Image();
    img.onload = async () => {
      URL.revokeObjectURL(src);
      try {
        let scale = Math.min(1, INLINE_IMAGE_MAX_WIDTH / (img.naturalWidth || 1));
        let out: Blob | null = null;
        for (let tries = 0; tries < 4; tries++) {
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
          const ctx = canvas.getContext("2d")!;
          out = null;
          // Keep transparency for PNG/GIF when that stays reasonably small.
          if (file.type === "image/png" || file.type === "image/gif") {
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            out = await toBlob(canvas, "image/png");
          }
          if (!out || out.size > PNG_KEEP_LIMIT) {
            ctx.fillStyle = "#FFFFFF";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            out = await toBlob(canvas, "image/jpeg", 0.85);
          }
          if (out && out.size <= INLINE_IMAGE_LIMIT) break;
          scale *= 0.7;
          out = null;
        }
        resolve(out);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(src);
      resolve(null);
    };
    img.src = src;
  });
}
