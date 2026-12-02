// Phase 7: the pure parts of files. The magic-byte allowlist (security.md
// §8.7), names, limits (O10), the prototype's display helpers, and the file
// rows of the SEC-1 table: a file follows its owner's rule (canFile).
import { describe, expect, it } from "vitest";
import { attachmentKind as protoKind, fileSizeLabel as protoSize } from "@prototype/lib/attachments";
import { attachmentKind, blockedName, cleanFileName, fileSizeLabel, sniff, uploadRule } from "@/lib/files";
import { canFile, type Actor, type FileOwner, type PlaceData, type Role } from "@/server/policy";

const bytes = (...b: number[]) => Uint8Array.from(b);
const text = (s: string) => new TextEncoder().encode(s);

describe("sniff", () => {
  it.each([
    [bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), "image/png"],
    [bytes(0xff, 0xd8, 0xff, 0xe0), "image/jpeg"],
    [text("GIF89a...."), "image/gif"],
    [text("RIFF\0\0\0\0WEBPVP8 "), "image/webp"],
    [text("%PDF-1.7"), "application/pdf"],
    [bytes(0x50, 0x4b, 0x03, 0x04, 0), "application/zip"],
    [text("Hello, world\nçà ✓"), "text/plain"],
  ])("accepts %#", (head, mime) => expect(sniff(head, true, false)).toBe(mime));

  it.each([
    ["svg", text("<svg/>")],
    ["html after whitespace", text("  \r\n<!DOCTYPE html>")],
    ["xml", text("\uFEFF<?xml version='1.0'?>")],
    ["exe", bytes(0x4d, 0x5a, 0x90)],
    ["ole2", bytes(0xd0, 0xcf, 0x11, 0xe0)],
    ["NUL", text("abc\0def")],
    ["control characters", text("abc\u0007")],
    ["not utf-8", bytes(0xc3, 0x28, 0x41)],
    ["empty", bytes()],
    ["RIFF that isn't WebP (wav)", text("RIFF\0\0\0\0WAVEfmt ")],
  ])("refuses %s", (_l, head) => expect(sniff(head, true, false)).toBeNull());

  it("pictures take images only", () => {
    expect(sniff(text("%PDF-1.7"), true, true)).toBeNull();
    expect(sniff(text("plain"), true, true)).toBeNull();
    expect(sniff(bytes(0xff, 0xd8, 0xff), true, true)).toBe("image/jpeg");
  });

  it("a multi-byte character cut at the end of a partial head is still text", () => {
    const head = text("ab✓").subarray(0, 4); // "ab" + 2 of ✓'s 3 bytes
    expect(sniff(head, false, false)).toBe("text/plain");
    expect(sniff(head, true, false)).toBeNull();
  });
});

describe("names and limits", () => {
  it("cleans names: no path, no control characters, ≤ 200 characters", () => {
    expect(cleanFileName("C:\\Users\\me\\report.pdf")).toBe("report.pdf");
    expect(cleanFileName("../../etc/passwd")).toBe("passwd");
    expect(cleanFileName("a\u0000b\nc.txt")).toBe("abc.txt");
    expect(cleanFileName("")).toBe("file");
    expect(cleanFileName("x".repeat(300))).toHaveLength(200);
  });
  it("blocks active content, executables and macro files by name", () => {
    for (const n of ["a.html", "a.HTM", "a.svg", "a.js", "a.exe", "a.bat", "a.docm", "a.xlsm", "a.pptm"]) expect(blockedName(n), n).toBe(true);
    for (const n of ["a.pdf", "a.docx", "a.png", "a.txt", "html"]) expect(blockedName(n), n).toBe(false);
  });
  it("25 MB attachments, 1 MiB images in text, 2 MiB pictures (O10, security.md §8.7)", () => {
    expect(uploadRule("task", false)).toEqual({ limit: 25 * 1024 * 1024, imagesOnly: false });
    expect(uploadRule("comment", false)).toEqual({ limit: 25 * 1024 * 1024, imagesOnly: false });
    expect(uploadRule("comment", true)).toEqual({ limit: 1024 * 1024, imagesOnly: true });
    expect(uploadRule("taskdesc", false)).toEqual({ limit: 1024 * 1024, imagesOnly: true });
    expect(uploadRule("note", false)).toEqual({ limit: 1024 * 1024, imagesOnly: true });
    expect(uploadRule("avatar", false)).toEqual({ limit: 2 * 1024 * 1024, imagesOnly: true });
  });
  it("fileSizeLabel and attachmentKind match the prototype", () => {
    for (const n of [0, 1, 1023, 1024, 839_680, 1024 * 1024, 1_468_006, 25 * 1024 * 1024]) expect(fileSizeLabel(n), String(n)).toBe(protoSize(n));
    for (const [t, name] of [["image/png", "a.png"], ["application/pdf", "a"], ["", "x.PDF"], ["text/plain", "a.txt"], ["", ""]]) expect(attachmentKind(t, name)).toBe(protoKind(t, name));
  });
});

