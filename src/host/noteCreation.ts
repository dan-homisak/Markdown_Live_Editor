import { mkdir, writeFile } from "fs/promises";
import * as path from "path";
import * as vscode from "vscode";
import { formatDate } from "../shared/dateFormat";
import { parseNaturalDate } from "../shared/naturalDates";
import { folderSegments, newNoteFolder } from "../shared/newNotes";
import { cleanNotePath, notePathProblem, NoteTitleTemplate } from "../shared/noteTitles";
import { configuredDates, configuredNoteTitles, countsNotes, noteTitleContext, writeNoteTitles } from "./noteTitles";
import { pathInFolder, WorkspaceNoteIndex } from "./workspaceNoteIndex";

/** Creating notes: empty Markdown files inside a workspace folder, never over a file that is there. */

export const WINDOWS = process.platform === "win32";
const INDEX_USER = "new-note";

const setting = (uri: vscode.Uri | undefined, name: string): string => {
  const value = vscode.workspace.getConfiguration("markdownLiveRenderTables", uri).get<unknown>(name);
  return typeof value === "string" ? value : "";
};
export const newNotesFolder = (uri: vscode.Uri | undefined): string => setting(uri, "newNotes.folder");

const noteUri = (folder: vscode.WorkspaceFolder, note: string): vscode.Uri => vscode.Uri.joinPath(folder.uri, ...`${note}.md`.split("/"));

async function exists(uri: vscode.Uri): Promise<boolean> {
  try { await vscode.workspace.fs.stat(uri); return true; }
  catch (error) {
    if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return false;
    throw error;
  }
}

/**
 * Creates the note at a path inside the folder, given without `.md`, with the
 * folders it needs. A file that is already there is left as it is, and
 * `created` is false.
 */
export async function createNote(folder: vscode.WorkspaceFolder, note: string): Promise<{ uri: vscode.Uri; created: boolean }> {
  const uri = noteUri(folder, note);
  if (await exists(uri)) return { uri, created: false };
  if (uri.scheme !== "file") {
    await vscode.workspace.fs.writeFile(uri, new Uint8Array());
    return { uri, created: true };
  }
  await mkdir(path.dirname(uri.fsPath), { recursive: true });
  try { await writeFile(uri.fsPath, "", { flag: "wx" }); }
  catch (error) {
    // It appeared since it was looked for: the disk itself refuses to write over it.
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return { uri, created: false };
    throw error;
  }
  return { uri, created: true };
}

/** The workspace folder a command works in: the one of `near`, the only one, or the one that is picked. */
async function chooseFolder(near: vscode.Uri | undefined): Promise<vscode.WorkspaceFolder | undefined> {
  const own = near && vscode.workspace.getWorkspaceFolder(near), folders = vscode.workspace.workspaceFolders ?? [];
  if (own) return own;
  if (!folders.length) void vscode.window.showInformationMessage("Open a folder first: notes are created inside it.");
  return folders.length > 1 ? vscode.window.showWorkspaceFolderPick({ placeHolder: "The folder for the note" }) : folders[0];
}

async function isFolder(uri: vscode.Uri): Promise<boolean> {
  return ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory) !== 0;
}

/** Picks a template and writes its title now. Undefined when none was picked; empty when there are none. */
async function chooseTitle(root: vscode.WorkspaceFolder, into: vscode.Uri, templates: readonly NoteTitleTemplate[], index: WorkspaceNoteIndex): Promise<string | undefined> {
  if (!templates.length) return "";
  const written = async () => {
    try {
      const notes = templates.some(countsNotes) ? await index.for(noteUri(root, "note"), INDEX_USER)?.listed : undefined;
      return writeNoteTitles(templates, noteTitleContext(root.uri, { folder: into }, notes));
    } finally { index.release(INDEX_USER); }
  };
  if (templates.length === 1) return (await written())[0]?.title ?? "";
  const items = written().then(titles => titles.length ? titles.map(({ name, title }): vscode.QuickPickItem & { title: string } => ({ label: name, description: title, title }))
    : [{ label: "Empty Name", description: "No template writes a title here", title: "" }]);
  const picked = await vscode.window.showQuickPick(items,
    { title: "New Note", placeHolder: "The template for the note's title" });
  return picked?.title;
}

/**
 * Asks for the name of a new note, filled in from a template, and creates it.
 * `target` is what the Explorer was asked on; without it the note goes where
 * new notes go. Gives the note to open.
 */
