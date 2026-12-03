import type { Metadata, Viewport } from "next";
import { ZodConfig } from "@/ui/ZodConfig";
import "./globals.css";

// Matches the prototype's src/app/layout.jsx: same metadata, viewport,
// lang and DOM. No next/font: Inter is self-hosted through the @font-face
// rules in globals.css (architecture.md §3.2).

export const metadata: Metadata = {
  title: "Tasky",
  description: "Projects, tasks and time in one workspace.",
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
        <div id="root">{children}</div>
      </body>
    </html>
  );
}
