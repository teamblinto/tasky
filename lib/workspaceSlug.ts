// Workspace link rules for the create form (prototype demo/workspaces.js:
// slugFromName, cleanSlugInput, checkSlug, freeSlugLike). Messages verbatim.
// "Taken" comes from the server (GET /api/workspaces/slug), so it is passed in.
import { isReservedSlug, isValidWorkspaceSlug } from "./routes.ts";

/** "Noor Studio & Co." -> "noor-studio-co" */
export function slugFromName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/g, "");
}

/** Keeps what someone types in the link field URL-safe. */
export const cleanSlugInput = (value: string) =>
  value
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 24);

/** The first free "slug-2", "slug-3"… that isn't taken or reserved. */
export function freeSlugLike(slug: string, isTaken: (slug: string) => boolean): string {
  for (let n = 2; n < 100; n++) {
    const candidate = `${slug.slice(0, 21).replace(/-+$/, "")}-${n}`;
    if (!isTaken(candidate) && !isReservedSlug(candidate)) return candidate;
  }
  return "";
}

export type SlugCheck = { ok: boolean; message: string; suggestion?: string };

/** { ok, message, suggestion } for a workspace link. */
export function checkSlug(slug: string, isTaken: (slug: string) => boolean): SlugCheck {
  if (!slug) return { ok: false, message: "Choose a link for your workspace." };
  if (slug.length < 3 || slug.length > 24) return { ok: false, message: "Use 3–24 characters." };
  if (slug.startsWith("tasky")) {
    return { ok: false, message: "Links can't start with “tasky”. Use your agency's name." };
  }
  if (isReservedSlug(slug)) return { ok: false, message: "This link is reserved.", suggestion: freeSlugLike(slug, isTaken) };
  if (!isValidWorkspaceSlug(slug)) {
    return { ok: false, message: "Use letters, numbers and hyphens, starting and ending with a letter or number." };
  }
  if (isTaken(slug)) return { ok: false, message: "This link is already taken.", suggestion: freeSlugLike(slug, isTaken) };
  return { ok: true, message: "Available" };
}