describe("canFile: a file follows its owner (SEC-1 file rows)", () => {
  const data: PlaceData = {
    spaces: [{ id: "s1" }],
    folders: [],
    projects: [
      { id: "p1", spaceId: "s1", folderId: null },
      { id: "p2", spaceId: "s1", folderId: null },
    ],
    access: [{ placeType: "project", placeId: "p1", userId: "guest", kind: "grant" }],
  };
  const who = (role: Role, userId: string = role): Actor => ({ role, userId });
  const owner = who("owner");
  const member = who("member");
  const guest = who("guest");
  const can = (a: Actor, act: "read" | "write", o: FileOwner | null, by?: string | null) => canFile(a, act, o, data, by);

  it("task files: read and write with the task (the guest only where shared)", () => {
    for (const type of ["task", "taskdesc"] as const) {
      expect(can(guest, "read", { type, projectId: "p1" })).toBe(true);
      expect(can(guest, "write", { type, projectId: "p1" })).toBe(true);
      expect(can(guest, "read", { type, projectId: "p2" })).toBe(false);
      expect(can(member, "write", { type, projectId: "p2" })).toBe(true);
    }
  });
  it("comment files: readers of the task read them; only the comment's author adds", () => {
    const c: FileOwner = { type: "comment", projectId: "p1", authorId: "member" };
    expect(can(guest, "read", c)).toBe(true);
    expect(can(guest, "write", c)).toBe(false);
    expect(can(owner, "write", c)).toBe(false);
    expect(can(member, "write", c)).toBe(true);
  });
  it("pending owners: anyone uploads, only the uploader reads", () => {
    expect(can(guest, "write", { type: "pending" })).toBe(true);
    expect(can(guest, "read", { type: "pending" }, "guest")).toBe(true);
    expect(can(owner, "read", { type: "pending" }, "guest")).toBe(false);
    expect(can(owner, "read", { type: "pending" }, null)).toBe(false);
  });
  it("notes, the logo and avatars", () => {
    expect(can(guest, "read", { type: "note", projectId: "p2", ownerId: "owner", shared: false })).toBe(false);
    expect(can(member, "read", { type: "note", projectId: null, ownerId: "owner", shared: false })).toBe(false);
    expect(can(member, "read", { type: "note", projectId: null, ownerId: "owner", shared: true })).toBe(true);
    expect(can(member, "write", { type: "note", projectId: null, ownerId: "owner", shared: true })).toBe(false);
    expect(can(guest, "read", { type: "logo" })).toBe(true);
    expect(can(who("manager"), "write", { type: "logo" })).toBe(false);
    expect(can(owner, "write", { type: "logo" })).toBe(true);
    expect(can(member, "write", { type: "avatar", userId: "member" })).toBe(true);
    expect(can(owner, "write", { type: "avatar", userId: "member" })).toBe(false);
  });
  it("a gone owner or a removed user: nothing", () => {
    expect(can(owner, "read", null)).toBe(false);
    expect(canFile(null, "read", { type: "logo" }, data)).toBe(false);
  });
});
