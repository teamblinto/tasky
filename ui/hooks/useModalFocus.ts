"use client";
import { useEffect } from "react";

// Focus for modal dialogs, app-wide (mounted once): when an `aria-modal`
// dialog opens, focus moves into it (its first field, else the dialog
// itself); Tab cycles inside the top one (and its popups); when the last one
// closes, focus goes back to what had it before. One global observer over
// #root, not per-dialog logic. Port of the prototype's hooks/useModalFocus.js.

const MODAL = '[aria-modal="true"]';
const FIRST_FIELD = 'input:not([type="hidden"]), textarea, [data-rte][contenteditable="true"]';
const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), textarea:not(:disabled), select:not(:disabled), [tabindex="0"], [data-rte][contenteditable="true"]';

export function useModalFocus(): void {
  useEffect(() => {
    let modal: HTMLElement | null = null;
    let returnTo: HTMLElement | null = null;
    // Whether the page's modals may have changed since `update` last looked (a
    // node holding one came or went, or an aria-modal attribute changed), so
    // most updates skip querying the whole document.
    let dirty = true;
    const markDirty = (records: MutationRecord[]) => {
      for (const record of records) {
        if (record.type === "attributes") {
          dirty = true;
          return;
        }
        for (const nodes of [record.addedNodes, record.removedNodes]) {
          for (const node of nodes) {
            if (node.nodeType === 1 && ((node as Element).matches(MODAL) || (node as Element).querySelector(MODAL))) {
              dirty = true;
              return;
            }
          }
        }
      }
    };
    const modalWatch = new MutationObserver(markDirty);
    modalWatch.observe(document, { childList: true, subtree: true, attributeFilter: ["aria-modal"] });

    const update = () => {
      markDirty(modalWatch.takeRecords());
      if (!dirty) {
        return;
      }
      dirty = false;
      const top = [...document.querySelectorAll<HTMLElement>(MODAL)].at(-1) || null;
      if (top === modal) {
        return;
      }
      if (!top && returnTo?.isConnected) {
        returnTo.focus();
      }
      if (top && !modal) {
        returnTo = document.activeElement as HTMLElement | null;
      }
      modal = top;
      if (top && !top.contains(document.activeElement)) {
        const field = top.dataset.initialFocus === "container" ? null : top.querySelector<HTMLElement>(FIRST_FIELD);
        if (field) {
          field.focus({ preventScroll: true });
        } else {
          top.setAttribute("tabindex", "-1");
          top.focus({ preventScroll: true });
        }
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.defaultPrevented || !modal || document.querySelector("[data-unsaved-dialog]")) {
        return;
      }
      const current = modal;
      // Popups outside the modal count only while shown (hidden ones, like a
      // closed slash menu kept in the page, would leave nothing to cycle).
      const focusables = (container: Element) =>
        [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
          (el) => el.getClientRects().length && !el.closest("[hidden], [inert]"),
        );
      // ...and only while on top: a dialog under the modal (like Log time
      // under the time entry editor) isn't one of its popups.
      const onTop = (el: Element) => {
        const rect = el.getBoundingClientRect();
        const x0 = Math.max(rect.left, 0);
        const x1 = Math.min(rect.right, window.innerWidth);
        const y0 = Math.max(rect.top, 0);
        const y1 = Math.min(rect.bottom, window.innerHeight);
        const hit = x1 > x0 && y1 > y0 ? document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2) : null;
        return !hit || el.contains(hit);
      };
      let scope: Element =
        [...document.querySelectorAll('[role="menu"], [role="listbox"], [role="dialog"]')]
          .filter((el) => !current.contains(el) && el !== current && el.getClientRects().length && onTop(el))
          .at(-1) || current;
      let list = focusables(scope);
      if (!list.length && scope !== current) {
        // A popup with nothing focusable (e.g. "No results"): the modal's own.
        scope = current;
        list = focusables(scope);
      }
      if (!list.length) {
        return;
      }
      const active = document.activeElement;
      // The Undo toast (outside the modal) joins the cycle while it shows, so
      // its Undo stays reachable.
      const toast = scope === current && document.querySelector(".zt-undo-toast");
      const extra = toast && !current.contains(toast) && onTop(toast) ? focusables(toast) : [];
      if (extra.length) {
        const cycle = [...list, ...extra];
        const at = cycle.indexOf(active as HTMLElement);
        if (at < 0 && active !== scope && scope.contains(active)) {
          return;
        }
        event.preventDefault();
        cycle[
          at < 0 ? (event.shiftKey ? cycle.length - 1 : 0) : (at + (event.shiftKey ? -1 : 1) + cycle.length) % cycle.length
        ].focus();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      if (event.shiftKey && (active === scope || active === first || !scope.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === scope || active === last || !scope.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    const rootWatch = new MutationObserver(update);
    const root = document.getElementById("root");
    if (root) {
      rootWatch.observe(root, { childList: true, subtree: true });
    }
    document.addEventListener("keydown", onKeyDown);
    update();
    return () => {
      rootWatch.disconnect();
      modalWatch.disconnect();
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);
}
