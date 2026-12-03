"use client";
// The Settings popovers (components/views/MemberMenu.jsx, RolePickerMenu.jsx,
// DepartmentMenu.jsx, DepartmentColorPicker.jsx, TeamMenu.jsx,
// TeamPeoplePicker.jsx, TimePickerMenu.jsx), mounted by AppShell. Markup,
// class strings, copy and ARIA verbatim; each opens next to the button that
// opened it (`sg.anchor`) instead of the prototype's stored coordinates.
import type { MouseEvent, ReactNode } from "react";
import { useMenuKeys } from "@/ui/hooks/useMenuKeys";
import { usePopoverPosition } from "@/ui/hooks/usePopoverPosition";
import type { SettingsVals } from "./settingsValues";

type Props = { sg: SettingsVals; closeMenus: () => void; stop: (event: MouseEvent) => void };

const OPT =
  "zt-opt [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer";
const OPT_DANGER =
  "zt-opt zt-danger [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer";
const POP = "zt-popover absolute [z-index:60] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.14)]";
const CANCEL =
  "zt-btn [height:32px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer";
const DANGER = "[height:32px] [padding:0_12px] [border:0] [border-radius:8px] [background:#DC2626] font-sans [font-size:13px] font-semibold [color:#FFFFFF] cursor-pointer";
const DIVIDER = "[height:1px] [background:#F3F4F6] [margin:2px_0]";

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}
const PencilIcon = () => (
  <Icon>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </Icon>
);
const PaletteIcon = () => (
  <Icon>
    <circle cx="13.5" cy="6.5" r="1.2" />
    <circle cx="17.5" cy="10.5" r="1.2" />
    <circle cx="8.5" cy="7.5" r="1.2" />
    <circle cx="6.5" cy="12.5" r="1.2" />
    <path d="M12 2a10 10 0 0 0 0 20c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1.1.9-2 2-2h2.4A5.6 5.6 0 0 0 22 9.8C22 5.5 17.5 2 12 2Z" />
  </Icon>
);
const TrashIcon = () => (
  <Icon>
    <path d="M4 7h16" />
    <path d="M10 11v6M14 11v6" />
    <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
    <path d="M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7" />
  </Icon>
);
const Check = ({ size, stroke, width }: { size: number; stroke: string; width: string }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m5 12 5 5 9-10" />
  </svg>
);

/** A confirm view: title, note, Cancel and the red button. */
function Confirm({ title, note, cancel, act, label, breakAll = false }: { title: string; note: string; cancel: () => void; act: () => void; label: string; breakAll?: boolean }) {
  return (
    <>
      <div className="[padding:8px_8px_4px] flex flex-col [gap:4px]">
        <span className={"[font-size:14px] font-semibold [color:#111827]" + (breakAll ? " [word-break:break-all]" : "")}>{title}</span>
        <span className="[font-size:12px] [line-height:18px] [color:#6B7280]">{note}</span>
      </div>
      <div className="[padding:8px] flex [justify-content:flex-end] [gap:8px]">
        <button className={CANCEL} type="button" onClick={cancel}>
          Cancel
        </button>
        <button className={DANGER} type="button" onClick={act}>
          {label}
        </button>
      </div>
    </>
  );
}

