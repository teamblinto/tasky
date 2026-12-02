// The "files" parity fixture (Phase 7): the seed plus attachments on a task
// and on a comment, and an image inside that comment, as the prototype
// stores them (data URLs, lib/attachments.js). The prototype reads it from
// localStorage; the new app gets it through db/seed, which uploads every
// data URL to the bucket and rewrites it to /api/files/<id> (R7). Images are
// drawn here so the bytes are the same on every machine.
import { crc32, deflateSync } from "node:zlib";

/** Website Development (shared with the guest persona). */
export const FILES_TASK = "p8w4n1zr6t";
export const FILES_COMMENT = "cmfiles001";

type Rgb = [number, number, number];

/** A PNG (8-bit RGB) of `w`×`h` painted by `paint`, as a data URL. */
function png(w: number, h: number, paint: (x: number, y: number) => Rgb): string {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) raw.set(paint(x, y), y * (w * 3 + 1) + 1 + x * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const file = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  return `data:image/png;base64,${file.toString("base64")}`;
}

/** A page-like layout: a header bar, a hero block and three cards. */
const layout = (w: number, h: number, accent: Rgb): string =>
  png(w, h, (x, y) => {
    if (y < h * 0.14) return accent;
    if (y > h * 0.22 && y < h * 0.5 && x > w * 0.08 && x < w * 0.92) return [230, 240, 250];
    const card = Math.floor((x - w * 0.08) / (w * 0.29));
    if (y > h * 0.6 && y < h * 0.9 && card >= 0 && card < 3 && (x - w * 0.08) % (w * 0.29) < w * 0.25) return [243, 244, 246];
    return [255, 255, 255];
  });

const text = (s: string) => `data:application/pdf;base64,${Buffer.from(s).toString("base64")}`;
const bytes = (url: string) => Buffer.from(url.slice(url.indexOf(",") + 1), "base64").length;

const MOCKUP = layout(320, 200, [0, 112, 201]);
const BRIEF = text("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
const WIREFRAME = layout(240, 150, [107, 33, 168]);
const NOTES = text("%PDF-1.4\n% Feedback notes\n%%EOF\n");
const INLINE = layout(360, 200, [21, 128, 61]);

/** The state with the files added (a copy: `state` isn't changed). */
export function withFiles<S extends Record<string, unknown>>(state: S, frozenNow: string): S {
  const now = Date.parse(frozenNow);
  const out = structuredClone(state) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- the prototype's untyped state
  out.tasks[FILES_TASK].attachments = [
    { id: "fabrief001", name: "Project brief.pdf", size: bytes(BRIEF), type: "application/pdf", url: BRIEF, addedBy: "demo-amina", addedOn: now - 2 * 86_400_000 },
    { id: "famockup01", name: "Homepage mockup.png", size: bytes(MOCKUP), type: "image/png", url: MOCKUP, addedBy: "demo-omar", addedOn: now - 86_400_000 },
  ];
  out.taskComments[FILES_TASK] = [
    ...out.taskComments[FILES_TASK],
    {
      id: FILES_COMMENT,
      who: "demo-amina",
      time: "Today, 10:30 AM",
      createdAt: now - 2 * 3_600_000,
      text: `<p>Here is the updated layout:</p><p><img src="${INLINE}" alt="Updated layout"></p>`,
      attachments: [
        { id: "fcwire0001", name: "Wireframe.png", size: bytes(WIREFRAME), type: "image/png", url: WIREFRAME, addedOn: now - 2 * 3_600_000 },
        { id: "fcnotes001", name: "Feedback notes.pdf", size: bytes(NOTES), type: "application/pdf", url: NOTES, addedOn: now - 2 * 3_600_000 + 1000 },
      ],
    },
  ];
  return out as S;
}
