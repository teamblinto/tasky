import { describe, expect, it } from "vitest";
import * as rt from "@/lib/richText";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("lib/richText", () => {
  it("keeps our own images, with their alt and size", () => {
    expect(rt.sanitizeRichHtml('<p>a<img src="/api/files/abcde12345" alt="shot" width="10" height="20000" onerror="x()"></p>')).toBe(
      '<p>a<img src="/api/files/abcde12345" alt="shot" width="10" /></p>',
    );
    for (const src of ["/api/files/ABCDE12345", "/api/files/abc", "/api/files/abcde12345?x=1", "//evil.test/api/files/abcde12345", "https://evil.test/api/files/abcde12345", "/api/files/../x"]) {
      expect(rt.sanitizeRichHtml(`<img src="${src}">`), src).toBe("");
    }
  });

  it("no data: URL survives save (R7): comments, descriptions and notes are stored through this", () => {
    const inputs = [
      `<img src="${PNG}">`,
      `<p><IMG SRC="${PNG.replace("data:", "DATA:")}"></p>`,
      `<img src=" ${PNG}">`,
      `<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">`,
      `<img srcset="${PNG} 1x" src="${PNG}">`,
      `<a href="data:text/html,x">x</a>`,
      `<p style="background:url(${PNG})">x</p>`,
      `![pixel](${PNG})`,
      `<img src="https://tracker.test/p.gif">`,
    ];
    for (const input of inputs) {
      const saved = rt.sanitizeRichHtml(rt.toRichHtml(input));
      expect(saved, input).not.toMatch(/data:/i);
      expect(saved, input).not.toMatch(/tracker\.test/);
    }
  });

  it("safeImageSrc keeps /api/files only (R7)", () => {
    expect(rt.safeImageSrc(" /api/files/abcde12345 ")).toBe("/api/files/abcde12345");
    const urls = ["https://a.b", "http://a.b", "mailto:x@y.z", "ftp://a.b", "javascript:x", " https://a.b ", "https://a b", "", null, PNG, "data:image/jpeg;base64,AAAA", "data:image/png;base64,AA AA", "HTTPS://A.B"];
    for (const u of urls) {
      expect(rt.safeImageSrc(u)).toBe("");
    }
  });
});
