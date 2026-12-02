// Task links: the add form's URL check and the link card's title, host and
// icon (TMB:2714-2770 `vl` / `Fb`). Pure; the server keeps only http(s)
// links (lib/richText.ts safeUrl).

/** The URL as it is stored ("https://" added when there is no scheme), or "" when it isn't a link (`vl`). */
export function linkUrl(value: unknown): string {
  let url = String(value || "").trim();
  if (!url) return "";
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  return /^https?:\/\/[^\s/.]+(\.[^\s/.]+)+(\/\S*)?$/i.test(url) ? url : "";
}

export type LinkCard = {
  url: string;
  title: string;
  host: string;
  isDrive: boolean;
  isImage: boolean;
  isLink: boolean;
  iconBg: string;
  iconFg: string;
};

/** How a link card shows a link (`Fb`): Google Drive, an image, Figma, or the host. */
export function linkCard(link: { url: string; title?: string }): LinkCard {
  const url = link.url;
  const host = (url.replace(/^https?:\/\//i, "").split(/[/?#]/)[0] || "").replace(/^www\./, "");
  const path = url.split(/[?#]/)[0];
  const image = /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(path) || /(^|\.)imgur\.com$|^i\.ibb\.co$|^res\.cloudinary\.com$/i.test(host);
  const drive = /(^|\.)(drive|docs|sheets|slides)\.google\.com$/i.test(host);
  const figma = /(^|\.)figma\.com$/i.test(host);
  const segment = () => {
    const seg = path.split("/").pop() || "Image";
    try {
      return decodeURIComponent(seg);
    } catch {
      return seg;
    }
  };
  const fallback = drive
    ? /document/.test(url)
      ? "Google Doc"
      : /spreadsheets/.test(url)
        ? "Google Sheet"
        : /presentation/.test(url)
          ? "Google Slides"
          : "Google Drive file"
    : image
      ? segment()
      : figma
        ? "Figma file"
        : host;
  return {
    url,
    title: (link.title || "").trim() || fallback,
    host: drive ? "Google Drive" : host,
    isDrive: drive,
    isImage: !drive && image,
    isLink: !drive && !image,
    iconBg: drive ? "#E6F4EA" : image ? "#FEF3C7" : figma ? "#F3E8FF" : "#E6F4FF",
    iconFg: drive ? "#188038" : image ? "#B45309" : figma ? "#7C3AED" : "#0060AD",
  };
}
