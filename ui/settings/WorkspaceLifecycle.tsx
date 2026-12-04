"use client";
// The owner's workspace-level actions: Settings → General → Danger zone
// (delete the workspace, restorable for 30 days) and Settings → Team and
// roles → Transfer ownership. Both act at once (no save bar), straight to the
// server (nothing optimistic: the page changes hands or goes away), and both
// ask for the workspace's link name to be typed back. The server also wants
// a sign-in in the last 10 minutes; on "reauth_required" Google sign-in runs
// again and comes back to this page.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { WORKSPACE_RESTORE_DAYS, confirmMatches } from "@/lib/workspaceLifecycle";
import { SelectMenu } from "@/ui/SelectMenu";
import { CANCEL_CLASS, SettingsDialog, postMutation } from "./SettingsDialog";

export type LifecycleVals = {
  isOwner: boolean;
  slug: string;
  name: string;
  /** Who can become the owner (active managers and members), by email. */
  candidates: { id: string; name: string }[];
};

const CARD = "[max-width:760px] [border-radius:12px] [background:#FFFFFF]";
const INPUT =
  "zt-valin w-full [height:40px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_12px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]";
const dangerClass = (off: boolean) =>
  "[height:36px] [padding:0_16px] [border:0] [border-radius:8px] [color:#FFFFFF] font-sans [font-size:13px] font-semibold whitespace-nowrap " +
  (off ? "[background:#DC2626] opacity-50 cursor-default" : "[background:#DC2626] cursor-pointer");
const outlineDanger =
  "zt-btn [height:36px] [padding:0_14px] [border:1px_solid_#FCA5A5] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-semibold [color:#B91C1C] cursor-pointer whitespace-nowrap";

/** Google sign-in again, back to this page (the same call as /login). */
async function signInAgain(): Promise<boolean> {
  try {
    const back = window.location.pathname;
    const res = await fetch("/api/auth/sign-in/social", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "google", callbackURL: back, errorCallbackURL: back }),
    });
    const data = (await res.json().catch(() => null)) as { url?: string } | null;
    if (!res.ok || !data?.url) return false;
    window.location.assign(data.url);
    return true;
  } catch {
    return false;
  }
}

const ERRORS: Record<string, string> = {
  confirm_mismatch: "The name you typed doesn’t match.",
  not_eligible: "That person can’t become the owner. Pick an active manager or member.",
  not_found: "That person isn’t in this workspace any more.",
  forbidden: "Only the workspace owner can do this.",
  reauth_required: "Sign in again to confirm it’s you, then try once more.",
};
const errorText = (code: string) => ERRORS[code] ?? "Something went wrong. Try again.";

/** The "type the link name" field both dialogs share. */
function ConfirmField({ slug, value, onChange }: { slug: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex flex-col [gap:6px]">
      <span className="[font-size:13px] font-medium [color:#374151]">
        Type <strong className="font-semibold [color:#111827]">{slug}</strong> to confirm
      </span>
      <input className={INPUT} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" spellCheck={false} autoFocus aria-label={`Type ${slug} to confirm`} />
    </label>
  );
}

/** Runs a mutation, signing in again when the server asks; resolves to an error code or null. */
async function act(slug: string, name: string, args: unknown, onDone: () => void): Promise<string | null> {
  const res = await postMutation(slug, name, args);
  if (res.ok) {
    onDone();
    return null;
  }
  if (res.error === "reauth_required" && (await signInAgain())) return null;
  return res.error;
}

function DeleteWorkspaceDialog({ v, onClose }: { v: LifecycleVals; onClose: () => void }) {
  const router = useRouter();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ok = confirmMatches(typed, v.slug);
  const submit = async () => {
    if (!ok || busy) return;
    setBusy(true);
    const err = await act(v.slug, "workspace.delete", { confirm: typed }, () => router.replace("/deleted-workspaces"));
    if (err) {
      setBusy(false);
      setError(errorText(err));
    }
  };
  return (
    <SettingsDialog
      title={`Delete ${v.name}?`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={CANCEL_CLASS} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={dangerClass(!ok || busy)} disabled={!ok || busy} onClick={() => void submit()}>
            {busy ? "Deleting…" : "Delete workspace"}
          </button>
        </>
      }
    >
      <p className="[margin:0] [font-size:13px] [line-height:20px] [color:#374151]">
        Everyone, you included, loses access to <strong>{v.name}</strong> right away: its projects, tasks, notes, time and files. API tokens for it stop working.
      </p>
      <p className="[margin:0] [font-size:13px] [line-height:20px] [color:#374151]">
        You can restore it within {WORKSPACE_RESTORE_DAYS} days from <strong>Deleted workspaces</strong>. After that it is deleted for good and can’t be recovered.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <ConfirmField slug={v.slug} value={typed} onChange={(t) => (setTyped(t), setError(""))} />
      </form>
      {error && (
        <p className="[margin:0] [font-size:13px] [color:#B91C1C]" role="alert">
          {error}
        </p>
      )}
    </SettingsDialog>
  );
}

