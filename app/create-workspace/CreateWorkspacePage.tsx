"use client";

// Prototype components/CreateWorkspacePage.jsx + CreateWorkspaceForm.jsx
// (variant "page"), markup and copy verbatim. Creating goes through the
// workspace.create mutation; "Not you?" signs out through Better Auth.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { createId } from "@/lib/ids";
import { checkSlug, cleanSlugInput, slugFromName } from "@/lib/workspaceSlug";

type Back = { slug: string; name: string } | null;

export function CreateWorkspacePage({ email, photo, back }: { email: string; photo: string; back: Back }) {
  const router = useRouter();
  const signInWithAnotherAccount = async () => {
    await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => undefined);
    router.replace("/login");
  };

  return (
    <div className="zt-auth-screen [width:100vw] [height:100vh] box-border overflow-hidden [background:#FFFFFF] flex flex-col items-center justify-center font-sans">
      <main className="zt-auth-content [width:480px] box-border flex flex-col items-center [gap:28px]">
        {/* eslint-disable-next-line @next/next/no-img-element -- verbatim prototype markup */}
        <img className="h-auto w-44 max-w-full" src="/tasky-logo.svg" width="436" height="128" alt="Tasky" />
        <div className="flex flex-col items-center [gap:8px] text-center">
          <h1 className="[margin:0] [font-size:26px] [line-height:34px] font-semibold [letter-spacing:-0.02em] [color:#111827]">
            Create your workspace
          </h1>
          <p className="[margin:0] [font-size:15px] [line-height:22px] [color:#4B5563]">Set up your agency&apos;s workspace on Tasky.</p>
        </div>

        {/* Which Google account is creating the workspace. */}
        <section
          className="w-full box-border flex items-center [gap:12px] [padding:12px_14px] [border:1px_solid_#E5E7EB] [border-radius:12px] [background:#F9FAFB]"
          aria-label="Signed-in account"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- verbatim prototype markup */}
          <img className="shrink-0 [border-radius:50%]" src={photo || undefined} alt="" width="40" height="40" />
          <div className="flex min-w-0 grow flex-col [gap:1px]">
            <span className="[font-size:12px] [color:#6B7280]">Signed in with Google</span>
            <span className="truncate [font-size:14px] font-semibold [color:#111827]">{email}</span>
          </div>
          <button
            type="button"
            className="shrink-0 [border:0] [padding:0] [background:transparent] font-sans [font-size:13px] font-medium [color:#0070C9] cursor-pointer hover:underline"
            onClick={signInWithAnotherAccount}
          >
            Not you?
          </button>
        </section>

        <CreateWorkspaceForm
          onSubmit={async ({ name, slug }) => {
            const res = await fetch("/api/m/workspace.create", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ id: createId(), name, slug, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" }),
            });
            if (res.status === 409) {
              const { error } = (await res.json().catch(() => ({}))) as { error?: string };
              if (error === "slug_taken") throw new TakenError(slug);
            }
            if (!res.ok) throw new Error("Couldn't create the workspace. Try again.");
            // replace: Back from the new workspace shouldn't return to this form.
            router.replace(`/${slug}/dashboard`);
          }}
        />

        {back && (
          <p className="m-0 text-center text-[12px] leading-[18px] text-[#6B7280]">
            <Link href={`/${back.slug}/dashboard`}>Back to {back.name}</Link>
          </p>
        )}
      </main>
    </div>
  );
}

class TakenError extends Error {
  constructor(readonly slug: string) {
    super("This link is already taken.");
  }
}

