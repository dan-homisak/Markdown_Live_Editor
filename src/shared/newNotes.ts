import { MONTHS, WEEKDAYS } from "./dateFormat";
import { cleanNotePath, notePathProblem } from "./noteTitles";
import { normalizeSegments } from "./wikiLinkResolution";

/** Where a new note goes. Paths are inside the workspace folder, with forward slashes and without `.md`. */
export type NewNotePath = { readonly path: string } | { readonly problem: string };

/** The folder a setting names, from the root of the workspace folder; null when it is not one inside it. */
export function folderSegments(setting: string): string[] | null {
  const written = setting.trim().replaceAll("\\", "/").replace(/^\/+|\/+$/gu, "");
  return written ? normalizeSegments(written.split("/")) : [];
}

/** The folder for a note that names none: the one the setting gives, or when it is empty the one of the note being written. */
export function newNoteFolder(sourcePath: string, setting: string): string[] | null {
  return setting.trim() ? folderSegments(setting) : sourcePath.split("/").slice(0, -1);
}

/**
 * An extension other than `.md`. A dot in a note's name is none: `v1.2 notes`,
 * `2026.12.30` and `30.Dec` are notes.
 */
const OTHER_EXTENSION = new RegExp(`\\.(?=[^.]*[a-z])(?!(?:md|${[...MONTHS, ...WEEKDAYS].map(name => `${name}|${name.slice(0, 3)}`).join("|")})$)[a-z\\d]+$`, "iu");

/**
 * The note that following a link to a missing one creates. A path in the link
 * is kept, from the root as it is looked up, or from the linking note for `./`
 * and `../`; a bare name goes where new notes go.
 */
export function newNotePath(linkPath: string, sourcePath: string, folderSetting: string, windows: boolean): NewNotePath {
  const wanted = linkPath.trim(), name = cleanNotePath(wanted);
  if (OTHER_EXTENSION.test(wanted)) return { problem: "Only notes, whose names end in .md, are created from a link." };
  if (/(?:^|\/)\.{0,2}$/u.test(name)) return { problem: "It names a folder and no note." };
  const relative = /^\.\.?\//u.test(name), folder = newNoteFolder(sourcePath, folderSetting);
  if (!name.includes("/") && !folder) return { problem: "The setting for the folder of new notes names no folder in this workspace folder." };
  const from = relative ? sourcePath.split("/").slice(0, -1) : name.includes("/") ? [] : folder!;
  const segments = normalizeSegments([...from, ...name.replace(/^\//u, "").split("/")]);
  if (!segments) return { problem: "Its path is not one inside this workspace folder." };
  const path = segments.join("/"), problem = notePathProblem(path, windows);
  return problem ? { problem } : { path };
}
