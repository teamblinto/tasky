// Reads TypeScript just closely enough for ./risk.ts: where comments and
// strings are, what a file imports, and what stands around a line. It is no
// parser. What it can't follow, it reports as unreadable.
import { createHash } from "node:crypto";

export type Source = {
  /** Without comments: they are blank, so every line keeps its number. */
  code: string[];
  /** The texts between backticks, with single spaces. */
  templates: string[];
  /** For each line, what decides whether it runs: the blocks around it, and the `return`s before it in its function. */
  around: string[];
  /** Something is still open at the end. */
  open: boolean;
};

const hash = (...parts: string[]) => createHash("sha1").update(parts.join("\0")).digest("base64");
const CONTROL = /^(?:if|else|for|while|switch|try|catch|finally|do|with)$/;
/** After one of these a `/` begins a regular expression. */
const BEFORE_REGEX = /^(?:return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield|instanceof)$/;

type Block = { path: string; fn: { returns: string } };

export function read(source: string): Source {
  const templates: string[] = [];
  const around: string[] = [];
  const top: Block = { path: "", fn: { returns: "" } };
  const blocks: Block[] = [top];
  /** For each open `(`, where its `if`, `for` and so on begins. */
  const parens: (number | undefined)[] = [];
  /** Open templates: where each began, and how many blocks were open at its `${`. */
  const inTemplate: { start: number; depth: number }[] = [];
  let word = "";
  let wordAt = 0;
  let last = "";
  let closed: number | undefined;
  let parts = "";
  const now = () => hash(blocks.at(-1)!.path, blocks.at(-1)!.fn.returns);
  const declared = (at: number) => /(?:function\*?|const|let|class)\s+([\w$]+)/.exec(source.slice(source.lastIndexOf("\n", at - 1) + 1, at))?.[1] ?? "";
  around.push(now());

  /** From just after a backtick or a `}` up to the next `${` or the end. */
  const template = (from: number): number => {
    let i = from;
    while (i < source.length && source[i] !== "`" && !(source[i] === "$" && source[i + 1] === "{")) {
      if (source[i] === "\\") i++;
      // Text, not code that runs.
      if (source[i] === "\n") around.push("`");
      i++;
    }
    if (source[i] === "$") {
      inTemplate.at(-1)!.depth = blocks.length;
      blocks.push({ path: hash(blocks.at(-1)!.path, "${"), fn: blocks.at(-1)!.fn });
      last = "{";
      return i + 2;
    }
    const { start } = inTemplate.pop()!;
    if (i < source.length) templates.push(source.slice(start, i).replace(/\s+/g, " "));
    else open = true;
    last = "`";
    return i + 1;
  };

  let open = false;
  let kept = 0;
  const blank = (from: number, to: number) => {
    parts += source.slice(kept, from) + source.slice(from, to).replace(/[^\n]/g, " ");
    kept = to;
  };
  for (let i = 0; i < source.length; ) {
    const c = source[i]!;
    if (c === "\n") {
      around.push(now());
      i++;
    } else if (/\s/.test(c)) i++;
    else if (/[\w$]/.test(c)) {
      let end = i + 1;
      while (end < source.length && /[\w$]/.test(source[end]!)) end++;
      word = last === "." ? "." : source.slice(i, end);
      wordAt = i;
      if (word === "return" || word === "continue") {
        const fn = blocks.at(-1)!.fn;
        const line = source.slice(source.lastIndexOf("\n", i) + 1, (source.indexOf("\n", i) + 1 || source.length + 1) - 1);
        fn.returns = hash(fn.returns, line.slice(0, 500).trim());
      }
      last = "w";
      i = end;
    } else if (c === "/" && source[i + 1] === "/") {
      const end = source.indexOf("\n", i);
      blank(i, end < 0 ? source.length : end);
      i = kept;
    } else if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) open = true;
      blank(i, end < 0 ? source.length : end + 2);
      for (let at = source.indexOf("\n", i); at >= 0 && at < kept; at = source.indexOf("\n", at + 1)) around.push(now());
      i = kept;
    } else if (c === '"' || c === "'") {
      i++;
      while (i < source.length && source[i] !== c && source[i] !== "\n") i += source[i] === "\\" ? (source[i + 1] === "\n" ? 1 : 2) : 1;
      if (source[i] === c) i++;
      last = '"';
    } else if (c === "`") {
      inTemplate.push({ start: i + 1, depth: 0 });
      i = template(i + 1);
    } else if (c === "/" && (last === "w" ? BEFORE_REGEX.test(word) : last === ")" || last === "}" ? !/[\s=]/.test(source[i + 1] ?? " ") : !/["`\]]/.test(last))) {
      let set = false;
      i++;
      while (i < source.length && source[i] !== "\n" && (set || source[i] !== "/")) {
        if (source[i] === "\\") i++;
        else if (source[i] === "[") set = true;
        else if (source[i] === "]") set = false;
        i++;
      }
      if (source[i] === "/") i++;
      last = '"';
    } else {
      if (c === "(") parens.push(last === "w" && CONTROL.test(word) ? wordAt : undefined);
      else if (c === ")") closed = parens.pop();
      else if (c === "{") {
        const outer = blocks.at(-1)!;
        const control = last === "w" && CONTROL.test(word) ? wordAt : last === ")" ? closed : undefined;
        const isFunction = control === undefined && (blocks.length === 1 || last === ")" || (last === ">" && /=>\s*$/.test(source.slice(Math.max(0, i - 80), i))));
        const what = control !== undefined ? source.slice(control, i).slice(0, 2_000).replace(/\s+/g, " ") : blocks.length === 1 ? `{ ${declared(i)}` : "{";
        const path = hash(outer.path, outer.fn.returns, what);
        blocks.push({ path, fn: isFunction ? { returns: "" } : outer.fn });
      } else if (c === "}") {
        if (blocks.length > 1) blocks.pop();
        else open = true;
        if (inTemplate.length && inTemplate.at(-1)!.depth === blocks.length) {
          i = template(i + 1);
          continue;
        }
      }
      last = c;
      i++;
    }
  }
  parts += source.slice(kept);
  return { code: parts.split("\n"), templates, around, open: open || blocks.length > 1 };
}

export type Binding = { name: string; from: string; spec: string };
/** What a file imports by name; types too. `from` is the name over there. */
export function bindings(source: Source): Binding[] {
  return [...source.code.join("\n").matchAll(/(?<![\w$.])import\s+([^"';()]{1,3000}?)\s*from\s*(["'])([^"'\n]+)\2/g)].flatMap(([, clause, , spec]) => {
    const [, start, , list] = /^(?:type\s+)?([^{]*?)(,?\s*\{([\s\S]*)\})?\s*$/.exec(clause!) ?? [];
    const whole = (start ?? "").split(",").map((part) => part.trim()).filter(Boolean).map((part) => {
      const all = /^\*\s*as\s+(\S+)$/.exec(part);
      return { name: all?.[1] ?? part, from: all ? "*" : "default", spec: spec! };
    });
    const named = (list ?? "").split(",").map((part) => part.trim().replace(/^type\s+(?!as\b)/, "")).filter(Boolean).map((part) => {
      const [from, name] = part.split(/\s+as\s+/);
      return { name: name ?? from!, from: from!, spec: spec! };
    });
    return [...whole, ...named];
  });
}
