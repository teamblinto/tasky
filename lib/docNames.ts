// Document names (security.md §3, §6.1; architecture.md §7.2):
// ws:<workspaceId>:note:<id> and ws:<workspaceId>:task:<id>, 10-char base36
// ids. Parsed strictly; nothing else a client sends names a document.

export type DocType = "note" | "task";
export type DocRef = { workspaceId: string; type: DocType; id: string };

const NAME = /^ws:([a-z0-9]{10}):(note|task):([a-z0-9]{10})$/;

export function parseDocName(name: unknown): DocRef | null {
  const m = typeof name === "string" ? NAME.exec(name) : null;
  return m ? { workspaceId: m[1], type: m[2] as DocType, id: m[3] } : null;
}

export const docName = (workspaceId: string, type: DocType, id: string) => `ws:${workspaceId}:${type}:${id}`;
