// Selectors for the app shell. They replace the prototype's renderVals()
// fields (TaskyModelBase.js) and return the same literal values for the same
// data; the selector-parity runner (parity/selectors) checks them on the seed.
// Phase 2 defines the client store; until then a selector takes the smallest
// shape it needs.

export type WorkspaceSettingsView = { settings: { company?: string | null } };

/** Sidebar workspace name (renderVals `coName`, TMB:12927). */
export function selectCompanyName(workspace: WorkspaceSettingsView): string {
  return (workspace.settings.company || "").trim() || "Set agency name";
}
