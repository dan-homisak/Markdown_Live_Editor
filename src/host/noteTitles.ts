import * as vscode from "vscode";
import { markdownRenderingParser } from "../editor/markdown/markdownSyntax";
import { DateSettings, DEFAULT_DATE_SETTINGS, normalizeDateSettings } from "../shared/dateSuggestions";
import { noteProperties } from "../shared/noteMetadata";
import { expandNoteTitle, NoteTitleContext, NoteTitleTemplate, noteTitleTemplates } from "../shared/noteTitles";
import { WikiNoteIndex } from "../shared/wikiLinkResolution";

/** The settings for dates and note titles, and the titles written from them. */

const configuration = (uri: vscode.Uri | undefined): vscode.WorkspaceConfiguration =>
  vscode.workspace.getConfiguration("markdownLiveRenderTables", uri);

export function configuredDates(uri: vscode.Uri | undefined): DateSettings {
  const settings = configuration(uri);
  return normalizeDateSettings(Object.fromEntries(Object.keys(DEFAULT_DATE_SETTINGS).map(name => [name, settings.get(`dates.${name}`)])));
}

export function configuredNoteTitles(uri: vscode.Uri | undefined): NoteTitleTemplate[] {
  const settings = configuration(uri);
  return noteTitleTemplates(settings.get("noteTitles.templates"), settings.get("noteTitles.shortcuts"));
}

/** Whether a template counts the notes of the folder, which must then have been listed. */
export const countsNotes = (template: NoteTitleTemplate): boolean => /\{\{\s*number\b/iu.test(template.title);

/** The text of the nearest heading that starts above `line`. */
function headingAbove(text: string, line: number): string | undefined {
  let end = 0;
  for (let each = 0; each < line; each++) {
    const next = text.indexOf("\n", end);
    if (next < 0) { end = text.length; break; }
    end = next + 1;
  }
  let heading: string | undefined;
  markdownRenderingParser.parse(text).iterate({ to: end, enter(node) {
    if (!/^(?:ATX|Setext)Heading\d$/u.test(node.name)) return node.name !== "FencedCode";
    if (node.from < end) {
      heading = text.slice(node.from, node.to).split("\n")[0].replace(/^#{1,6}\s+/u, "").replace(/\s+#+\s*$/u, "").replace(/[*_~`]/gu, "").trim();
    }
    return false;
  } });
  return heading;
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/**
 * What a template can name, read when it does. `text` is the note being written
 * in; from the Explorer there is none, and what depends on it is left out.
 */
export function noteTitleContext(uri: vscode.Uri | undefined, at: { text?: string; line?: number; selection?: string; folder?: vscode.Uri },
    notes: WikiNoteIndex | undefined): NoteTitleContext {
  const dates = configuredDates(uri), folder = at.folder ?? uri?.with({ path: uri.path.slice(0, Math.max(1, uri.path.lastIndexOf("/"))) });
  return {
    now: new Date(), weekStart: dates.weekStart, dateFormat: dates.format, timeFormat: dates.timeFormat,
    title: at.text === undefined || !uri ? undefined : nameOf(uri.path).replace(/\.(?:md|markdown)$/iu, ""),
    folder: folder && nameOf(folder.path), workspace: uri && vscode.workspace.getWorkspaceFolder(uri)?.name,
    get heading() { return at.text === undefined ? undefined : headingAbove(at.text, at.line ?? 0); },
    get properties() { return at.text === undefined ? undefined : noteProperties(at.text); },
    selection: at.selection,
    get noteNames() { return notes?.complete ? notes.paths.filter(path => /\.md$/iu.test(path)).map(path => nameOf(path).slice(0, -3)) : undefined; },
  };
}

export interface WrittenNoteTitle { readonly name: string; readonly title: string }

/** The titles the templates write now, without those that come out empty or count notes that are not all known: a number in use is no new title. */
export function writeNoteTitles(templates: readonly NoteTitleTemplate[], context: NoteTitleContext): WrittenNoteTitle[] {
  const usable = context.noteNames ? templates : templates.filter(each => !countsNotes(each));
  return usable.map(({ name, title }) => ({ name, title: expandNoteTitle(title, context) })).filter(({ title }) => title.trim());
}
