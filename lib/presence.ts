// Remote carets (architecture.md §7.5; O8 default, new UI pending design
// sign-off): the member-avatar palette (prototype TaskyModelBase.js:8780-8787),
// picked as the prototype picks an avatar's colours (TMB:8915).

/** [background, text] pairs. */
export const AVATAR_COLORS = [
  ["#FCE7F3", "#9D174D"],
  ["#DCFCE7", "#166534"],
  ["#FEF3C7", "#92400E"],
  ["#EDE9FE", "#5B21B6"],
  ["#E0E7FF", "#3730A3"],
  ["#CCFBF1", "#115E59"],
] as const;

/** A person's caret colours: the text colour for the caret and label, the background for the selection tint. */
export function caretColors(email: string): { color: string; light: string } {
  const e = String(email || " ");
  const [light, color] = AVATAR_COLORS[(e.charCodeAt(0) + e.length) % AVATAR_COLORS.length];
  return { color, light };
}

/** The name on a caret: the first word of the person's name. */
export const caretName = (name: string) => String(name || "").trim().split(/\s+/)[0]?.slice(0, 40) || "Someone";

/** What awareness may carry (security.md §6.4): never an email. Written by the server, not the client. */
export type CaretUser = { userId: string; name: string; color: string; light: string };
