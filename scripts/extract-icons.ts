// Builds ui/icons.tsx from the prototype's inline <svg> markup.
//
//   pnpm tsx scripts/extract-icons.ts          write ui/icons.tsx
//   pnpm tsx scripts/extract-icons.ts --check  exit 1 if ui/icons.tsx is stale
//
// Every inline <svg> in the prototype's src/components is collected, and
// copies that differ only in whitespace or in the JS expressions they read
// are merged into one named component. Attribute values and paths are copied
// character for character. Expressions become props:
//   - an attribute `name={expr}` becomes the prop `name` (style → `style`,
//     aria-label → `ariaLabel`, a repeat gets a number: `d2`);
//   - a child expression (`{children}`, `{FILE_ICONS[kind]}`, a conditional)
//     becomes `children`; JSX inside it (<Fragment> branches) is emitted
//     separately as a glyph component, so no path is lost;
//   - JSX comments are kept.
// The ~20 SVG strings in lib/richTextBehavior.js are not included (Phase 8).
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const PROTOTYPE = process.env.PROTOTYPE_DIR || path.join(ROOT, "vendor/tasky-app");
const COMPONENTS = path.join(PROTOTYPE, "src/components");
const OUT = path.join(ROOT, "ui/icons.tsx");

type Occurrence = { file: string; line: number; label: string };
type Icon = {
  key: string;
  hash: string;
  body: string; // JSX with expressions replaced by prop names
  props: string[];
  glyphs: string[]; // JSX fragments lifted out of child expressions
  uses: Occurrence[];
};

// Reviewed names for icons whose label-derived name was unclear or taken.
// Keyed by the short hash printed in each component's doc comment.
const NAME_OVERRIDES: Record<string, string> = {};

// Glyph shapes, recognised by a fragment of their markup. Named after the
// shape, not the place, because one glyph serves many controls. Reviewed by
// hand against the generated output; first match wins.
const SHAPES: [string, string][] = [
  ['d="m5 12 5 5 9-10"', "Check"],
  ['d="m6 9 6 6 6-6"', "ChevronDown"],
  ['d="m15 18-6-6 6-6"', "ChevronLeft"],
  ['d="m9 6 6 6-6 6"', "ChevronRight"],
  ['d="m9 18 6-6-6-6"', "ChevronRight"],
  ['d="M7 10l5 5 5-5z"', "CaretDown"],
  ['d="M10 7l5 5-5 5z"', "CaretRight"],
  ['d="m8 9 4-4 4 4m-8 6 4 4 4-4"', "ChevronUpDown"],
  ['d="M3 10h18M8 3v4M16 3v4"', "Calendar"],
  ['d="M5 21V4h11l-2 4 2 4H5"', "Flag"],
  ['d="M6 6l12 12M18 6 6 18"', "Close"],
  ['d="m6 6 12 12M18 6 6 18"', "Close"],
  ['d="M7 8h10M7 12h10M7 16h6"', "Board"],
  ['d="M12 5v14M5 12h14"', "Plus"],
  ['d="m20 20-3.5-3.5"', "Search"],
  ['d="M12 7v5l3 2"', "Clock"],
  ['cx="5" cy="12" r="1.8"', "MoreHorizontal"],
  ['cx="9" cy="5" r="1.8"', "DragHandle"],
  ['cx="5" cy="4" r="1.4"', "DragHandleSmall"],
  ['d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"', "Folder"],
  ['d="M14 3v6h6"', "Document"],
  ['d="M8 11V8a4 4 0 0 1 8 0v3"', "Lock"],
  ['d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"', "Pencil"],
  ['d="M18.4 2.6a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z"', "EditSquare"],
  ['d="m17 2 4 4-4 4"', "Repeat"],
  ['d="M6 4v8a4 4 0 0 0 4 4h9"', "Subtask"],
  ['d="M22 12h-6l-2 3h-4l-2-3H2"', "Inbox"],
  ['d="m8.5 12 2.5 2.5 4.5-5"', "CheckSquare"],
  ['d="m12 3 2.8 5.7', "Star"],
  ['d="M12.22 2h-.44', "Gear"],
  ['d="m16 17 5-5-5-5"', "SignOut"],
  ['d="M10 13a5 5 0 0 0 7.5.5', "Link"],
  ['d="M10 13a5 5 0 0 0 7.07 0', "Link"],
  ['d="M10 2h4"', "Stopwatch"],
  ['d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"', "Undo"],
  ['d="M10 11v6M14 11v6"', "Trash"],
  ['d="m16 15 2 2 4-4"', "UserCheck"],
  ['d="m16 11 2 2 4-4"', "UserCheck"],
  ['d="M5 3h14M5 21h14', "Hourglass"],
  ['d="M5 21V7l7-4 7 4v14"', "Building"],
  ['d="M4 6h16M4 12h16M4 18h10"', "Lines"],
  ['d="M4 6h16M4 12h16M4 18h16"', "Menu"],
  ['d="M12 17v5"', "Pin"],
  ['d="M19 14v6M16 17h6"', "UserPlus"],
  ['d="M3 5h18l-7 8.5V19l-4 2v-7.5z"', "Filter"],
  ['d="m8 12 3 3 5-6"', "CheckCircle"],
  ['d="M12 7v6M12 17h.01"', "AlertCircle"],
  ['d="M12 7v6" /> <path d="M12 17h.01"', "AlertCircle"],
  ['d="M20 7v5h-5M4 17v-5h5"', "Refresh"],
  ['d="M43.6 20.5H42V20H24v8h11.3', "Google"],
  ['d="M12 4v11M7 10l5 5 5-5M5 20h14"', "Download"],
  ['d="M3 10.5 12 3l9 7.5V20', "Home"],
  ['d="M3 20h18" /> <path d="M6 16v-5"', "BarChart"],
  ['d="M21 4v5h-5" /> <path d="M12 8v4l3 2"', "History"],
  ['d="M16 3.13a4 4 0 ', "Users"],
  ['d="M4 7h10M18 7h2M4 17h2M10 17h10"', "Sliders"],
  ['d="M6 9h.01M10 9h.01', "Keyboard"],
  ['d="M12 11v5.5"', "Info"],
  ['d="M4 5h16M12 5v15M8 20h8"', "TextFormat"],
  ['d="M12 3a9 9 0 1 0 0 18h1', "Palette"],
  ['d="m21.44 11.05-9.19 9.19', "Paperclip"],
  ['d="m12 3 9 5-9 5-9-5z"', "Layers"],
  ['d="M4 21a8 8 0 0 1 16 0"', "User"],
  ['d="M8 5.6v12.8', "Play"],
  ['<rect x="6" y="6" width="12" height="12" rx="2" />', "Stop"],
  ['<circle cx="12" cy="12" r="8" />', "Circle"],
  ['d="M9 3v18" /> <path d={d}', "SidebarToggle"],
];