export function MemberMenu({ sg, closeMenus, stop }: Props) {
  const { ref, style } = usePopoverPosition(sg.anchor, `${sg.mmConfirm}:${sg.mmInvited}`);
  const onKeyDown = useMenuKeys(ref, { close: closeMenus, trigger: sg.anchor, view: sg.mmConfirm });
  return (
    <div className={POP + " [width:236px] [padding:6px] flex flex-col [gap:2px] font-sans"} style={style} ref={ref} role="menu" aria-label="Member options" onClick={stop} onKeyDown={onKeyDown}>
      {sg.mmMain && (
        <>
          {sg.mmInvited && (
            <>
              <button className={OPT} type="button" role="menuitem" onClick={sg.mmResend}>
                <Icon>
                  <path d="M22 2 11 13" />
                  <path d="M22 2 15 22l-4-9-9-4 20-7Z" />
                </Icon>
                {sg.mmResendLabel}
              </button>
              <div className={DIVIDER} />
            </>
          )}
          <button className={OPT_DANGER} type="button" role="menuitem" onClick={sg.mmAskRemove}>
            <Icon>
              <circle cx="9" cy="8" r="4" />
              <path d="M2 21c0-3.9 3.1-7 7-7s7 3.1 7 7" />
              <path d="m17 8 5 5M22 8l-5 5" />
            </Icon>
            Remove from workspace
          </button>
        </>
      )}
      {sg.mmConfirm && (
        <Confirm title={"Remove " + sg.mmName + "?"} note="They lose access right away. Their tasks and time logs stay as they are." cancel={sg.mmCancel} act={sg.mmRemove} label="Remove" breakAll />
      )}
    </div>
  );
}

export function RolePickerMenu({ sg, closeMenus, stop }: Props) {
  const { ref, style } = usePopoverPosition(sg.anchor);
  const onKeyDown = useMenuKeys(ref, { close: closeMenus, trigger: sg.anchor });
  return (
    <div className={POP + " [width:280px] [padding:6px] flex flex-col [gap:2px] font-sans"} style={style} ref={ref} role="listbox" aria-label="Role" onClick={stop} onKeyDown={onKeyDown}>
      {sg.rpItems.map((t) => (
        <button
          key={t.id}
          className="zt-opt flex [align-items:flex-start] [gap:10px] [padding:8px_10px] [border:0] [border-radius:6px] [background:transparent] font-sans text-left cursor-pointer"
          type="button"
          role="option"
          aria-selected={t.selStr}
          onClick={t.pick}
        >
          <span className="grow flex flex-col [gap:2px]">
            <span className="[font-size:13px] font-semibold [color:#111827]">{t.label}</span>
            <span className="[font-size:12px] [line-height:17px] [color:#6B7280]">{t.desc}</span>
          </span>
          <span className="[width:14px] [height:18px] shrink-0 flex items-center">{t.on && <Check size={14} stroke="#0070C9" width="2.6" />}</span>
        </button>
      ))}
    </div>
  );
}

export function DepartmentMenu({ sg, closeMenus, stop }: Props) {
  const { ref, style } = usePopoverPosition(sg.anchor, sg.dmConfirm);
  const onKeyDown = useMenuKeys(ref, { close: closeMenus, trigger: sg.anchor, view: sg.dmConfirm });
  return (
    <div className={POP + " [width:200px] [padding:6px] flex flex-col [gap:2px] font-sans"} style={style} ref={ref} role="menu" aria-label="Department options" onClick={stop} onKeyDown={onKeyDown}>
      {sg.dmMain && (
        <>
          <button className={OPT} type="button" role="menuitem" onClick={sg.dmEdit}>
            <PencilIcon />
            Edit name
          </button>
          <button className={OPT} type="button" role="menuitem" onClick={sg.dmColor}>
            <PaletteIcon />
            Change color
          </button>
          <div className={DIVIDER} />
          <button className={OPT_DANGER} type="button" role="menuitem" onClick={sg.dmAskDel}>
            <TrashIcon />
            Delete department
          </button>
        </>
      )}
      {sg.dmConfirm && <Confirm title={"Delete " + sg.dmName + "?"} note={sg.dmNote} cancel={sg.dmCancel} act={sg.dmDelete} label="Delete" />}
    </div>
  );
}

