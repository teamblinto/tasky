// Prototype components/AccessMessage.jsx, markup verbatim: the login
// screen's layout with a title, a line, one button and a footnote.
import Link from "next/link";
import { IconGoogle } from "@/app/IconGoogle";

export function AccessMessage({
  title,
  message,
  actionLabel,
  actionHref,
  googleAction = false,
  note,
}: {
  title: string;
  message: string;
  actionLabel: string;
  actionHref: string;
  googleAction?: boolean;
  note?: string;
}) {
  return (
    <div className="zt-auth-screen [width:100vw] [height:100vh] box-border overflow-hidden [background:#FFFFFF] flex flex-col items-center justify-center font-sans">
      <main className="zt-auth-content [width:480px] box-border flex flex-col items-center [gap:32px]">
        {/* eslint-disable-next-line @next/next/no-img-element -- verbatim prototype markup */}
        <img
          className="h-auto w-44 max-w-full"
          src="/tasky-logo.svg"
          width="436"
          height="128"
          alt="Tasky"
        />
        <div className="flex flex-col items-center [gap:8px] text-center">
          <h1 className="[margin:0] [font-size:26px] [line-height:34px] font-semibold [letter-spacing:-0.02em] [color:#111827]">
            {title}
          </h1>
          <p className="[margin:0] [font-size:15px] [line-height:22px] [color:#4B5563]">{message}</p>
        </div>
        <Link
          className="zt-google no-underline w-full [height:48px] box-border flex items-center justify-center [gap:12px] [background:#FFFFFF] [border:1px_solid_#D1D5DB] [border-radius:10px] font-sans [font-size:15px] font-medium cursor-pointer"
          style={{ color: "#111827" }}
          href={actionHref}
        >
          {googleAction && <IconGoogle />}
          {actionLabel}
        </Link>
        {note && <p className="m-0 text-center text-[12px] leading-[18px] text-[#6B7280]">{note}</p>}
      </main>
    </div>
  );
}