function walk(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) return walk(full);
      return name.endsWith(".jsx") ? [full] : [];
    });
}

/** Index just after the `}` that closes the `{` at `open`. Skips strings and template literals. */
function closeBrace(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") {
      const q = c;
      for (i++; i < text.length && text[i] !== q; i++) if (text[i] === "\\") i++;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i + 1;
  }
  throw new Error("unbalanced braces");
}

/** End index of the <svg> element starting at `start` (handles nested <svg>). */
function svgEnd(text: string, start: number): number {
  let depth = 0;
  const re = /<svg\b|<\/svg>/g;
  re.lastIndex = start;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0] === "<svg") depth++;
    else if (--depth === 0) return m.index + "</svg>".length;
  }
  throw new Error("unclosed <svg>");
}

/** Replaces JS expressions in an <svg> with prop names. */
function parameterize(svg: string) {
  const props: string[] = [];
  const glyphs: string[] = [];
  let out = "";
  let inTag = false;
  for (let i = 0; i < svg.length; ) {
    const c = svg[i];
    if (c === "<") inTag = true;
    if (c === ">" && inTag) inTag = false;
    if (c !== "{") {
      out += c;
      i++;
      continue;
    }
    const end = closeBrace(svg, i);
    const expr = svg.slice(i, end);
    if (/^\{\s*\/\*[\s\S]*\*\/\s*\}$/.test(expr)) {
      out += expr; // JSX comment
    } else if (inTag) {
      const attr = /([A-Za-z-]+)=$/.exec(out)?.[1] ?? "value";
      let name = attr === "aria-label" ? "ariaLabel" : attr;
      for (let n = 2; props.includes(name); n++) name = `${attr === "aria-label" ? "ariaLabel" : attr}${n}`;
      props.push(name);
      out += `{${name}}`;
    } else {
      if (!props.includes("children")) props.push("children");
      for (const m of expr.matchAll(/<Fragment>([\s\S]*?)<\/Fragment>/g)) glyphs.push(m[1]);
      out += "{children}";
    }
    i = end;
  }
  return { body: out, props, glyphs };
}

const squash = (s: string) => s.replace(/\s+/g, " ").replace(/> </g, "><").trim();

