"use client";

// /login: the prototype's AuthScreen (components/AuthScreen.jsx), markup
// verbatim, wired to Better Auth's Google sign-in instead of the mock.
import { useState } from "react";
import { IconGoogle } from "@/app/IconGoogle";

export function LoginScreen({ configured, next, connecting = false, initialError }: { configured: boolean; next: string | null; connecting?: boolean; initialError: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);

  const signIn = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/auth/sign-in/social", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "google",
          callbackURL: next ? `/?next=${encodeURIComponent(next)}` : "/",
          // Rejections come back here; /login sends "not invited" on to /no-access.
          errorCallbackURL: "/login",
          // The connection request to go on with after Google (server/oauth.ts).
          ...(connecting ? { oauth_query: window.location.search.slice(1) } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as { url?: string } | null;
      if (!res.ok || !data?.url) throw new Error();
      window.location.assign(data.url);
    } catch {
      setBusy(false);
      setError("Couldn't reach Google. Check your connection and try again.");
    }
  };

  return (
    <div>
      <div className="zt-auth-screen [width:100vw] [height:100vh] box-border overflow-hidden [background:#FFFFFF] flex flex-col items-center justify-center font-sans">
        <main className="zt-auth-content [width:400px] box-border flex flex-col items-center [gap:32px]">
          {/* eslint-disable-next-line @next/next/no-img-element -- verbatim prototype markup */}
          <img className="h-auto w-44 max-w-full" src="/tasky-logo.svg" width="436" height="128" alt="Tasky" />
          <div className="flex flex-col items-center [gap:8px] text-center">
            <h1 className="[margin:0] [font-size:26px] [line-height:34px] font-semibold [letter-spacing:-0.02em] [color:#111827]">
              Welcome
            </h1>
            <p className="[margin:0] [font-size:15px] [line-height:22px] [color:#4B5563]">
              {connecting ? "Log in to connect your AI app to Tasky." : "Log in to manage your projects, tasks and team."}
            </p>
          </div>
          <button
            className="zt-google no-underline w-full [height:48px] box-border flex items-center justify-center [gap:12px] [background:#FFFFFF] [border:1px_solid_#D1D5DB] [border-radius:10px] font-sans [font-size:15px] font-medium [color:#111827] cursor-pointer"
            type="button"
            disabled={busy || !configured}
            onClick={signIn}
          >
            <IconGoogle />
            {busy ? "Opening Google…" : "Continue with Google"}
          </button>
          {!configured && (
            <p className="m-0 rounded-[8px] bg-[#F9FAFB] p-[14px] text-[13px] leading-[20px] text-[#4B5563]" role="status">
              This workspace hasn&apos;t been configured yet. Ask the Owner to complete setup before signing in.
            </p>
          )}
          {error && (
            <p className="m-0 text-[13px] leading-[20px] text-[#DC2626]" role="alert">
              {error}
            </p>
          )}
          <p className="m-0 text-center text-[12px] leading-[18px] text-[#6B7280]">
            This is a private workspace. Use the Google email address invited by the Owner.
          </p>
        </main>
      </div>
    </div>
  );
}
