// Must fail tasky/hex-allowlist: three hexes that are not prototype colours.
export const a = <div className="bg-[#123456] text-[#6B7280]">x</div>;
export const b = <div className="[border:1px_solid_#ABCDEF]" style={{ color: "#fe0" }}>x</div>;
