// The hex colour pattern shared by the allow-list extractor and the lint rule.
// `#` + 3, 4, 6 or 8 hex digits, not followed by another word character, and
// not preceded by a letter, digit or `&` (so `a#123` or an `&#123;` entity is
// not a colour). `_` before it is allowed: Tailwind arbitrary values use it
// for spaces (`border-[1px_solid_#E5E7EB]`).
export const HEX_PATTERN = String.raw`(?<![0-9A-Za-z&])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b`;
