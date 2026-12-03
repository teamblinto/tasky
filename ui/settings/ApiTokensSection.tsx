"use client";
// Settings → Tasky API (components/shared/ApiTokensSection.jsx; feature-
// inventory B3 §14). Markup and classes are the prototype's. The list is
// read from GET /api/w/:ws/tokens; Create and Revoke are the token.create and
// token.revoke mutations (server/integrations.ts), immediate (no save bar).
// The full token only lives in the "Copy your API token" dialog.
//
// Re-authentication (security.md §8.6): the server refuses token.create
// unless the session signed in within 10 minutes ("reauth_required"). Then
// Google sign-in runs again and comes back here with the dialog's values in
// the URL's hash, and the token is created on return.
import { useCallback, useEffect, useState } from "react";
import { formatDate, formatDateTime, type DateFormatPrefs } from "@/lib/dateFormat";
import { EXPIRY_OPTS, TOKEN_LIMIT, type TokenExpiry, type TokenView } from "@/lib/integrations";
import { InfoTip } from "@/ui/InfoTip";
import { CANCEL_CLASS, ConfirmDialog, SettingsDialog, postMutation, primaryClass } from "./SettingsDialog";

export type ApiVals = { slug: string; prefs: DateFormatPrefs };

function Svg({ size = 18, width = 1.8, children }: { size?: number; width?: number; children: React.ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

const KeyIcon = ({ size }: { size?: number }) => (
  <Svg size={size}>
    <circle cx="8" cy="15" r="4" />
    <path d="m11 12 8.5-8.5M16 7l2.5 2.5M14 9l2 2" />
  </Svg>
);

const LockIcon = ({ size = 20 }: { size?: number }) => (
  <Svg size={size}>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Svg>
);

const INPUT =
  "zt-valin w-full [height:40px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_12px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]";

type Draft = { desc: string; expiry: TokenExpiry };
const HASH_KEY = "new-token";

/** The values kept across signing in again: in the URL's hash (never sent to a server, no browser storage, SEC-27). Read once, then cleared. */
function takeDraft(): Draft | null {
  const params = new URLSearchParams(window.location.hash.slice(1));
  if (!params.has(HASH_KEY)) return null;
  window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  const expiry = params.get("expiry");
  const found = EXPIRY_OPTS.find(([k]) => k === expiry);
  return found ? { desc: (params.get("desc") ?? "").slice(0, 100), expiry: found[0] } : null;
}

/** Google sign-in again, back to this page with the dialog's values (the same call as /login). */
async function signInAgain(draft: Draft): Promise<boolean> {
  try {
    const back = `${window.location.pathname}#${new URLSearchParams({ [HASH_KEY]: "1", expiry: draft.expiry, desc: draft.desc })}`;
    const res = await fetch("/api/auth/sign-in/social", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "google", callbackURL: back, errorCallbackURL: window.location.pathname }),
    });
    const data = (await res.json().catch(() => null)) as { url?: string } | null;
    if (!res.ok || !data?.url) return false;
    window.location.assign(data.url);
    return true;
  } catch {
    return false;
  }
}

type Created = { token: string; view: TokenView };
const createError = (error: string) => (error === "token_limit" ? "You’ve reached the token limit." : "Couldn’t create the token. Try again.");

