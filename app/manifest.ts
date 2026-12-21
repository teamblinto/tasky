import type { MetadataRoute } from "next";

/** The web app manifest (/manifest.webmanifest): installing Tasky, its icons and Android's launch screen. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Tasky",
    short_name: "Tasky",
    description: "Projects, tasks and time in one workspace.",
    // "/" opens the workspace used last (app/page.tsx).
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#FFFFFF",
    theme_color: "#EEF0F3",
    categories: ["productivity", "business"],
    icons: [
      { src: "/assets/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/assets/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/assets/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
