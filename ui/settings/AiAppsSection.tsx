"use client";
// Settings → AI apps (My settings, every role): how to connect Claude,
// ChatGPT and other MCP clients (docs/mcp.md), and the apps this person has
// connected. A connection is the person's, across their workspaces. The list
// is GET /api/connected-apps; Disconnect is the app.disconnect mutation,
// immediate (no save bar).
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { formatDate, type DateFormatPrefs } from "@/lib/dateFormat";
import { MCP_PATH, type ConnectedApp } from "@/lib/mcp";
import { ConfirmDialog, SettingsDialog, primaryClass } from "./SettingsDialog";

export type AiAppsVals = { prefs: DateFormatPrefs };

const CARD = "max-w-[760px] shrink-0 overflow-hidden rounded-[12px] border border-solid border-[#e5e7eb] bg-white";
const CODE = "m-0 min-w-0 grow rounded-[8px] bg-[#F9FAFB] px-[12px] py-[10px] font-mono text-[12px] leading-[18px] text-[#374151] whitespace-pre-wrap [overflow-wrap:anywhere]";

/** Text to copy, with its button. */
function Copyable({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <div className="flex items-start gap-[8px]">
      <pre className={CODE}>{text}</pre>
      <button
        type="button"
        aria-label={`Copy ${label}`}
        onClick={() =>
          void navigator.clipboard?.writeText(text).then(
            () => setCopied(true),
            () => {}, // no clipboard access: the text can still be selected
          )
        }
        className="zt-btn h-[38px] w-[72px] shrink-0 cursor-pointer rounded-[8px] border border-solid border-[#e5e7eb] bg-white text-[13px] font-medium text-[#374151]"
      >
        <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
      </button>
    </div>
  );
}

type Guide = { name: string; hint: string; body: (url: string) => React.ReactNode };

const P = ({ children }: { children: React.ReactNode }) => <p className="m-0 text-[13px] leading-[20px] text-[#374151]">{children}</p>;
const Steps = ({ children }: { children: React.ReactNode }) => <ol className="m-0 flex flex-col gap-[6px] pl-[20px] text-[13px] leading-[20px] text-[#374151]">{children}</ol>;

const GUIDES: Guide[] = [
  {
    name: "Claude",
    hint: "Web, desktop and mobile",
    body: (url) => (
      <>
        <Steps>
          <li>In Claude, open Settings → Connectors and add a custom connector.</li>
          <li>Name it Tasky and paste the address below. Leave the advanced settings empty.</li>
          <li>Choose Connect, sign in to Tasky and choose what Claude may do.</li>
        </Steps>
        <Copyable text={url} label="the address" />
        <P>On a Team or Enterprise plan, an owner adds the connector first, in Organization settings → Connectors. Then each person connects with their own Tasky account.</P>
      </>
    ),
  },
  {
    name: "Claude Code",
    hint: "Terminal",
    body: (url) => (
      <>
        <P>Run this, then type /mcp in Claude Code and choose tasky to sign in.</P>
        <Copyable text={`claude mcp add --transport http tasky ${url}`} label="the command" />
      </>
    ),
  },
  {
    name: "ChatGPT",
    hint: "Web",
    body: (url) => (
      <>
        <Steps>
          <li>In ChatGPT, open Plugins, choose the plus button, then Add custom MCP server.</li>
          <li>Name it Tasky, paste the address below and choose OAuth if it asks how to sign in.</li>
          <li>Connect, sign in to Tasky and choose what ChatGPT may do.</li>
        </Steps>
        <Copyable text={url} label="the address" />
        <P>Whether you can add one, and whether it can make changes, depends on your ChatGPT plan. In a company workspace, an admin may have to allow it first.</P>
      </>
    ),
  },
  {
    name: "Other apps",
    hint: "Cursor, VS Code and any MCP client",
    body: (url) => (
      <>
        <P>Add a remote (Streamable HTTP) MCP server with this address. The app opens Tasky in your browser to sign in; there is no key to copy.</P>
        <Copyable text={url} label="the address" />
        <P>In Cursor, put this in ~/.cursor/mcp.json:</P>
        <Copyable text={JSON.stringify({ mcpServers: { tasky: { url } } }, null, 2)} label="the Cursor settings" />
        <P>In VS Code, put this in .vscode/mcp.json:</P>
        <Copyable text={JSON.stringify({ servers: { tasky: { type: "http", url } } }, null, 2)} label="the VS Code settings" />
      </>
    ),
  },
];

const noChange = () => () => {};

