"use client";

// Prototype components/views/CreateTaskProjectMenu.jsx: Create task's
// "Create in" menu, a searchable list of spaces and their projects, or "No
// projects yet". Markup verbatim.
import { Fragment, type MouseEvent } from "react";
import { useMenuKeys } from "@/ui/hooks/useMenuKeys";
import { usePopoverPosition } from "@/ui/hooks/usePopoverPosition";
import { IconBoard2, IconCheck } from "@/ui/icons";
import { ProjectSearchList } from "@/ui/ProjectSearch";
import type { CtVals } from "./dialogValues";

export function CreateTaskProjectMenu({ v: e }: { v: { ct: CtVals; closeMenus: () => void; stop: (event: MouseEvent) => void } }) {
  const { ref: tRef, style: tStyle } = usePopoverPosition(e.ct.projAnchor, e.ct.projOpen);
  // The search field keeps its own keys (ProjectSearch); Escape and Tab close.
  const onKeyDown = useMenuKeys(tRef, { close: e.closeMenus, trigger: e.ct.projAnchor, open: !!e.ct.projOpen });
  return (
    <Fragment>
      {!!e.ct.projOpen && (
        <Fragment>
          <div
            className="zt-popover absolute [z-index:50] [width:260px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:6px] flex flex-col [gap:2px] font-sans"
            ref={tRef}
            style={tStyle}
            role="menu"
            aria-label="Choose project"
            onClick={e.stop}
            onKeyDown={onKeyDown}
          >
            {!!e.ct.noProjects && (
              <div className="flex flex-col [gap:8px] [padding:10px_8px_8px]">
                <span className="[font-size:13px] font-semibold [color:#111827]">No projects yet</span>
                <span className="[font-size:12px] [line-height:18px] [color:#6B7280]">
                  {e.ct.canCreateProject ? "Tasks live in projects. Create one first, then add your task." : "You're not in any projects yet. Ask a manager to add you to one."}
                </span>
                {!!e.ct.canCreateProject && (
                  <button
                    className="zt-primary [align-self:flex-start] [height:32px] [margin-top:2px] [padding:0_12px] [border:0] [border-radius:8px] [background:#0070C9] font-sans [font-size:13px] font-medium [color:#FFFFFF] cursor-pointer"
                    type="button"
                    role="menuitem"
                    onClick={e.ct.createFirst}
                  >
                    {e.ct.createFirstLabel}
                  </button>
                )}
              </div>
            )}
            {!e.ct.noProjects && (
              <ProjectSearchList
                groups={e.ct.spaces}
                visible={tStyle.visibility === "visible"}
                row={(i, r) => (
                  <button
                    className="zt-opt [height:32px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] font-sans [font-size:13px] [color:#374151] text-left cursor-pointer"
                    {...r}
                    type="button"
                    role="menuitemradio"
                    aria-checked={i.checkedStr}
                    onClick={i.pick}
                  >
                    <IconBoard2 />
                    <span className="grow min-w-0 whitespace-nowrap overflow-hidden text-ellipsis">{i.name}</span>
                    {!!i.checked && (
                      <Fragment>
                        <IconCheck />
                      </Fragment>
                    )}
                  </button>
                )}
              />
            )}
          </div>
        </Fragment>
      )}
    </Fragment>
  );
}
