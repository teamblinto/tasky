import type { Metadata, Viewport } from "next";
import { SPLASHES } from "@/lib/splash";
import { Pwa } from "@/ui/pwa/Pwa";
import { ZodConfig } from "@/ui/ZodConfig";
import "./globals.css";

// Matches the prototype's src/app/layout.jsx: same metadata, viewport,
// lang and DOM. No next/font: Inter is self-hosted through the @font-face
// rules in globals.css (architecture.md §3.2).

export const metadata: Metadata = {
  title: "Tasky",
  description: "Projects, tasks and time in one workspace.",
  // Installed on iOS: a full-screen app with its own icon and launch screen.
  // Naming one icon here turns the automatic app/icon.svg link off, so both are named.
  icons: { icon: { url: "/icon.svg", type: "image/svg+xml", sizes: "any" }, apple: "/assets/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "Tasky", statusBarStyle: "default", startupImage: SPLASHES.map(({ url, media }) => ({ url, media })) },
  // Next writes only the unprefixed tag; iOS shows launch screens with its own.
  other: { "apple-mobile-web-app-capable": "yes" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#EEF0F3",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {/* The modal focus manager observes #root, as in the original design. */}
        <ZodConfig />
        <Pwa />
        <div id="root">{children}</div>
      </body>
    </html>
  );
}