/** Settings → AI apps. */
export function AiAppsSection({ a }: { a: AiAppsVals }) {
  const origin = useSyncExternalStore(
    noChange,
    () => window.location.origin,
    () => "",
  );
  const [apps, setApps] = useState<ConnectedApp[] | null>(null);
  const [failed, setFailed] = useState("");
  const [guide, setGuide] = useState<Guide | null>(null);
  const [leaving, setLeaving] = useState<ConnectedApp | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/connected-apps", { cache: "no-store" }).catch(() => null);
    if (res?.ok) setApps(((await res.json()) as { apps: ConnectedApp[] }).apps);
    else setFailed("Couldn’t load your connected apps. Reload the page to try again.");
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading the list from the server when the tab opens
    void load();
  }, [load]);

  const disconnect = async (app: ConnectedApp) => {
    setLeaving(null);
    setFailed("");
    const res = await fetch("/api/m/app.disconnect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: app.clientId }),
    }).catch(() => null);
    // 404: already disconnected, in another tab.
    if (!res?.ok && res?.status !== 404) return setFailed(`Couldn’t disconnect ${app.name}. It can still use Tasky. Try again.`);
    await load();
  };
  const closeGuide = useCallback(() => setGuide(null), []);
  const closeLeaving = useCallback(() => setLeaving(null), []);

  return (
    <>
      {guide && (
        <SettingsDialog
          title={`Connect ${guide.name === "Other apps" ? "another app" : guide.name}`}
          width={560}
          onClose={closeGuide}
          footer={
            <button type="button" className={primaryClass(false)} onClick={closeGuide}>
              Done
            </button>
          }
        >
          {guide.body(origin + MCP_PATH)}
        </SettingsDialog>
      )}
      {leaving && (
        <ConfirmDialog
          title={`Disconnect ${leaving.name}?`}
          text="It loses access to Tasky right away. What it already did stays. You can connect it again later."
          confirmLabel="Disconnect"
          onClose={closeLeaving}
          onConfirm={() => void disconnect(leaving)}
        />
      )}
      <section className={CARD} aria-labelledby="zt-ai-connect">
        <div className="flex flex-col gap-[4px] px-[24px] pt-[20px] pb-[16px]">
          <h2 id="zt-ai-connect" className="m-0 text-[16px] font-semibold text-[#111827]">
            Connect an AI app
          </h2>
          <p className="m-0 text-[13px] leading-[20px] text-[#6b7280]">
            Claude, ChatGPT and other AI apps can work in Tasky for you. They act as you, in every workspace you belong to, and can only see and change what you can.
          </p>
        </div>
        {GUIDES.map((g) => (
          <button
            key={g.name}
            type="button"
            onClick={() => setGuide(g)}
            className="zt-row flex w-full cursor-pointer items-center justify-between gap-[14px] border-0 border-t border-solid border-[#f3f4f6] bg-transparent px-[24px] py-[14px] text-left font-sans"
          >
            <span className="flex min-w-0 flex-col gap-[2px]">
              <span className="text-[14px] font-medium text-[#111827]">{g.name}</span>
              <span className="text-[12px] text-[#6b7280]">{g.hint}</span>
            </span>
            <span className="shrink-0 text-[13px] font-medium text-[#0060AD]">How to connect</span>
          </button>
        ))}
      </section>
      <section className={CARD} aria-labelledby="zt-ai-connected">
        <h2 id="zt-ai-connected" className="m-0 px-[24px] pt-[20px] pb-[16px] text-[16px] font-semibold text-[#111827]">
          Connected apps
        </h2>
        {!!failed && (
          <p className="m-0 px-[24px] pb-[16px] text-[13px] leading-[20px] text-[#B91C1C]" role="alert">
            {failed}
          </p>
        )}
        {apps?.map((app) => (
          <div key={app.clientId} className="flex items-center gap-[14px] border-0 border-t border-solid border-[#f3f4f6] px-[24px] py-[14px]">
            <span className="flex min-w-0 grow flex-col gap-[4px]">
              <span className="truncate text-[14px] font-medium text-[#111827]">{app.name}</span>
              <span className="text-[12px] leading-[18px] text-[#6b7280] [overflow-wrap:anywhere]">
                {app.canWrite ? "Can view and make changes" : "Can only view"} · {app.host} · Connected {formatDate(Date.parse(app.connectedAt), a.prefs, { style: "numeric" })}
              </span>
            </span>
            <button
              type="button"
              onClick={() => setLeaving(app)}
              aria-label={`Disconnect ${app.name}`}
              className="zt-danger h-[32px] shrink-0 cursor-pointer rounded-[8px] border-0 bg-transparent px-[10px] text-[13px] font-medium text-[#b91c1c]"
            >
              Disconnect
            </button>
          </div>
        ))}
        {apps?.length === 0 && <p className="m-0 border-0 border-t border-solid border-[#f3f4f6] px-[24px] py-[20px] text-[13px] text-[#6b7280]">No apps connected yet.</p>}
      </section>
    </>
  );
}
