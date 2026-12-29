import * as fs from "node:fs";
import * as vscode from "vscode";

/**
 * - `readOnly`: the stock editor refuses to edit this document.
 * - `locked`: the file has no write permission. The stock editor lets it be
 *   edited and asks when it is saved, unless `files.readonlyFromPermissions`
 *   is on. Commands that would only fail later are switched off.
 * - `editable`: nothing is known against it. The WorkspaceEdit has the last word.
 *
 * A session's own choice ("Set Active Editor Read-only in Session") is not
 * visible to an extension.
 */
export type DocumentAccess = "editable" | "locked" | "readOnly";

/** The settings below, for a configuration listener. */
export const DOCUMENT_ACCESS_SETTINGS = ["files.readonlyInclude", "files.readonlyExclude", "files.readonlyFromPermissions"] as const;

/** The same order as the workbench: file system, configured patterns, permissions. */
export async function readDocumentAccess(document: vscode.TextDocument): Promise<DocumentAccess> {
  const { uri } = document;
  const writable = vscode.workspace.fs.isWritableFileSystem(uri.scheme);
  // Unknown means that no file system has this document: an extension only provides its text.
  if (writable === false || (writable === undefined && uri.scheme !== "untitled")) return "readOnly";
  const configuration = vscode.workspace.getConfiguration("files", uri);
  if (matchesAny(document, configuration.get("readonlyInclude", {})))
    return matchesAny(document, configuration.get("readonlyExclude", {})) ? "editable" : "readOnly";
  let readOnly = false;
  try {
    const { permissions } = await vscode.workspace.fs.stat(uri);
    readOnly = permissions !== undefined && (permissions & vscode.FilePermission.Readonly) !== 0;
  } catch {
    // Untitled documents and some file systems may not expose a FileStat.
    // Unknown permission is left to the authoritative WorkspaceEdit result.
  }
  if (readOnly) return "readOnly";
  if (uri.scheme === "file") {
    try {
      await fs.promises.access(uri.fsPath, fs.constants.W_OK);
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EACCES" || code === "EPERM" || code === "EROFS")
        return configuration.get<boolean>("readonlyFromPermissions", false) ? "readOnly" : "locked";
    }
  }
  return "editable";
}

/** Patterns are relative to the workspace folder, or match the whole path. */
function matchesAny(document: vscode.TextDocument, patterns: Record<string, unknown> | undefined): boolean {
  const enabled = Object.entries(patterns ?? {}).filter(([, value]) => value === true).map(([pattern]) => pattern);
  if (!enabled.length) return false;
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  return enabled.some(pattern => vscode.languages.match({ pattern }, document) > 0 ||
    folder !== undefined && vscode.languages.match({ pattern: new vscode.RelativePattern(folder, pattern) }, document) > 0);
}