export function DepartmentColorPicker({ sg, stop }: Props) {
  const { ref, style } = usePopoverPosition(sg.anchor, sg.dcIsCustom);
  return (
    <div className={"zt-fluid-dialog " + POP + " [width:232px] [padding:12px] flex flex-col [gap:10px] font-sans"} style={style} ref={ref} role="dialog" aria-label="Department color" onClick={stop}>
      <span className="[font-size:12px] font-semibold [color:#6B7280]">Color</span>
      <div className="grid [grid-template-columns:repeat(5,_1fr)] [gap:8px]">
        {sg.dcSw.map((t) => (
          <button
            key={t.id}
            className="[width:32px] [height:32px] box-border flex items-center justify-center [padding:0] [border-radius:50%] [background:#FFFFFF] cursor-pointer"
            style={{ border: "2px solid " + t.ring }}
            type="button"
            onClick={t.pick}
            aria-label={t.name}
            data-tip={t.name}
            aria-pressed={t.onStr}
          >
            <span className="[width:22px] [height:22px] [border-radius:50%] flex items-center justify-center" style={{ background: t.hex }}>
              {t.on && <Check size={12} stroke="#FFFFFF" width="3.2" />}
            </span>
          </button>
        ))}
      </div>
      <div className="[height:1px] [background:#F3F4F6]" />
      <label className="zt-opt [height:36px] flex items-center [gap:10px] [padding:0_6px] [margin:0_-6px] [border-radius:6px] cursor-pointer [font-size:13px] font-medium [color:#374151]">
        <span className="relative [width:22px] [height:22px] shrink-0 [border-radius:50%] [background:conic-gradient(#EF4444,_#F59E0B,_#22C55E,_#06B6D4,_#3B82F6,_#A855F7,_#EF4444)] overflow-hidden">
          <input className="absolute [inset:0] w-full h-full [opacity:0] cursor-pointer [border:0] [padding:0]" type="color" value={sg.dcHex} onChange={sg.dcCustom} aria-label="Custom color" />
        </span>
        <span className="grow">Custom color</span>
        {sg.dcIsCustom && <span className="[width:16px] [height:16px] [border-radius:50%]" style={{ background: sg.dcHex }} />}
      </label>
    </div>
  );
}

export function TeamMenu({ sg, closeMenus, stop }: Props) {
  const { ref, style } = usePopoverPosition(sg.anchor, `${sg.tmmConfirm}:${sg.tmmCanDel}`);
  const onKeyDown = useMenuKeys(ref, { close: closeMenus, trigger: sg.anchor, view: sg.tmmConfirm });
  return (
    <div className={POP + " [width:220px] [padding:6px] flex flex-col [gap:2px] font-sans"} style={style} ref={ref} role="menu" aria-label="Team options" onClick={stop} onKeyDown={onKeyDown}>
      {sg.tmmMain && (
        <>
          <button className={OPT} type="button" role="menuitem" onClick={sg.tmmEdit}>
            <PencilIcon />
            Edit name
          </button>
          <button className={OPT} type="button" role="menuitem" onClick={sg.tmmColor}>
            <PaletteIcon />
            Change color
          </button>
          {sg.tmmCanDel && (
            <>
              <div className={DIVIDER} />
              <button className={OPT_DANGER} type="button" role="menuitem" onClick={sg.tmmAskDel}>
                <TrashIcon />
                Delete team
              </button>
            </>
          )}
        </>
      )}
      {sg.tmmConfirm && <Confirm title={"Delete " + sg.tmmName + "?"} note="Only the team is deleted. Its people stay in the workspace." cancel={sg.tmmCancel} act={sg.tmmDelete} label="Delete" />}
    </div>
  );
}

