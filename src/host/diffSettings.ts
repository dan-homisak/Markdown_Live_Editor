import * as vscode from "vscode";

/** Changes a setting of the stock diff where it is set already, or for the user, as the stock commands do. */
async function update(name: string, value: boolean, resource: vscode.Uri | undefined): Promise<void> {
  const settings = vscode.workspace.getConfiguration("diffEditor", resource), known = settings.inspect<boolean>(name);
  const target = known?.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder
    : known?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  // A default is not written down. In a workspace it can stand against the user's own value.
  await settings.update(name, target === vscode.ConfigurationTarget.Global && value === known?.defaultValue ? undefined : value, target);
}

/** The stock commands for the look of a comparison. Both kinds of comparison follow the same settings. */
export const diffSettingCommands: Record<string, (resource: vscode.Uri | undefined) => Promise<void>> = {
  toggleInlineView: resource => update("renderSideBySide", !vscode.workspace.getConfiguration("diffEditor", resource).get<boolean>("renderSideBySide", true), resource),
  diffViewInline: resource => update("renderSideBySide", false, resource),
  diffViewSideBySide: async resource => {
    await update("renderSideBySide", true, resource);
    await update("useInlineViewWhenSpaceIsLimited", false, resource);
  },
  diffViewAutomatic: async resource => {
    await update("renderSideBySide", true, resource);
    await update("useInlineViewWhenSpaceIsLimited", true, resource);
  },
  toggleCollapseUnchangedRegions: resource =>
    update("hideUnchangedRegions.enabled", !vscode.workspace.getConfiguration("diffEditor", resource).get<boolean>("hideUnchangedRegions.enabled", false), resource),
};
