// Short, URL-friendly IDs for tasks, notes, spaces and projects, e.g.
// "p8w4n1zr6t" (/noor-studio/tasks/p8w4n1zr6t). R3: the client generates
// them and the server checks the format and uniqueness.
// Port of the prototype's lib/ids.js: same alphabet, length and byte mapping.

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
export const ID_LENGTH = 10;

/** The only accepted ID format (R3). */
export const ID_PATTERN = /^[a-z0-9]{10}$/;

export function isValidId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

/** A new random ID. */
export function createId(): string {
  return idFrom(crypto.getRandomValues(new Uint8Array(ID_LENGTH)));
}

/** 10 characters of base36, one per byte of `bytes`, which holds at least 10. */
export function idFrom(bytes: Uint8Array): string {
  let id = "";
  for (const byte of bytes.subarray(0, ID_LENGTH)) id += ALPHABET[byte % ALPHABET.length];
  return id;
}
