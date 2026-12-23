"use client";
// Settings → Notifications → "This device": installing the app here, and push
// notifications here. Both act at once: they belong to this browser, not to
// the saved settings below them.
import { promptInstall, useInstall, type Install } from "@/lib/pwa/install";
import { usePush, type PushState } from "@/lib/pwa/push";

const CARD = "[max-width:760px] [border:1px_solid_#E5E7EB] [border-radius:12px] [background:#FFFFFF]";
const SWITCH = "[width:38px] [height:22px] shrink-0 box-border [border-radius:11px] [padding:2px] flex [transition:background_.15s]";
const KNOB = "[width:18px] [height:18px] [border-radius:50%] [background:#FFFFFF] [box-shadow:0_1px_2px_rgba(17,_24,_39,_0.2)]";

const INSTALL: Record<Install, string> = {
  unknown: "",
  installed: "Tasky is installed on this device.",
  prompt: "Open Tasky from its own icon, in its own window.",
  ios: "Tap the Share button, then “Add to Home Screen”.",
  "mac-safari": "In Safari’s menu bar, choose File, then “Add to Dock”.",
  manual: "Open your browser’s menu and choose “Install” or “Add to Home screen”. If it isn’t there, use Chrome or Edge.",
};

const PUSH: Record<PushState, string> = {
  loading: "",
  "off-server": "Push notifications aren’t set up for this Tasky yet.",
  unsupported: "This browser can’t show push notifications.",
  install: "On iPhone and iPad, install Tasky first, then turn this on in the installed app.",
  denied: "Notifications are blocked. Allow them for Tasky in your browser’s or device’s settings.",
  off: "Get the notifications chosen below on this device, even when Tasky is closed.",
  on: "This device gets the notifications chosen below, even when Tasky is closed.",
};

const ROW = "w-full [min-height:64px] box-border [padding:12px_24px] flex items-center justify-between [gap:24px] [border-top:1px_solid_#F3F4F6]";
const Text = ({ label, desc }: { label: string; desc: string }) => (
  <span className="flex flex-col [gap:2px]">
    <span className="[font-size:14px] font-medium [color:#111827]">{label}</span>
    <span className="[font-size:12px] [color:#6B7280]">{desc}</span>
  </span>
);

export function DeviceSection({ pushKey }: { pushKey: string | null }) {
  const install = useInstall();
  const push = usePush(pushKey);
  const on = push.state === "on";
  const canToggle = on || push.state === "off";
  return (
    <section className={CARD}>
      <div className="[padding:20px_24px_16px]">
        <h2 className="[margin:0] [font-size:16px] font-semibold [color:#111827]">This device</h2>
      </div>
      <div className={ROW}>
        <Text label="Tasky app" desc={INSTALL[install]} />
        {install === "prompt" && (
          <button className="zt-btn shrink-0 [height:36px] [padding:0_14px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer" type="button" onClick={() => void promptInstall()}>
            Install
          </button>
        )}
      </div>
      <button
        className={`${ROW} [border-left:0] [border-right:0] [border-bottom:0] [background:transparent] font-sans text-left cursor-pointer disabled:cursor-default`}
        type="button"
        role="switch"
        aria-checked={on}
        aria-busy={push.busy}
        disabled={!canToggle}
        onClick={() => void push.toggle()}
      >
        {/* A new browser profile can take a while to register with its push service. */}
        <Text label="Push notifications" desc={push.busy ? (on ? "Turning off…" : "Turning on. This can take a minute the first time.") : PUSH[push.state]} />
        {canToggle && (
          <span className={SWITCH} style={{ background: on ? "#0091FF" : "#D1D5DB", justifyContent: on ? "flex-end" : "flex-start", opacity: push.busy ? 0.6 : 1 }}>
            <span className={KNOB} />
          </span>
        )}
      </button>
      {push.error && (
        <p className="[margin:0] [padding:0_24px_16px] [font-size:13px] [color:#DC2626]" role="alert">
          {push.error}
        </p>
      )}
    </section>
  );
}
