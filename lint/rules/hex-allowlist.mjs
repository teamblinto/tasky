// tasky/hex-allowlist: a hex colour in code must be one of the prototype's
// 114 values (R5, architecture §3.3: colours are copied verbatim, no tokens).
// The list is lint/hex-allowlist.json, extracted once from the prototype;
// now maintained by hand.
//
// Checked: string literals (className strings, including Tailwind arbitrary
// values such as `bg-[#F3F4F6]` and `[color:#374151]`), template literal
// parts and JSX text. Comments are not (a hex in a comment paints nothing).
import { readFileSync } from "node:fs";
import { HEX_PATTERN } from "../hex.mjs";

const list = JSON.parse(readFileSync(new URL("../hex-allowlist.json", import.meta.url), "utf8"));
const allowed = new Set(list.values);

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: { description: "Hex colours must come from the prototype's allow-list (lint/hex-allowlist.json)." },
    schema: [],
    messages: {
      notAllowed: "Hex colour {{hex}} is not one of the prototype's {{count}} colours (lint/hex-allowlist.json). Copy the prototype's value verbatim.",
    },
  },
  create(context) {
    const check = (node, text) => {
      if (typeof text !== "string" || !text.includes("#")) return;
      for (const m of text.matchAll(new RegExp(HEX_PATTERN, "g"))) {
        if (!allowed.has(m[0].toUpperCase())) {
          context.report({ node, messageId: "notAllowed", data: { hex: m[0], count: String(allowed.size) } });
        }
      }
    };
    return {
      Literal: (node) => check(node, node.value),
      TemplateElement: (node) => check(node, node.value.cooked ?? node.value.raw),
      JSXText: (node) => check(node, node.value),
    };
  },
};

export default rule;