export function TeamPeoplePicker({ sg, stop }: Props) {
  const { ref, style } = usePopoverPosition(sg.anchor);
  return (
    <div className={"zt-fluid-dialog " + POP + " [width:300px] flex flex-col font-sans"} style={style} ref={ref} role="dialog" aria-label="Add people" onClick={stop}>
      <div className="[padding:8px] [border-bottom:1px_solid_#F3F4F6]">
        <label className="[height:36px] box-border flex items-center [gap:8px] [padding:0_10px] [border:1px_solid_#0091FF] [border-radius:8px] [background:#FFFFFF]">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#9CA3AF" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            className="grow min-w-0 [border:0] outline-none [padding:0] font-sans [font-size:13px] [color:#111827] [background:transparent]"
            value={sg.tpkQ}
            onChange={sg.tpkSetQ}
            autoFocus={true}
            placeholder="Search by name or email"
            aria-label="Search people"
          />
        </label>
      </div>
      <div className="zt-scroll [max-height:236px] overflow-y-auto [padding:6px] flex flex-col [gap:2px]" role="listbox" aria-multiselectable="true">
        {sg.tpkItems.map((t) => (
          <button
            key={t.id}
            className="zt-opt [min-height:44px] flex items-center [gap:10px] [padding:6px_8px] [border:0] [border-radius:6px] [background:transparent] font-sans text-left cursor-pointer"
            type="button"
            role="option"
            aria-selected={t.onStr}
            onClick={t.toggle}
          >
            <span className="[width:16px] [height:16px] shrink-0 box-border [border-radius:4px] flex items-center justify-center" style={{ border: "1.5px solid " + t.boxBorder, background: t.boxBg }}>
              {t.on && <Check size={10} stroke="#FFFFFF" width="3.6" />}
            </span>
            <span className="[width:28px] [height:28px] shrink-0 [border-radius:50%] overflow-hidden [font-size:11px] font-semibold flex items-center justify-center" style={{ background: t.avBg, color: t.avFg }}>
              {t.hasPhoto && (
                // eslint-disable-next-line @next/next/no-img-element -- a stored file or the Google picture, as the prototype
                <img className="w-full h-full object-cover" src={t.photo} alt="" />
              )}
              {t.noPhoto && t.ini}
            </span>
            <span className="min-w-0 grow flex flex-col [gap:1px]">
              <span className="[font-size:13px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{t.main}</span>
              <span className="[font-size:12px] [color:#6B7280]">{t.role}</span>
            </span>
          </button>
        ))}
        {sg.tpkNone && <span className="[padding:14px_8px] [font-size:13px] [color:#9CA3AF] text-center">{"No one matches “" + sg.tpkQ + "”."}</span>}
      </div>
    </div>
  );
}

export function TimePickerMenu({ sg, closeMenus, stop }: Props) {
  const { ref, style } = usePopoverPosition(sg.anchor);
  // Opens on the chosen time; ↑ ↓ move, Enter picks.
  const onKeyDown = useMenuKeys(ref, { close: closeMenus, trigger: sg.anchor });
  return (
    <div
      ref={ref}
      className="zt-popover zt-scroll absolute [z-index:50] [width:148px] [max-height:260px] overflow-y-auto box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:6px] flex flex-col [gap:2px] font-sans"
      style={style}
      role="listbox"
      data-sgtime="1"
      aria-label="Pick a time"
      onClick={stop}
      onKeyDown={onKeyDown}
    >
      {sg.tpItems.map((t) => (
        <button
          key={t.id}
          className="zt-opt [height:34px] shrink-0 flex items-center [padding:0_10px] [border:0] [border-radius:6px] font-sans [font-size:14px] text-left cursor-pointer"
          style={{ background: t.bg, fontWeight: t.weight, color: t.fg }}
          type="button"
          role="option"
          aria-selected={t.selStr}
          onClick={t.pick}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** Whichever Settings popover is open (one app menu at a time). */
export function SettingsMenus(props: Props) {
  const { sg } = props;
  if (!sg.show) return null;
  return (
    <>
      {sg.mmOpen && <MemberMenu {...props} />}
      {sg.rpOpen && <RolePickerMenu {...props} />}
      {sg.dmOpen && <DepartmentMenu {...props} />}
      {sg.dcOpen && <DepartmentColorPicker {...props} />}
      {sg.tmmOpen && <TeamMenu {...props} />}
      {sg.tpkOpen && <TeamPeoplePicker {...props} />}
      {sg.tpOpen && <TimePickerMenu {...props} />}
    </>
  );
}
