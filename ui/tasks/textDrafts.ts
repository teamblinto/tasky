// Text drafts for task fields that aren't collaborative (prototype
// model/drafts.js editText / commitText; feature-inventory §2.11): the task
// name and the Blocked reason (the description is collaborative since
// Phase 8, architecture.md §7). A draft is
// kept in the UI state, committed on blur or 30 s after the last keystroke,
// and kept (with an error under the name) when it can't be saved: the task
// is gone, the name is blank, or someone else changed the field since the
// draft started. The unsaved-changes guard counts drafts as unsaved.
import { detailMutation } from "@/lib/taskDetail";
import type { Mutation } from "@/lib/store";
import type { Snapshot } from "@/server/snapshot";
import type { TextDraft, UiState } from "@/ui/shell/viewModel";
import type { TextField } from "./detailValues";
import type { TaskActs } from "./taskActs";

export const DRAFT_DELAY_MS = 30_000;
export const DRAFT_ERRORS = {
  gone: "This task is no longer available to edit.",
  blank: "Task name cannot be empty.",
  conflict: "Someone changed this field while you were editing. Your draft is kept; discard it to use the latest version.",
} as const;

/** The saved value of a field, or undefined when it isn't loaded (a detail not read yet). */
export function savedText(s: Snapshot, id: string, field: TextField): string | undefined {
  if (field === "name") return s.tasks[id]?.name;
  const d = s.details?.[id];
  return d ? d.blockNote : undefined;
}

export type CommitResult = { ok: true; write?: { id: string; field: TextField; value: string } } | { ok: false; error: string };

/**
 * Whether draft `key` can be committed now (drafts.js:195-326), and what to
 * write. Pure: the caller applies it.
 */
export function checkCommit(s: Snapshot, key: string, draft: TextDraft | undefined): CommitResult {
  if (!draft) return { ok: true };
  const [id, field] = key.split(":") as [string, TextField];
  if (!s.tasks[id]) return { ok: false, error: DRAFT_ERRORS.gone };
  if (field === "name" && !draft.value.trim()) return { ok: false, error: DRAFT_ERRORS.blank };
  const saved = savedText(s, id, field) ?? draft.base;
  if (saved !== draft.base && saved !== draft.value) return { ok: false, error: DRAFT_ERRORS.conflict };
  if (saved === draft.value) return { ok: true };
  // A Blocked reason is kept for a Blocked task only (the server refuses it otherwise).
  if (field === "blockNote" && s.tasks[id].status !== "blocked") return { ok: true };
  return { ok: true, write: { id, field, value: field === "name" ? draft.value.trim() : draft.value } };
}

export function textDrafts(deps: { getUi: () => UiState; setUi: (patch: Partial<UiState>) => void; getServer: () => Snapshot; acts: TaskActs; mutate: (m: Mutation<Snapshot>) => void }) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const clear = (key: string) => {
    clearTimeout(timers.get(key));
    timers.delete(key);
  };
  const drop = (key: string) => {
    clear(key);
    const all = { ...deps.getUi().textDrafts };
    delete all[key];
    return all;
  };
  const commit = (key: string): boolean => {
    const ui = deps.getUi();
    const res = checkCommit(deps.getServer(), key, ui.textDrafts[key]);
    if (!res.ok) {
      clear(key);
      deps.setUi({ textDraftError: res.error });
      return false;
    }
    if (res.write) {
      const { id, field, value } = res.write;
      if (field === "name") deps.acts.rename(id, value);
      else deps.mutate(detailMutation(deps.getServer().me.id, "task.setText", { id, field, html: value }));
    }
    deps.setUi({ textDrafts: drop(key), textDraftError: "" });
    return true;
  };
  return {
    /** A keystroke: store the draft (or drop it when it equals the saved value) and restart its 30 s timer. */
    edit(id: string, field: TextField, value: string) {
      const key = `${id}:${field}`;
      const ui = deps.getUi();
      const saved = savedText(deps.getServer(), id, field) ?? "";
      const cur = ui.textDrafts[key];
      if (value === saved && (!cur || cur.base === saved)) {
        deps.setUi({ textDrafts: drop(key), textDraftError: "" });
        return;
      }
      deps.setUi({ textDrafts: { ...ui.textDrafts, [key]: { value, base: cur?.base ?? saved, editedAt: Date.now() } }, textDraftError: "" });
      clear(key);
      timers.set(key, setTimeout(() => commit(key), DRAFT_DELAY_MS));
    },
    commit,
    value: (id: string, field: TextField, saved: string) => deps.getUi().textDrafts[`${id}:${field}`]?.value ?? saved,
    /** Save every draft (the guard's Save); false when one couldn't be. */
    commitAll: () => Object.keys(deps.getUi().textDrafts).map(commit).every(Boolean),
    discardAll() {
      for (const key of timers.keys()) clear(key);
      deps.setUi({ textDrafts: {}, textDraftError: "" });
    },
    stop() {
      for (const key of [...timers.keys()]) clear(key);
    },
  };
}

export type TextDrafts = ReturnType<typeof textDrafts>;
