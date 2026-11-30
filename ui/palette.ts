// Colour palettes that are data, not design tokens (R5): values are copied
// verbatim from the prototype, and the hex allow-list lint keeps them so.

/** Priority flag colours (prototype model/TaskyModelBase.js:169-175). */
export const PRIORITY_COLORS = {
  Urgent: "#DC2626",
  High: "#F59E0B",
  Medium: "#8B5CF6",
  Normal: "#0091FF",
  Low: "#9CA3AF",
} as const;

export type Priority = keyof typeof PRIORITY_COLORS;

/** Team colours: [background, text, accent] (prototype lib/colors.js:1-12). */
export const TEAM_COLORS = {
  blue: ["#E6F4FF", "#0060AD", "#0091FF"],
  purple: ["#F3E8FF", "#6B21A8", "#A855F7"],
  pink: ["#FCE7F3", "#9D174D", "#EC4899"],
  red: ["#FEE2E2", "#991B1B", "#EF4444"],
  orange: ["#FFEDD5", "#9A3412", "#F97316"],
  amber: ["#FEF3C7", "#92400E", "#F59E0B"],
  green: ["#DCFCE7", "#166534", "#22C55E"],
  teal: ["#CCFBF1", "#115E59", "#14B8A6"],
  indigo: ["#E0E7FF", "#3730A3", "#6366F1"],
  gray: ["#F3F4F6", "#374151", "#6B7280"],
} as const satisfies Record<string, readonly [string, string, string]>;

export type TeamColor = keyof typeof TEAM_COLORS;

/** Note colours, [name, background]: personal and project notes (prototype lib/colors.js:14-27). */
export const NOTE_COLORS = [
  ["Default", "#FFFFFF"],
  ["Coral", "#FAAFA8"],
  ["Peach", "#F39F76"],
  ["Sand", "#FFF8B8"],
  ["Mint", "#E2F6D3"],
  ["Sage", "#B4DDD3"],
  ["Fog", "#D4E4ED"],
  ["Storm", "#AECCDC"],
  ["Dusk", "#D3BFDB"],
  ["Blossom", "#F6E2DD"],
  ["Clay", "#E9E3D4"],
] as const satisfies readonly (readonly [string, string])[];
