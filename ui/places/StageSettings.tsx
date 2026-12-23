"use client";

// The status editor's workflow parts, for a project (differences.md #110): the
// "Use as a workflow" switch, each status's stage fields and the project's
// settings. Values: ui/places/statusEditorValues.ts (`sed.wf`). Number fields
// are uncontrolled, so a value can be typed; their `key` remounts them when a
// copy or the template replaces the values.
import { useId, type ReactNode } from "react";
import { DEFAULT_LIMITS, DEFAULT_MODEL, MODELS, STAGE_MODES, type StageMode, type WorkflowStage } from "@/lib/workflow";
import { KNOB, SWITCH } from "@/ui/settings/SettingsView";
import type { SedVals } from "./statusEditorValues";

type Wf = NonNullable<SedVals["wf"]>;
type Stage = NonNullable<SedVals["groups"][number]["rows"][number]["stage"]>;

const MODE_LABELS: Record<StageMode, string> = { ai: "AI", manual: "Manual", off_path: "Off path" };
const modelName = (m: string) => m.charAt(0).toUpperCase() + m.slice(1);

const BUTTON = "zt-btn [min-height:32px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer";
const FIELD = "zt-valin w-full min-w-0 box-border [border:1px_solid_#E5E7EB] [border-radius:8px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]";
const INPUT = FIELD + " [height:36px] [padding:0_10px]";
const AREA = FIELD + " [padding:8px_10px] resize-y";
const NOTE = "[font-size:12px] [color:#6B7280]";
const WARN = "[font-size:12px] [color:#92400E]";
const PANEL = "flex flex-col [gap:10px] [padding:12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#F9FAFB]";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="min-w-0 flex flex-col [gap:4px] [font-size:12px] font-semibold [color:#6B7280]">
      {label}
      {children}
    </label>
  );
}

