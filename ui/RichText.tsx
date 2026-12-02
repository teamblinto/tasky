"use client";
// Prototype components/shared/RichText.jsx: stored rich text rendered as
// sanitised HTML (toRichHtml runs the allow-list again on render, security.md
// §6.6). Memoised: comment and note lists re-render often.
import { memo, type HTMLAttributes } from "react";
import { toRichHtml } from "@/lib/richText";

export const RichText = memo(function RichText({ value, className = "", ...rest }: { value: string; className?: string } & Omit<HTMLAttributes<HTMLDivElement>, "dangerouslySetInnerHTML">) {
  return <div {...rest} className={`zt-rich ${className}`} dangerouslySetInnerHTML={{ __html: toRichHtml(value) }} />;
});
