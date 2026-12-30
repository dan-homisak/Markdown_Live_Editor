import * as vscode from "vscode";
import { Choice, comparisonChoices, NO_VERSIONS, readRememberedChoice, rememberedChoice, Section, Version, Versions, versionTitle } from "../shared/comparisonChoices";
import type { StoredComparison } from "../shared/comparison";
import { GitVersions } from "./gitVersions";
import { savedTextUri, savedVersions } from "./savedVersions";

const CHOICE_KEY = "comparisonChoice";
/** So long the list stays empty for versions still being looked for. Enter would otherwise take a row that is first only for now. */
const FIRST_ROWS_WAIT_MS = 600;

interface Row extends vscode.QuickPickItem { choice?: Choice }
type Chosen = { type: "version"; version: Version } | { type: "file" } | { type: "revision"; ref: string };

const baseName = (uri: vscode.Uri): string => uri.path.split("/").pop() ?? uri.path;

/**
 * The file behind what a tab shows. A revision has the address of its file with another scheme, and what can
 * be chosen belongs to the file.
 */
export function comparedFile(shown: vscode.Uri): vscode.Uri {
  if (["file", "untitled", "vscode-remote"].includes(shown.scheme)) return shown;
  const { workspaceFolders } = vscode.workspace;
  const folder = workspaceFolders?.find(({ uri }) => shown.path.startsWith(`${uri.path}/`)) ?? workspaceFolders?.[0];
  return shown.with({ scheme: folder?.uri.scheme ?? "file", authority: folder?.uri.authority ?? "", query: "", fragment: "" });
}

/** Asks what to compare `file` with. `current` is what it is compared with now, if anything. */
export async function chooseComparison(context: vscode.ExtensionContext, file: vscode.Uri, current?: StoredComparison): Promise<StoredComparison | undefined> {
  const document = await vscode.workspace.openTextDocument(file), name = baseName(file);
  const saves = file.scheme === "untitled" ? Promise.resolve([]) : savedVersions(context.globalStorageUri, file, document.getText());
  const git = GitVersions.of(file);
  const chosen = await pick(name, current, readRememberedChoice(context.workspaceState.get(CHOICE_KEY)), async found => {
    if (document.isDirty && file.scheme !== "untitled") found({ disk: { kind: "disk", name: "Last Save" } });
    const parts = (await git)?.parts() ?? [];
    await Promise.all([saves.then(list => found({ saves: list.map(({ version }) => version) })), ...parts.map(part => part.then(found))]);
  });
  if (!chosen) return undefined;

  let original: vscode.Uri | undefined, title: string;
  if (chosen.type === "file") {
    original = await chooseFile(file);
    if (!original) return undefined;
    title = `${baseName(original)} ↔ ${name}`;
  } else {
    let version: Version | undefined;
    if (chosen.type === "version") {
      ({ version } = chosen);
      const remembered = rememberedChoice(version);
      if (remembered) await context.workspaceState.update(CHOICE_KEY, remembered);
    } else {
      version = await (await git)?.commit(chosen.ref);
      if (!version) {
        void vscode.window.showErrorMessage(`There is no commit "${chosen.ref}" in this repository.`);
        return undefined;
      }
    }
    const { kind, ref } = version;
    original = kind === "disk" ? savedTextUri(file) : kind === "save" ? (await saves).find(save => save.version.ref === ref)?.uri : (await git)?.uri(version);
    const label = versionTitle(version, Date.now());
    title = `${name} (${label}) ↔ ${name}`;
    if (!original || !await canRead(original)) {
      void vscode.window.showInformationMessage(`"${name}" does not exist in this version: ${label}.`);
      return undefined;
    }
  }
  return { original: original.toString(), modified: file.toString(), title };
}

async function canRead(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.openTextDocument(uri);
    return true;
  } catch {
    return false;
  }
}

async function chooseFile(file: vscode.Uri): Promise<vscode.Uri | undefined> {
  const chosen = await vscode.window.showOpenDialog({
    title: `Compare ${baseName(file)} with`, openLabel: "Compare", canSelectMany: false, filters: { Markdown: ["md", "markdown"] },
    defaultUri: file.scheme === "untitled" ? vscode.workspace.workspaceFolders?.[0]?.uri : vscode.Uri.joinPath(file, ".."),
  });
  return chosen?.[0];
}

/** The list opens at once and fills as the versions are found. */
function pick(
  name: string,
  current: StoredComparison | undefined,
  remembered: ReturnType<typeof readRememberedChoice>,
  find: (found: (versions: Partial<Versions>) => void) => Promise<void>,
): Promise<Chosen | undefined> {
  const list = vscode.window.createQuickPick<Row>(), opened = new Set<Section>(), now = Date.now();
  let versions: Versions = NO_VERSIONS, touched = false, waiting = true;
  const show = (): void => {
    if (waiting) return;
    const active = touched ? list.activeItems[0]?.choice : undefined;
    const rows = comparisonChoices(versions, { remembered, typed: list.value, opened, now }).map((choice): Row => {
      if (choice.type === "separator") return { label: choice.label, kind: vscode.QuickPickItemKind.Separator };
      return {
        choice, label: choice.label, description: choice.type === "version" ? choice.description : undefined,
        iconPath: choice.type === "more" ? undefined : new vscode.ThemeIcon(choice.icon),
        // What is typed is looked up as it is, so the filter has nothing to say about it.
        alwaysShow: choice.type === "revision",
      };
    });
    list.keepScrollPosition = touched;
    list.items = rows;
    const same = active && "id" in active ? rows.find(({ choice }) => choice && "id" in choice && choice.id === active.id) : undefined;
    if (same) list.activeItems = [same];
  };
  return new Promise(resolve => {
    let result: Chosen | undefined, open = true;
    list.title = `Compare ${name} with`;
    list.placeholder = current ? `Now: ${current.title}` : "Choose a version, or type to search saves, commits, branches and tags";
    list.matchOnDescription = true;
    list.busy = true;
    list.onDidChangeValue(show);
    // Rows that come later must not move the one someone went to. The first row is where the list starts by itself.
    list.onDidChangeActive(items => { touched = items.length > 0 && items[0] !== list.items.find(({ choice }) => choice); });
    list.onDidAccept(() => {
      const choice = list.selectedItems[0]?.choice ?? list.activeItems[0]?.choice;
      if (!choice || choice.type === "separator") return;
      if (choice.type === "more") {
        opened.add(choice.section);
        const from = comparisonChoices(versions, { remembered, typed: list.value, opened: new Set([...opened].filter(section => section !== choice.section)), now });
        const place = from.findIndex(row => row.type === "more" && row.section === choice.section);
        touched = false;
        show();
        list.keepScrollPosition = true;
        if (list.items[place]) { list.activeItems = [list.items[place]]; touched = true; }
        return;
      }
      result = choice.type === "version" ? { type: "version", version: choice.version } : choice.type === "file" ? { type: "file" } : { type: "revision", ref: choice.ref };
      list.hide();
    });
    const start = (): void => { waiting = false; if (open) show(); };
    const timer = setTimeout(start, FIRST_ROWS_WAIT_MS);
    list.onDidHide(() => { open = false; clearTimeout(timer); list.dispose(); resolve(result); });
    list.show();
    find(found => { if (open) { versions = { ...versions, ...found }; show(); } })
      .catch(() => {})
      .finally(() => { clearTimeout(timer); start(); if (open) list.busy = false; });
  });
}