export function WorkflowControls({ wf }: { wf: Wf }) {
  if (wf.load === "loading") return <p className="m-0 [font-size:13px] [color:#6B7280]" role="status">Loading workflow…</p>;
  if (wf.load === "error")
    return (
      <div className="flex flex-wrap items-center [gap:10px]" role="alert">
        <span className="[font-size:13px] [color:#DC2626]">
          {wf.reloads ? "The statuses have changed. Try again reloads the list, and your changes to it here are lost." : "Couldn't load the workflow"}
        </span>
        <button className={BUTTON} type="button" onClick={wf.retry}>
          Try again
        </button>
      </div>
    );
  return (
    <div className="flex flex-col [gap:8px]">
      <button className="self-start flex items-center [gap:10px] [padding:0] [min-height:32px] [border:0] [background:transparent] font-sans [font-size:14px] font-medium [color:#111827] cursor-pointer" type="button" role="switch" aria-checked={wf.on} onClick={wf.toggle}>
        <span className={SWITCH} style={{ background: wf.on ? "#0070C9" : "#D1D5DB", justifyContent: wf.on ? "flex-end" : "flex-start" }}>
          <span className={KNOB} />
        </span>
        Use as a workflow
      </button>
      {wf.on && (
        <div className="flex flex-wrap [gap:8px]">
          {wf.useTemplate && (
            <button className={BUTTON} type="button" onClick={wf.useTemplate}>
              Use the Workflow template
            </button>
          )}
          {!!wf.sources.length && (
            <button className={BUTTON} type="button" onClick={wf.toggleCopy} aria-expanded={wf.copyOpen}>
              Copy workflow from another project
            </button>
          )}
        </div>
      )}
      {wf.copying && (
        <p className="m-0 [font-size:13px] [color:#6B7280]" role="status">
          Copying workflow…
        </p>
      )}
      {wf.on && wf.copyOpen && (
        <ul className="zt-scroll m-0 [list-style:none] [max-height:200px] overflow-y-auto [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:4px] flex flex-col [gap:2px]" aria-label="Projects with a workflow">
          {wf.sources.map((p) => (
            <li key={p.id}>
              <button className="zt-opt w-full [min-height:34px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] [color:#111827] text-left truncate cursor-pointer" type="button" onClick={p.pick}>
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A status's mode, its "Stage settings" button and, open, its fields. */
export function StageLine({ stage, name, aiOff }: { stage: Stage; name: string; aiOff: boolean }) {
  const id = useId();
  return (
    <div className="[margin:4px_0_4px_26px] max-[767px]:[margin-left:6px] flex flex-col [gap:6px]">
      <div className="flex items-center [gap:8px]">
        <span className="[font-size:12px] [color:#6B7280]">{MODE_LABELS[stage.value.mode]}</span>
        {stage.canOpen && (
          <button className="[min-height:24px] [padding:0] [border:0] [background:transparent] font-sans [font-size:12px] font-medium [color:#0070C9] cursor-pointer" type="button" onClick={stage.toggle} aria-expanded={stage.open} aria-controls={stage.open ? id : undefined} aria-label={"Stage settings for " + name}>
            Stage settings
          </button>
        )}
      </div>
      {stage.repo && stage.value.mode === "ai" && stage.value.approveAfter && <span className={WARN}>Turn off approval after: with a repository, this stage would wait for a person.</span>}
      {stage.open && <StageFields id={id} stage={stage} name={name} aiOff={aiOff} />}
    </div>
  );
}

function StageFields({ id, stage, name, aiOff }: { id: string; stage: Stage; name: string; aiOff: boolean }) {
  const v = stage.value;
  const approval = v.approveBefore ? (v.approveAfter ? "both" : "before") : v.approveAfter ? "after" : "none";
  const limit = (key: keyof WorkflowStage["limits"], label: string, min: number, max: number, step: number) => (
    <Field label={label}>
      <input
        className={INPUT}
        type="number"
        min={min}
        max={max}
        step={step}
        defaultValue={v.limits[key] ?? ""}
        placeholder={String(DEFAULT_LIMITS[key])}
        onChange={(e) => stage.set({ limits: { ...v.limits, [key]: e.target.value ? Number(e.target.value) : undefined } })}
      />
    </Field>
  );
  return (
    <div id={id} className={PANEL} role="group" aria-label={"Stage settings for " + name}>
      <Field label="Mode">
        <select className={INPUT} value={v.mode} onChange={(e) => stage.set({ mode: e.target.value as StageMode })} aria-describedby={aiOff ? id + "-ai" : undefined}>
          {STAGE_MODES.map((m) => (
            <option key={m} value={m} disabled={m === "ai" && aiOff}>
              {MODE_LABELS[m]}
            </option>
          ))}
        </select>
      </Field>
      {aiOff && (
        <span id={id + "-ai"} className="[font-size:12px] [color:#6B7280]">
          Available once the AI runner is connected
        </span>
      )}
      {v.mode !== "off_path" && (
        <>
          <Field label="Instruction">
            <textarea className={AREA} rows={3} maxLength={20000} value={v.instruction} onChange={(e) => stage.set({ instruction: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 max-[767px]:grid-cols-1 [gap:10px]">
            <Field label="Approval">
              <select className={INPUT} value={approval} onChange={(e) => stage.set({ approveBefore: e.target.value === "before" || e.target.value === "both", approveAfter: e.target.value === "after" || e.target.value === "both" })}>
                <option value="none">None</option>
                <option value="before">Before</option>
                <option value="after">After</option>
                <option value="both">Both</option>
              </select>
            </Field>
            <Field label="Model">
              <ModelSelect value={v.model} none="Project default" onChange={(model) => stage.set({ model })} />
            </Field>
          </div>
          {stage.repo && v.mode === "ai" && (
            <Field label="Repository step">
              <select className={INPUT} value={v.repoStep ?? ""} onChange={(e) => stage.set({ repoStep: (e.target.value || null) as WorkflowStage["repoStep"] })}>
                <option value="">None</option>
                <option value="code">Change the code</option>
                <option value="review">Review and merge</option>
              </select>
            </Field>
          )}
          <div className="grid grid-cols-3 max-[767px]:grid-cols-1 [gap:10px]">
            {limit("turns", "Turn limit", 1, 500, 1)}
            {limit("minutes", "Minute limit", 1, 240, 1)}
            {limit("usd", "Cost limit (USD)", 0.1, 100, 0.1)}
          </div>
        </>
      )}
    </div>
  );
}

function ModelSelect({ value, none, onChange }: { value: string | null; none: string; onChange: (model: string | null) => void }) {
  return (
    <select className={INPUT} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{none}</option>
      {MODELS.map((m) => (
        <option key={m} value={m}>
          {modelName(m)}
        </option>
      ))}
    </select>
  );
}

export function ProjectSettings({ wf }: { wf: Wf }) {
  const p = wf.project;
  return (
    <section className={PANEL + " [margin-top:4px]"} aria-label="Project settings">
      <h3 className="m-0 [font-size:13px] font-semibold [color:#111827]">Project settings</h3>
      <Field label="Instruction for every stage">
        <textarea className={AREA} rows={3} maxLength={20000} value={p.instruction} onChange={(e) => wf.setProject({ instruction: e.target.value })} />
      </Field>
      <div className="grid grid-cols-3 max-[767px]:grid-cols-1 [gap:10px]">
        <Field label="Default model">
          <ModelSelect value={p.model} none={`Default (${modelName(DEFAULT_MODEL)})`} onChange={(model) => wf.setProject({ model })} />
        </Field>
        <Field label="Runs per day">
          <input className={INPUT} type="number" min={1} max={500} step={1} defaultValue={p.dailyRunLimit} onChange={(e) => wf.setProject({ dailyRunLimit: Number(e.target.value) })} />
        </Field>
        <div className="min-w-0 flex flex-col [gap:4px]">
          <Field label="Network">
            <select className={INPUT} value={p.network} onChange={(e) => wf.setProject({ network: e.target.value as "restricted" | "open" })} aria-describedby="network-risk">
              <option value="restricted">Restricted</option>
              <option value="open">Open web</option>
            </select>
          </Field>
          <span id="network-risk" className="[font-size:12px] [color:#6B7280]">
            With Open web, text in a task or on a web page could make Claude send the task&apos;s contents to another site.
          </span>
        </div>
      </div>
      <Field label="GitHub repository">
        <input className={INPUT} type="url" maxLength={200} placeholder="https://github.com/owner/name" value={p.repoUrl ?? ""} onChange={(e) => wf.setProject({ repoUrl: e.target.value || null })} />
      </Field>
      {!!p.repoUrl && (
        <>
          <span className={NOTE}>Only the owner and managers start Claude here, and guests can&apos;t open the project. Every merged change goes to the live site.</span>
          <label className="flex items-center [gap:8px] [min-height:32px] [font-size:14px] [color:#111827] cursor-pointer">
            <input type="checkbox" className="m-0 h-[16px] w-[16px] [accent-color:#0091FF]" checked={p.shell} onChange={(e) => wf.setProject({ shell: e.target.checked })} />
            Let Claude run commands (shell)
          </label>
          {p.shell && p.network === "open" && <span className={WARN}>With Open web and a shell, Claude reads any website while its commands can reach only the package registry. What it reads could still make it put the task or the code on another site.</span>}
        </>
      )}
      {wf.guest && (
        <p className={"m-0 " + WARN} role="alert">
          A guest can open this project. Nothing runs or merges, and the repository can&apos;t be saved, until their access is removed.
        </p>
      )}
      {wf.stopped !== null && (
        <div className="flex flex-wrap items-center [gap:10px]" role="status">
          <span className={"min-w-0 [overflow-wrap:anywhere] " + WARN}>The repository&apos;s queue is stopped: {wf.stopped}</span>
          <button className={BUTTON} type="button" onClick={wf.resume}>
            Resume
          </button>
        </div>
      )}
    </section>
  );
}
