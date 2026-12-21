"use client";

// The consent form, in the login screen's layout.
import { useState } from "react";
import { WRITE_SCOPE } from "@/lib/mcp";

const OPTION = "flex cursor-pointer items-start [gap:12px] [border:1px_solid_#D1D5DB] [border-radius:10px] [padding:12px_14px] text-left has-[:checked]:[border-color:#111827]";

export function ConsentScreen({ name, host, email, asksWrite }: { name: string; host: string; email: string; asksWrite: boolean }) {
  const [write, setWrite] = useState(asksWrite);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const answer = async (accept: boolean) => {
    setBusy(true);
    setError("");
    try {
      const query = window.location.search.slice(1);
      const asked = (new URLSearchParams(query).get("scope") ?? "").split(" ").filter(Boolean);
      // Only what was asked for can be given; read comes with write.
      const scope = asked.filter((s) => s !== WRITE_SCOPE || write);
      const res = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ accept, ...(accept ? { scope: scope.join(" ") } : {}), oauth_query: query }),
      });
      const data = (await res.json().catch(() => null)) as { url?: string } | null;
      if (!res.ok || !data?.url) throw new Error();
      window.location.assign(data.url);
    } catch {
      setBusy(false);
      setError("That didn't work. The request may have expired: start connecting again from your AI app.");
    }
  };

  return (
    <div className="zt-auth-screen [width:100vw] [min-height:100vh] box-border [background:#FFFFFF] flex flex-col items-center justify-center font-sans [padding:32px_16px]">
      <main className="[width:100%] [max-width:440px] box-border flex flex-col items-center [gap:28px]">
        {/* eslint-disable-next-line @next/next/no-img-element -- as on the login screen */}
        <img className="h-auto w-44 max-w-full" src="/tasky-logo.svg" width="436" height="128" alt="Tasky" />
        <div className="flex flex-col items-center [gap:8px] text-center">
          <h1 className="[margin:0] [font-size:24px] [line-height:32px] font-semibold [letter-spacing:-0.02em] [color:#111827] [overflow-wrap:anywhere]">Connect {name} to Tasky?</h1>
          <p className="[margin:0] [font-size:15px] [line-height:22px] [color:#4B5563]">
            It will act as you ({email}) in every workspace you belong to, and can see only what you can see.
          </p>
        </div>
        <div className="flex w-full flex-col [gap:10px]" role="radiogroup" aria-label="What it can do">
          {asksWrite && (
            <label className={OPTION}>
              <input className="[margin-top:3px]" type="radio" name="access" checked={write} onChange={() => setWrite(true)} />
              <span className="[font-size:14px] [line-height:20px] [color:#4B5563]">
                <strong className="block font-semibold [color:#111827]">View and make changes</strong>
                Create, edit and delete tasks, comments, time, notes, sprints and anything else you can change.
              </span>
            </label>
          )}
          <label className={OPTION}>
            <input className="[margin-top:3px]" type="radio" name="access" checked={!write} onChange={() => setWrite(false)} disabled={!asksWrite} />
            <span className="[font-size:14px] [line-height:20px] [color:#4B5563]">
              <strong className="block font-semibold [color:#111827]">View only</strong>
              Read your workspaces, never change them.
            </span>
          </label>
        </div>
        <p className="m-0 w-full box-border rounded-[8px] bg-[#F9FAFB] p-[14px] text-[13px] leading-[20px] text-[#4B5563] [overflow-wrap:anywhere]">
          Your answer goes to <strong className="font-semibold text-[#111827]">{host}</strong>. Tasky hasn&apos;t checked this app: connect it only if you started this yourself.
        </p>
        <div className="flex w-full [gap:12px]">
          <button className="zt-google flex-1 [height:46px] [background:#FFFFFF] [border:1px_solid_#D1D5DB] [border-radius:10px] font-sans [font-size:15px] font-medium [color:#111827] cursor-pointer" type="button" disabled={busy} onClick={() => answer(false)}>
            Cancel
          </button>
          <button className="flex-1 [height:46px] [background:#111827] [border:1px_solid_#111827] [border-radius:10px] font-sans [font-size:15px] font-medium [color:#FFFFFF] cursor-pointer disabled:opacity-60" type="button" disabled={busy} onClick={() => answer(true)}>
            {busy ? "Connecting…" : "Connect"}
          </button>
        </div>
        {error && (
          <p className="m-0 text-center text-[13px] leading-[20px] text-[#DC2626]" role="alert">
            {error}
          </p>
        )}
        <p className="m-0 text-center text-[12px] leading-[18px] text-[#6B7280]">You can disconnect it at any time in Tasky, under Settings → AI apps.</p>
      </main>
    </div>
  );
}