/** Settings → General → Danger zone (the owner only). */
export function DangerZoneSection({ v }: { v: LifecycleVals }) {
  const [open, setOpen] = useState(false);
  if (!v.isOwner) return null;
  return (
    <section className={CARD + " [border:1px_solid_#FECACA]"} aria-labelledby="danger-zone-title">
      <div className="[padding:20px_24px_16px]">
        <h2 id="danger-zone-title" className="[margin:0] [font-size:16px] font-semibold [color:#B91C1C]">
          Danger zone
        </h2>
      </div>
      <div className="[padding:16px_24px_20px] [border-top:1px_solid_#FEE2E2] flex flex-wrap items-center justify-between [gap:12px]">
        <span className="min-w-0 [flex:1_1_280px] flex flex-col [gap:2px]">
          <span className="[font-size:14px] font-medium [color:#111827]">Delete this workspace</span>
          <span className="[font-size:12px] [line-height:18px] [color:#6B7280]">
            It can be restored for {WORKSPACE_RESTORE_DAYS} days, then it and everything in it are deleted for good.{" "}
            <Link className="[color:#0060AD]" href="/deleted-workspaces">
              Deleted workspaces
            </Link>
          </span>
        </span>
        <button type="button" className={outlineDanger} onClick={() => setOpen(true)}>
          Delete workspace
        </button>
      </div>
      {open && <DeleteWorkspaceDialog v={v} onClose={() => setOpen(false)} />}
    </section>
  );
}

function TransferDialog({ v, email, onClose }: { v: LifecycleVals; email: string; onClose: () => void }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ok = confirmMatches(typed, v.slug);
  const who = v.candidates.find((c) => c.id === email)?.name ?? email;
  const submit = async () => {
    if (!ok || busy) return;
    setBusy(true);
    // Roles changed for both people: start again from a fresh snapshot.
    const err = await act(v.slug, "workspace.transferOwnership", { email, confirm: typed }, () => window.location.reload());
    if (err) {
      setBusy(false);
      setError(errorText(err));
    }
  };
  return (
    <SettingsDialog
      title="Transfer ownership?"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={CANCEL_CLASS} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={dangerClass(!ok || busy)} disabled={!ok || busy} onClick={() => void submit()}>
            {busy ? "Transferring…" : "Transfer ownership"}
          </button>
        </>
      }
    >
      <p className="[margin:0] [font-size:13px] [line-height:20px] [color:#374151]">
        <strong>{who}</strong> becomes the owner of {v.name}, with full control: the workspace profile, every project, and deleting the workspace.
      </p>
      <p className="[margin:0] [font-size:13px] [line-height:20px] [color:#374151]">
        You become a <strong>Manager</strong>. Only the new owner can make you the owner again.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <ConfirmField slug={v.slug} value={typed} onChange={(t) => (setTyped(t), setError(""))} />
      </form>
      {error && (
        <p className="[margin:0] [font-size:13px] [color:#B91C1C]" role="alert">
          {error}
        </p>
      )}
    </SettingsDialog>
  );
}

/** Settings → Team and roles → Transfer ownership (the owner only). */
export function TransferOwnershipSection({ v }: { v: LifecycleVals }) {
  const [email, setEmail] = useState("");
  const [open, setOpen] = useState(false);
  if (!v.isOwner) return null;
  const none = !v.candidates.length;
  return (
    <section className={CARD + " [border:1px_solid_#E5E7EB]"} aria-labelledby="transfer-title">
      <div className="[padding:20px_24px_16px] flex flex-col [gap:4px]">
        <h2 id="transfer-title" className="[margin:0] [font-size:16px] font-semibold [color:#111827]">
          Transfer ownership
        </h2>
        <span className="[font-size:12px] [line-height:18px] [color:#6B7280]">
          Hand {v.name} to an active manager or member. You stay on as a manager. A workspace has one owner.
        </span>
      </div>
      <div className="[padding:16px_24px_20px] [border-top:1px_solid_#F3F4F6] flex flex-wrap items-center [gap:12px]">
        {none ? (
          <span className="[font-size:13px] [color:#6B7280]">Invite someone first: only people who have joined as a manager or member can become the owner.</span>
        ) : (
          <>
            <span className="min-w-0 [flex:1_1_260px]">
              <SelectMenu
                value={email}
                options={v.candidates}
                onPick={setEmail}
                label="New owner"
                placeholder="Choose the new owner"
                chevron
                className="w-full [height:40px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_12px] font-sans [font-size:14px] [color:#111827] [background:#FFFFFF] flex items-center justify-between cursor-pointer"
              />
            </span>
            <button type="button" className={outlineDanger + (email ? "" : " opacity-50 [cursor:default]")} disabled={!email} onClick={() => setOpen(true)}>
              Transfer ownership
            </button>
          </>
        )}
      </div>
      {open && email && <TransferDialog v={v} email={email} onClose={() => setOpen(false)} />}
    </section>
  );
}
