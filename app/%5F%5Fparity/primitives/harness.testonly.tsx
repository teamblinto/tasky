"use client";

import { useState } from "react";
import { moveItem } from "@/lib/sortable";
import { SelectMenu } from "@/ui/SelectMenu";
import { SortableList } from "@/ui/SortableList";

const ROWS = ["Website Development", "Mobile App", "Brand Refresh", "Marketing Site"];

export function PrimitivesHarness() {
  const [rows, setRows] = useState(ROWS);
  const [pick, setPick] = useState<string | null>("b");
  return (
    <main data-zt-root="1" className="font-sans [padding:24px] flex flex-col [gap:24px] [width:260px]">
      <SortableList className="flex flex-col [gap:2px]" data-harness="sortable" onReorder={(from, to) => setRows((r) => moveItem(r, from, to))}>
        {rows.map((name) => (
          <div key={name} className="zt-nav zt-pjrow relative flex items-center [gap:2px] [height:32px]" data-sort-id={name}>
            <button type="button" data-sort-handle={true} aria-keyshortcuts="ArrowUp ArrowDown" aria-label={"Drag to reorder " + name}>
              ⋮⋮
            </button>
            <span className="zt-project">{name}</span>
          </div>
        ))}
      </SortableList>
      <SelectMenu
        label="Pick one"
        value={pick}
        onPick={setPick}
        options={[
          { id: "a", name: "Alpha" },
          { id: "b", name: "Bravo" },
          { id: "c", name: "Charlie" },
        ]}
      />
    </main>
  );
}