/** Create API token: an optional description and when it expires. */
function CreateTokenDialog({ slug, initial, initialError, onClose, onCreated }: { slug: string; initial: Draft | null; initialError: string; onClose: () => void; onCreated: (c: Created) => void }) {
  const [desc, setDesc] = useState(initial?.desc ?? "");
  const [expiry, setExpiry] = useState<TokenExpiry>(initial?.expiry ?? "never");
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    if (busy) return;
    setBusy(true);
    const res = await postMutation<Created>(slug, "token.create", { desc, expiry });
    if (res.ok) return onCreated(res.result);
    if (res.error === "reauth_required" && (await signInAgain({ desc, expiry }))) return;
    setBusy(false);
    setError(createError(res.error));
  };
  return (
    <SettingsDialog
      title="Create API token"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={CANCEL_CLASS} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={primaryClass(false)} onClick={() => void create()}>
            Create token
          </button>
        </>
      }
    >
      <p className="m-0 text-[13px] leading-[20px] text-[#6b7280]">A token acts as you. Anyone who has it can access everything you can through the Tasky API, so keep it secret.</p>
      <label className="flex flex-col gap-[6px]">
        <span className="text-[13px] font-medium text-[#374151]">
          Description <span className="font-normal text-[#9CA3AF]">(optional)</span>
        </span>
        <input
          className={INPUT}
          value={desc}
          maxLength={100}
          onChange={(event) => setDesc(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void create();
            }
          }}
          placeholder="What will this token be used for?"
        />
      </label>
      <fieldset className="m-0 flex flex-col gap-[6px] border-0 p-0">
        <legend className="mb-[6px] p-0 text-[13px] font-medium text-[#374151]">Expiration</legend>
        <span className="flex flex-wrap gap-x-[16px] gap-y-[4px]">
          {EXPIRY_OPTS.map(([key, label]) => (
            <label key={key} className="zt-opt flex h-[32px] cursor-pointer items-center gap-[8px] rounded-[6px] px-[6px] text-[13px] text-[#111827]">
              <input type="radio" name="zt-token-expiry" className="m-0 h-[15px] w-[15px] [accent-color:#0091FF]" checked={expiry === key} onChange={() => setExpiry(key)} />
              {label}
            </label>
          ))}
        </span>
      </fieldset>
      {!!error && (
        <p className="m-0 text-[13px] text-[#B91C1C]" role="alert">
          {error}
        </p>
      )}
      <p className="m-0 flex items-start gap-[8px] text-[12px] leading-[18px] text-[#6b7280]">
        <span className="mt-[1px] shrink-0 text-[#9CA3AF]">
          <LockIcon size={14} />
        </span>
        For security, you’ll be asked to sign in again before the token is created.
      </p>
    </SettingsDialog>
  );
}

/** The new token, shown once with Copy. Done, X or Escape close it; a click outside doesn't. */
function RevealTokenDialog({ token, onClose }: { token: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
    } catch {
      // No clipboard access: select it so it can be copied by hand.
      document.querySelector<HTMLInputElement>("[data-zt-token]")?.select();
    }
  };
  return (
    <SettingsDialog
      title="Copy your API token"
      onClose={onClose}
      keepOpen
      footer={
        <button type="button" className={primaryClass(false)} onClick={onClose}>
          Done
        </button>
      }
    >
      <div className="flex items-start gap-[8px] rounded-[10px] bg-[#FFFAEB] px-[12px] py-[10px] text-[13px] leading-[20px] text-[#92400E]" role="status">
        <span className="mt-[2px] shrink-0">
          <Svg size={16} width={2}>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v4.5M12 16h.01" />
          </Svg>
        </span>
        Copy this token now. You won’t be able to see it again.
      </div>
      <div className="flex items-center gap-[8px]">
        <input data-zt-token="" className={`${INPUT} min-w-0 font-mono text-[13px]`} value={token} readOnly aria-label="API token" onFocus={(event) => event.target.select()} />
        <button
          type="button"
          onClick={() => void copy()}
          className="zt-btn flex h-[40px] shrink-0 cursor-pointer items-center gap-[6px] rounded-[8px] border border-solid border-[#e5e7eb] bg-white px-[12px] text-[13px] font-medium text-[#374151]"
        >
          {copied ? (
            <span className="flex items-center gap-[6px] text-[#067647]">
              <Svg size={14} width={2.4}>
                <path d="m5 12 5 5 9-10" />
              </Svg>
              Copied
            </span>
          ) : (
            <>
              <Svg size={14} width={2}>
                <rect x="8" y="8" width="12" height="12" rx="2" />
                <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
              </Svg>
              Copy
            </>
          )}
        </button>
      </div>
    </SettingsDialog>
  );
}