/** Text that names the control: the text right after the svg, else a nearby aria-label / data-tip / title. */
function labelFor(text: string, start: number, end: number): string {
  const after = /^\s*([A-Za-z][A-Za-z ,'’&-]{1,40}?)\s*</.exec(text.slice(end, end + 80));
  if (after) return after[1];
  const before = text.slice(Math.max(0, start - 500), start);
  const attrs = [...before.matchAll(/(?:aria-label|data-tip|title)="([^"]{2,60})"/g)];
  if (attrs.length) return attrs[attrs.length - 1][1];
  return "";
}

function pascal(words: string): string {
  return words
    .replace(/[’']/g, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .slice(0, 4)
    .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase())
    .join("");
}

function reindent(body: string, indent: string): string {
  const lines = body.split("\n");
  const rest = lines.slice(1).filter((l) => l.trim());
  const common = Math.min(...rest.map((l) => /^ */.exec(l)![0].length), Infinity);
  return lines
    .map((l, i) => (i === 0 ? indent + l.trimStart() : l.trim() ? indent + l.slice(Number.isFinite(common) ? common : 0) : ""))
    .join("\n")
    .replace(/^(\s*)/, indent);
}

function propType(name: string): string {
  if (name === "children") return "React.ReactNode";
  if (name === "style") return "React.CSSProperties";
  if (/^(width|height|strokeWidth|x|y|cx|cy|r|rx)\d*$/.test(name)) return "string | number";
  return "string";
}

export function buildIcons(): string {
  const icons = new Map<string, Icon>();
  let total = 0;
  for (const file of walk(COMPONENTS)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/<svg\b/g)) {
      const start = m.index!;
      const end = svgEnd(text, start);
      const raw = text.slice(start, end);
      // Re-indent relative to the line the <svg> starts on.
      const lineStart = text.lastIndexOf("\n", start) + 1;
      const baseIndent = text.slice(lineStart, start).match(/^ */)![0].length;
      const dedented = raw
        .split("\n")
        .map((l, i) => (i === 0 ? l : l.slice(Math.min(baseIndent, /^ */.exec(l)![0].length))))
        .join("\n");
      const p = parameterize(dedented);
      const key = squash(p.body);
      total++;
      const use = {
        // Forward slashes on every OS, so the generated comments are stable.
        file: path.relative(path.join(PROTOTYPE, "src"), file).split(path.sep).join("/"),
        line: text.slice(0, start).split("\n").length,
        label: labelFor(text, start, end),
      };
      const found = icons.get(key);
      if (found) found.uses.push(use);
      else {
        const hash = createHash("sha256").update(key).digest("hex").slice(0, 8);
        icons.set(key, { key, hash, body: p.body, props: p.props, glyphs: p.glyphs, uses: [use] });
      }
    }
  }

  // Names: reviewed override, else the most common label, else the first file's name.
  const taken = new Map<string, number>();
  const named = [...icons.values()].map((icon) => {
    let base = NAME_OVERRIDES[icon.hash];
    const shape = SHAPES.find(([needle]) => icon.key.includes(needle.replace(/> </g, "><")));
    if (!base && shape) base = "Icon" + shape[1];
    if (!base) {
      const counts = new Map<string, number>();
      for (const u of icon.uses) if (u.label) counts.set(u.label, (counts.get(u.label) ?? 0) + 1);
      const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
      base = "Icon" + (pascal(best ?? "") || pascal(path.basename(icon.uses[0].file, ".jsx")));
    }
    const n = (taken.get(base) ?? 0) + 1;
    taken.set(base, n);
    return { icon, name: n === 1 ? base : `${base}${n}` };
  });

  const out: string[] = [
    "// Generated by scripts/extract-icons.ts from the prototype's src/components",
    "// (commit 07e43a7). Do not edit by hand: change the script and re-run it.",
    `// ${total} inline <svg> elements, ${icons.size} distinct icons.`,
    "// Markup is copied character for character; JS expressions became props.",
    'import type * as React from "react";',
    "",
  ];
  for (const { icon, name } of named) {
    const where = icon.uses.map((u) => `${u.file}:${u.line}`);
    out.push(`/** ${icon.hash} · ${icon.uses.length} use${icon.uses.length > 1 ? "s" : ""}: ${where.join(", ")} */`);
    const sig = icon.props.length
      ? `{ ${icon.props.join(", ")} }: { ${icon.props.map((p) => `${p}${p === "children" ? "?" : ""}: ${propType(p)}`).join("; ")} }`
      : "";
    out.push(`export function ${name}(${sig}) {`);
    out.push("  return (");
    out.push(reindent(icon.body, "    "));
    out.push("  );");
    out.push("}");
    icon.glyphs.forEach((glyph, i) => {
      out.push(`/** Glyph ${i + 1} passed as children to ${name} (${where[0]}). */`);
      out.push(`export function ${name}Glyph${i + 1}() {`);
      out.push("  return (");
      out.push("    <>");
      out.push(reindent(glyph.trim(), "      "));
      out.push("    </>");
      out.push("  );");
      out.push("}");
    });
    out.push("");
  }
  return out.join("\n");
}

if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  const next = buildIcons();
  if (process.argv.includes("--check")) {
    const current = readFileSync(OUT, "utf8");
    if (current !== next) {
      console.error("ui/icons.tsx is stale: run pnpm tsx scripts/extract-icons.ts");
      process.exit(1);
    }
  } else {
    writeFileSync(OUT, next);
    console.log(`wrote ${path.relative(ROOT, OUT)}`);
  }
}
