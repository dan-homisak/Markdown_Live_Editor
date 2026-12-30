import * as vscode from "vscode";
import { readSavedEntries, savedVersionsFolder, Version } from "../shared/comparisonChoices";

export const SAVED_TEXT_SCHEME = "markdown-live-saved";
export const LOCAL_HISTORY_SCHEME = "vscode-local-history";

/** The text of a file on disk, for a document with changes that are not saved. */
export function savedTextUri(document: vscode.Uri): vscode.Uri {
  return document.with({ scheme: SAVED_TEXT_SCHEME, authority: "", query: document.toString(), fragment: "" });
}

export class SavedTextProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  public readonly onDidChange = this.changed.event;
  private readonly watchers = new Map<string, vscode.Disposable>();
  private readonly disposables: vscode.Disposable[];

  public constructor() {
    this.disposables = [
      this.changed,
      vscode.workspace.registerTextDocumentContentProvider(SAVED_TEXT_SCHEME, this),
      vscode.workspace.onDidCloseTextDocument(({ uri }) => {
        this.watchers.get(uri.toString())?.dispose();
        this.watchers.delete(uri.toString());
      }),
    ];
  }

  public async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const file = vscode.Uri.parse(uri.query, true), key = uri.toString();
    const text = await vscode.workspace.decode(await vscode.workspace.fs.readFile(file), { uri: file });
    if (!this.watchers.has(key)) {
      const { path } = file, slash = path.lastIndexOf("/");
      // A name can hold characters that mean something in a pattern, so every change in the folder is looked at.
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(file.with({ path: path.slice(0, slash) || "/" }), "*"));
      const fire = (other: vscode.Uri): void => { if (other.toString() === file.toString()) this.changed.fire(uri); };
      this.watchers.set(key, vscode.Disposable.from(watcher, watcher.onDidChange(fire), watcher.onDidCreate(fire)));
    }
    return text;
  }

  public dispose(): void {
    vscode.Disposable.from(...this.disposables, ...this.watchers.values()).dispose();
    this.watchers.clear();
  }
}

const SOURCE_LENGTH = 80;
/** VS Code keeps an identifier for its own reasons to save, and a text for those of extensions. */
function sourceName(source: string | undefined): string {
  if (source === "undoRedo.source") return "Undo / Redo";
  if (!source || /^[\w.]+\.source$/u.test(source)) return "File Saved";
  const line = source.trim().split(/\r?\n/u, 1)[0];
  return line.length > SOURCE_LENGTH ? `${line.slice(0, SOURCE_LENGTH - 1).trimEnd()}…` : line;
}

interface SavedVersion { version: Version; uri: vscode.Uri }

/**
 * The saves VS Code keeps of a file, the ones its Timeline shows. No API lists them, so its own listing is read.
 * Where there is none, as in a remote window or after a change of its form, the file has no saves to offer.
 */
export async function savedVersions(storage: vscode.Uri, file: vscode.Uri, text: string): Promise<SavedVersion[]> {
  const address = file.toString(), folder = savedVersionsFolder(address);
  // The storage of an extension is in the user's folder, or in the folder of a profile within it.
  for (const up of [["..", ".."], ["..", "..", "..", ".."]]) {
    const home = vscode.Uri.joinPath(storage, ...up, "History", folder);
    let entries;
    try {
      entries = readSavedEntries(new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(home, "entries.json"))), address);
    } catch { continue; }
    const saves = entries.map(({ id, time, source }): SavedVersion => {
      const location = vscode.Uri.joinPath(home, id);
      return {
        version: { kind: "save", ref: id, name: sourceName(source), time },
        uri: file.with({ scheme: LOCAL_HISTORY_SCHEME, query: JSON.stringify({ location: location.toString(true), associatedResource: file.toString(true) }) }),
      };
    });
    // The newest save is most often what is on show, and then there is nothing to compare.
    if (saves.length && await isText(vscode.Uri.joinPath(home, entries[0].id), file, text)) saves.shift();
    return saves;
  }
  return [];
}

async function isText(saved: vscode.Uri, file: vscode.Uri, text: string): Promise<boolean> {
  try {
    return await vscode.workspace.decode(await vscode.workspace.fs.readFile(saved), { uri: file }) === text;
  } catch {
    return false;
  }
}