type Row = { id: string; label: string; untitled: boolean; masked: string; created: string; createdTip: string; expires: string; expired: boolean; lastUsed: string };

const rowOf = (k: TokenView, prefs: DateFormatPrefs, now: number): Row => {
  const created = Date.parse(k.createdAt);
  const expires = k.expiresAt ? Date.parse(k.expiresAt) : null;
  return {
    id: k.id,
    label: k.desc || "Untitled token",
    untitled: !k.desc,
    masked: `tsk_••••••••${k.last4}`,
    created: formatDate(created, prefs, { style: "numeric" }),
    createdTip: formatDateTime(created, prefs),
    expires: expires ? formatDate(expires, prefs, { style: "numeric" }) : "Never",
    expired: !!expires && expires <= now,
    lastUsed: k.lastUsedAt ? formatDateTime(Date.parse(k.lastUsedAt), prefs) : "Never used",
  };
};

/** Settings → Tasky API (everyone but guests: the tab isn't offered to them). */
export function ApiTokensSection({ a }: { a: ApiVals }) {
  const { slug } = a;
  const [list, setList] = useState<TokenView[]>([]);
  const [creating, setCreating] = useState<{ draft: Draft | null; error: string } | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<Row | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/w/${encodeURIComponent(slug)}/tokens`, { cache: "no-store" }).catch(() => null);
    if (res?.ok) setList(((await res.json()) as { tokens: TokenView[] }).tokens);
  }, [slug]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading the list from the server when the tab opens
    void load();
  }, [load]);

  // Back from signing in again: create the token that was asked for.
  useEffect(() => {
    const draft = takeDraft();
    if (!draft) return;
    void postMutation<Created>(slug, "token.create", draft).then((res) => {
      if (res.ok) {
        setRevealed(res.result.token);
        void load();
      } else setCreating({ draft, error: createError(res.error) });
    });
  }, [slug, load]);

  const [now] = useState(() => Date.now());
  const tokens = list.map((k) => rowOf(k, a.prefs, now));
  const full = tokens.length >= TOKEN_LIMIT;
  const closeCreate = useCallback(() => setCreating(null), []);
  const closeReveal = useCallback(() => setRevealed(null), []);
  const closeRevoke = useCallback(() => setRevoking(null), []);

  return (
    <>
      {creating && (
        <CreateTokenDialog
          slug={slug}
          initial={creating.draft}
          initialError={creating.error}
          onClose={closeCreate}
          onCreated={(c) => {
            setCreating(null);
            setRevealed(c.token);
            setList((l) => [c.view, ...l]);
          }}
        />
      )}
      {revealed && <RevealTokenDialog token={revealed} onClose={closeReveal} />}
      {revoking && (
        <ConfirmDialog
          title="Revoke token?"
          text={`“${revoking.label}” stops working right away, and anything using it loses access. This can’t be undone.`}
          confirmLabel="Revoke"
          onClose={closeRevoke}
          onConfirm={() => {
            const id = revoking.id;
            setRevoking(null);
            setList((l) => l.filter((k) => k.id !== id));
            void postMutation(slug, "token.revoke", { id }).then(() => load());
          }}
        />
      )}
      <section className="max-w-[760px] shrink-0 overflow-hidden rounded-[12px] border border-solid border-[#e5e7eb] bg-white">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-[24px] pt-[20px] pb-[16px]">
          <div className="flex min-h-[34px] min-w-0 flex-[1_1_240px] items-center gap-[4px]">
            <h2 className="m-0 text-[16px] font-semibold text-[#111827]">Tasky API</h2>
            <InfoTip text="Personal tokens that authenticate requests to the Tasky API as you." />
          </div>
          <span className="flex shrink-0 items-center gap-[12px]">
            <span className="text-[12px] text-[#6b7280] whitespace-nowrap">
              {tokens.length} of {TOKEN_LIMIT} tokens used
            </span>
            <button
              type="button"
              onClick={() => !full && setCreating({ draft: null, error: "" })}
              aria-disabled={full || undefined}
              data-tip={full ? "Revoke a token to create another" : undefined}
              className={
                "flex h-[34px] shrink-0 items-center gap-[6px] rounded-[8px] border-0 px-[12px] text-[13px] font-medium text-white " +
                (full ? "cursor-default bg-[#99C9F0]" : "zt-primary cursor-pointer bg-[#0070C9]")
              }
            >
              <Svg size={14} width={2.2}>
                <path d="M12 5v14M5 12h14" />
              </Svg>
              Create token
            </button>
          </span>
        </div>
        {tokens.length ? (
          tokens.map((k) => (
            <div key={k.id} className="zt-trash-row zt-row flex items-center gap-[14px] border-0 border-t border-solid border-[#f3f4f6] px-[24px] py-[14px]">
              <span className="flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-[8px] bg-[#f3f4f6] text-[#6b7280]">
                <KeyIcon size={16} />
              </span>
              <span className="flex min-w-0 grow flex-col gap-[4px]">
                <span className={`truncate text-[14px] font-medium ${k.untitled ? "text-[#6b7280]" : "text-[#111827]"}`}>{k.label}</span>
                <span className="flex flex-wrap items-center gap-x-[6px] gap-y-[2px] text-[12px] text-[#6b7280]">
                  <code className="font-mono text-[12px] text-[#374151]">{k.masked}</code>
                  <span>·</span>
                  <span data-tip={k.createdTip || undefined}>Created {k.created}</span>
                  <span>·</span>
                  {k.expired ? <span className="font-medium text-[#B91C1C]">Expired {k.expires}</span> : <span>Expires {k.expires === "Never" ? "never" : k.expires}</span>}
                  <span>·</span>
                  <span>{k.lastUsed}</span>
                </span>
              </span>
              <button
                type="button"
                onClick={() => setRevoking(k)}
                className="zt-danger h-[32px] shrink-0 cursor-pointer rounded-[8px] border-0 bg-transparent px-[10px] text-[13px] font-medium text-[#b91c1c]"
              >
                Revoke
              </button>
            </div>
          ))
        ) : (
          <div className="flex items-center justify-center border-0 border-t border-solid border-[#f3f4f6] px-[24px] pt-[48px] pb-[56px]">
            <div className="flex flex-col items-center gap-[6px] text-center">
              <span className="flex h-[44px] w-[44px] items-center justify-center rounded-full bg-[#f3f4f6] text-[#6b7280]">
                <LockIcon />
              </span>
              <span className="mt-[6px] text-[15px] font-semibold text-[#111827]">No API tokens yet</span>
              <span className="text-[13px] text-[#6b7280]">Create a token to authenticate requests to the Tasky API.</span>
            </div>
          </div>
        )}
      </section>
      <section className="flex max-w-[760px] shrink-0 items-center gap-[14px] rounded-[12px] border border-solid border-[#e5e7eb] bg-white px-[24px] py-[16px]">
        <span className="flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-[8px] bg-[#f3f4f6] text-[#6b7280]">
          <Svg size={16}>
            <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5zM20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5z" />
          </Svg>
        </span>
        <span className="flex min-w-0 grow flex-col gap-[2px]">
          <span className="text-[14px] font-medium text-[#111827]">API documentation</span>
          <a href="#" className="self-start text-[13px] text-[#0070C9] no-underline" aria-disabled="true" data-tip="Coming soon" onClick={(event) => event.preventDefault()}>
            Read the Tasky API docs
          </a>
        </span>
      </section>
    </>
  );
}