/** The "page" variant of the prototype's CreateWorkspaceForm. */
function CreateWorkspaceForm({ onSubmit: submit }: { onSubmit: (v: { name: string; slug: string }) => Promise<void> }) {
  const nameId = useId();
  const linkId = useId();
  const [host, setHost] = useState("");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [linkEdited, setLinkEdited] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Links known to be in use (asked from the server as the link changes).
  const [taken, setTaken] = useState<ReadonlySet<string>>(new Set());
  const asked = useRef(new Set<string>());
  useEffect(() => setHost(window.location.host), []);

  // Ask about this link and its "-2", "-3"… suggestions, once each.
  useEffect(() => {
    if (!slug) return;
    const candidates = [slug, ...Array.from({ length: 8 }, (_, i) => `${slug.slice(0, 21).replace(/-+$/, "")}-${i + 2}`)].filter((s) => !asked.current.has(s));
    if (!candidates.length) return;
    const timer = setTimeout(() => {
      candidates.forEach((s) => asked.current.add(s));
      fetch(`/api/workspaces/slug?slug=${encodeURIComponent(candidates.join(","))}`)
        .then((r) => (r.ok ? (r.json() as Promise<{ taken: string[] }>) : { taken: [] }))
        .then(({ taken: more }) => more.length && setTaken((t) => new Set([...t, ...more])))
        .catch(() => undefined);
    }, 250);
    return () => clearTimeout(timer);
  }, [slug]);

  const isTaken = (s: string) => taken.has(s);
  const nameOk = name.trim().length >= 2;
  const link = checkSlug(slug, isTaken);
  const canSubmit = nameOk && link.ok && !busy;
  const showLinkStatus = slug !== "" || tried;

  // Screen readers hear the link's status once typing pauses, not on every key.
  const [announcement, setAnnouncement] = useState("");
  const statusText = showLinkStatus ? (link.ok ? "Link available." : link.message) : "";
  useEffect(() => {
    const timer = setTimeout(() => setAnnouncement(statusText), 700);
    return () => clearTimeout(timer);
  }, [statusText]);

  const onNameChange = (event: ChangeEvent<HTMLInputElement>) => {
    setName(event.target.value);
    if (!linkEdited) setSlug(slugFromName(event.target.value));
  };
  const onLinkChange = (event: ChangeEvent<HTMLInputElement>) => {
    const value = cleanSlugInput(event.target.value);
    // Clearing the link hands it back to the agency name.
    setLinkEdited(value !== "");
    setSlug(value === "" ? slugFromName(name) : value);
  };
  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (!canSubmit) return;
    setBusy(true);
    setError("");
    try {
      await submit({ name: name.trim(), slug });
    } catch (e) {
      if (e instanceof TakenError) setTaken((t) => new Set([...t, e.slug]));
      else setError((e as Error).message);
      setBusy(false);
    }
  };

  const field = "[height:48px] [border-radius:10px] [font-size:15px]";
  const pad = "14px";
  // Blue button: darker blue on hover (zt-primary) only while it can be clicked.
  const submitClass = `${canSubmit ? "zt-primary cursor-pointer" : "cursor-default"} [border:0] font-sans font-semibold [color:#FFFFFF]`;
  const submitStyle = { background: canSubmit ? "#0070C9" : "#99C9F0" };

  return (
    <form className="w-full flex flex-col [gap:20px]" onSubmit={onSubmit} noValidate>
      <div className="flex flex-col [gap:6px]">
        <label className="[font-size:13px] font-medium [color:#374151]" htmlFor={nameId}>
          Agency name
        </label>
        <input
          id={nameId}
          className={`zt-in w-full box-border [border:1px_solid_#D1D5DB] font-sans [color:#111827] [background:#FFFFFF] outline-none ${field}`}
          style={{ padding: `0 ${pad}` }}
          value={name}
          onChange={onNameChange}
          placeholder="e.g. Noor Studio"
          maxLength={50}
          autoComplete="organization"
          autoFocus
          aria-invalid={tried && !nameOk}
          aria-describedby={tried && !nameOk ? `${nameId}-error` : undefined}
        />
        {tried && !nameOk && (
          <span id={`${nameId}-error`} className="[font-size:12px] [color:#DC2626]" role="alert">
            Enter your agency name.
          </span>
        )}
      </div>

      <div className="flex flex-col [gap:6px]">
        <label className="[font-size:13px] font-medium [color:#374151]" htmlFor={linkId}>
          Agency link
        </label>
        {/* Fixed address on the left (grey, not editable), the editable part on the right. */}
        <div
          className={`flex items-stretch box-border [border:1px_solid_#D1D5DB] [background:#FFFFFF] overflow-hidden focus-within:[border-color:#0091FF] focus-within:[box-shadow:0_0_0_3px_rgba(0,145,255,0.15)] ${field}`}
          style={showLinkStatus && !link.ok ? { borderColor: "#FCA5A5" } : undefined}
        >
          <span
            className="shrink-0 flex items-center [background:#F9FAFB] [border-right:1px_solid_#E5E7EB] [color:#6B7280] select-none"
            style={{ padding: `0 ${pad}` }}
          >
            {host}/
          </span>
          <input
            id={linkId}
            className="grow min-w-0 [border:0] font-sans [font-size:inherit] [color:#111827] [background:transparent] outline-none"
            style={{ padding: `0 ${pad}` }}
            value={slug}
            onChange={onLinkChange}
            onBlur={() => setSlug((s) => s.replace(/^-+|-+$/g, ""))}
            placeholder="your-agency"
            maxLength={24}
            spellCheck={false}
            autoCapitalize="none"
            aria-invalid={showLinkStatus && !link.ok}
            aria-describedby={showLinkStatus && !link.ok ? `${linkId}-status` : undefined}
          />
          {showLinkStatus && link.ok && (
            <span className="shrink-0 flex items-center [gap:4px] [font-size:13px] font-medium [color:#067647]" style={{ paddingRight: pad }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m5 12 5 5 9-10" />
              </svg>
              Available
            </span>
          )}
        </div>
        {/* Only takes space when there's a problem to show. */}
        {showLinkStatus && !link.ok && (
          <span id={`${linkId}-status`} className="flex flex-wrap items-center [gap:4px] [font-size:12px] [line-height:18px]">
            <span className="[color:#DC2626]">{link.message}</span>
            {link.suggestion && (
              <button
                type="button"
                className="[border:0] [padding:0] [background:transparent] font-sans [font-size:12px] font-medium [color:#0070C9] cursor-pointer hover:underline"
                onClick={() => {
                  setSlug(link.suggestion!);
                  setLinkEdited(true);
                }}
              >
                Use {link.suggestion}
              </button>
            )}
          </span>
        )}
        <span className="sr-only" aria-live="polite">
          {announcement}
        </span>
      </div>

      {error && (
        <p className="m-0 [font-size:13px] [color:#DC2626]" role="alert">
          {error}
        </p>
      )}
      <button
        className={`${submitClass} w-full [height:48px] box-border [border-radius:10px] [font-size:15px]`}
        style={submitStyle}
        type="submit"
        disabled={busy}
        aria-disabled={!canSubmit}
      >
        {busy ? "Creating…" : "Create workspace"}
      </button>
    </form>
  );
}