export async function newNoteFromTitle(index: WorkspaceNoteIndex, active: vscode.Uri | undefined, target?: vscode.Uri, template?: string): Promise<vscode.Uri | undefined> {
  const root = await chooseFolder(target ?? active);
  if (!root) return undefined;
  const all = configuredNoteTitles(root.uri), wanted = template?.trim().toLowerCase();
  const templates = wanted === undefined ? all : all.filter(({ name }) => name.toLowerCase() === wanted);
  if (wanted !== undefined && !templates.length) {
    void vscode.window.showInformationMessage(`There is no note title template named “${template!.trim().slice(0, 60)}”.`);
    return undefined;
  }
  let into: string[] | null;
  if (target) {
    const inside = pathInFolder(root, target)?.split("/").filter(Boolean) ?? [];
    into = await isFolder(target) ? inside : inside.slice(0, -1);
  } else into = newNoteFolder(active && pathInFolder(root, active) || "", newNotesFolder(root.uri));
  if (!into) {
    void vscode.window.showWarningMessage("The setting for the folder of new notes names no folder in this workspace folder.");
    return undefined;
  }
  const folder = into, title = await chooseTitle(root, vscode.Uri.joinPath(root.uri, ...folder), templates, index);
  if (title === undefined) return undefined;
  const place = (value: string): string => [...folder, cleanNotePath(value)].join("/");
  const typed = await vscode.window.showInputBox({
    title: "New Note", prompt: `The name of the note, in ${[root.name, ...folder].join("/")}`, value: title, valueSelection: [title.length, title.length],
    validateInput: async value => {
      const problem = notePathProblem(cleanNotePath(value), WINDOWS);
      if (problem) return problem;
      return await exists(noteUri(root, place(value))).catch(() => false) ? "A note with this name is already there." : undefined;
    },
  });
  if (typed === undefined) return undefined;
  const { uri, created } = await createNote(root, place(typed));
  if (!created) void vscode.window.showInformationMessage("A note with this name was already there. It is shown as it is.");
  return uri;
}

interface DayItem extends vscode.QuickPickItem { readonly date?: Date }

/** Asks for a day in words. Typing narrows the usual three, or names any other. */
function pickDay(read: (words: string) => Date | undefined, name: (date: Date) => string): Promise<Date | undefined> {
  return new Promise(resolve => {
    const pick = vscode.window.createQuickPick<DayItem>();
    const day = (label: string): DayItem | undefined => { const date = read(label); return date && { label, description: name(date), date, alwaysShow: true }; };
    const show = (value: string): void => {
      const typed = value.trim(), usual = ["Today", "Yesterday", "Tomorrow"].filter(each => each.toLowerCase().includes(typed.toLowerCase()));
      const own = typed && !usual.some(each => each.toLowerCase() === typed.toLowerCase()) ? day(typed) : undefined;
      const items = [own, ...usual.map(day)].filter(item => item !== undefined);
      pick.items = items.length ? items : [{ label: `“${typed.slice(0, 60)}” is not a date`, alwaysShow: true }];
    };
    pick.title = "Open Daily Note";
    pick.placeholder = "A day: today, next friday, 2027-01-15";
    pick.onDidChangeValue(show);
    pick.onDidAccept(() => { const date = pick.selectedItems[0]?.date; if (date) { resolve(date); pick.hide(); } });
    pick.onDidHide(() => { resolve(undefined); pick.dispose(); });
    show("");
    pick.show();
  });
}

/** The note of a day, created when it is not there. `words` name the day; without them it is asked for. */
export async function dailyNote(active: vscode.Uri | undefined, words?: string): Promise<vscode.Uri | undefined> {
  const root = await chooseFolder(active);
  if (!root) return undefined;
  const { weekStart } = configuredDates(root.uri), format = setting(root.uri, "dailyNotes.format").trim() || "YYYY-MM-DD";
  const folder = folderSegments(setting(root.uri, "dailyNotes.folder"));
  const name = (date: Date): string => cleanNotePath(formatDate(date, format, weekStart));
  const read = (text: string): Date | undefined => parseNaturalDate(text, { now: new Date(), weekStart })?.date;
  const date = words === undefined ? await pickDay(read, name) : read(words);
  if (!date) {
    if (words !== undefined) void vscode.window.showInformationMessage(`“${words.trim().slice(0, 60)}” is not a date.`);
    return undefined;
  }
  const note = [...folder ?? [], name(date)].join("/"), problem = folder ? notePathProblem(note, WINDOWS) : "The folder is not one inside this workspace folder.";
  if (problem) { void vscode.window.showWarningMessage(`The settings for daily notes name no note. ${problem}`); return undefined; }
  return (await createNote(root, note)).uri;
}
