import { formatDate } from "./dateFormat";
import { bindingModifiersMatch, keyboardBindingMatches, parseKeyboardBinding } from "./keyboardBinding";
import { parseNaturalDate } from "./naturalDates";

/** Titles for new notes, written from templates such as `{{date}} Meeting`. */

export interface NoteTitleTemplate {
  readonly name: string;
  readonly title: string;
  /** A key that inserts it, or empty. */
  readonly shortcut: string;
}

export const DEFAULT_NOTE_TITLE_TEMPLATES: Record<string, string> = { Timestamp: "{{date:YYYYMMDDHHmm}}", Date: "{{date:YYYY-MM-DD}}" };
export const MAX_NOTE_TITLE_TEMPLATES = 50;
const MAX_TEMPLATE_LENGTH = 300;

const table = (value: unknown): [string, unknown][] => value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];

/** The templates of the two settings tables, in their order. An empty title hides one. */
export function noteTitleTemplates(titles: unknown, shortcuts: unknown): NoteTitleTemplate[] {
  const keys = new Map(table(shortcuts).map(([name, key]) => [name.trim().toLowerCase(), key]));
  return table(titles).flatMap(([name, title]) => {
    if (typeof title !== "string" || !title.trim() || title.length > MAX_TEMPLATE_LENGTH || !name.trim()) return [];
    const key = keys.get(name.trim().toLowerCase());
    return [{ name: name.trim(), title, shortcut: typeof key === "string" && parseKeyboardBinding(key)?.key ? key : "" }];
  }).slice(0, MAX_NOTE_TITLE_TEMPLATES);
}

/** What the editor needs to know of a template: the host writes the title. */
export type NoteTitleShortcut = Pick<NoteTitleTemplate, "name" | "shortcut">;

export function normalizeNoteTitleShortcuts(value: unknown): NoteTitleShortcut[] {
  return (Array.isArray(value) ? value : []).slice(0, MAX_NOTE_TITLE_TEMPLATES).flatMap(item =>
    item && typeof item === "object" && typeof item.name === "string" && typeof item.shortcut === "string"
      ? [{ name: item.name, shortcut: item.shortcut }] : []);
}

/**
 * Whether a key event is a template's shortcut. With Alt held, macOS gives the
 * character Option types (`∂` for D), so letters and digits also match by their key.
 */
export function noteTitleShortcutMatches(shortcut: string, event: Parameters<typeof keyboardBindingMatches>[1]): boolean {
  if (keyboardBindingMatches(shortcut, event)) return true;
  const binding = event.altKey ? parseKeyboardBinding(shortcut) : null;
  return !!binding && /^[a-z\d]$/u.test(binding.key) && bindingModifiersMatch(binding, event) &&
    event.code === `${/\d/u.test(binding.key) ? "Digit" : "Key"}${binding.key.toUpperCase()}`;
}

export interface NoteTitleContext {
  readonly now: Date;
  readonly weekStart: number;
  readonly dateFormat: string;
  readonly timeFormat: string;
  /** The note being written in, its folder, and the workspace folder, by name. */
  readonly title?: string;
  readonly folder?: string;
  readonly workspace?: string;
  /** The nearest heading above the caret. */
  readonly heading?: string;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly selection?: string;
  /** The names of the notes in the workspace folder, for `{{number}}`; undefined when not all are known. */
  readonly noteNames?: Iterable<string>;
  readonly random?: () => number;
}

const VARIABLE = /\{\{\s*([a-z]+)\s*(?:\(([^(){}]*)\))?\s*(?::([^{}]*))?\}\}/giu;
/** Without letters and digits that look alike. */
const RANDOM_CHARACTERS = "abcdefghjkmnpqrstuvwxyz23456789";
const NUMBER_MARK = "\uE000";

/** Text a file name and a wikilink can both hold. */
function safe(text: string, slashes: boolean): string {
  return text.replace(slashes ? /[\\:|]/gu : /[\\/:|]/gu, "-").replace(/[[\]#^*?"<>]/gu, "").replace(/[\s\p{Cc}]+/gu, " ");
}

function propertyText(properties: Readonly<Record<string, unknown>> | undefined, name: string): string {
  const key = Object.keys(properties ?? {}).find(each => each.toLowerCase() === name.trim().toLowerCase());
  const value = key === undefined ? undefined : properties![key];
  const written = (item: unknown): string => typeof item === "string" || typeof item === "number" || typeof item === "boolean" ? String(item) : "";
  return Array.isArray(value) ? value.map(written).filter(Boolean).join(", ") : written(value);
}

/**
 * One more than the highest number of this width that follows `prefix` in a
 * note's name, and on past those that outgrew it. A date such as 2026-12-30
 * or 20261230 is not a number.
 */
function nextNumber(prefix: string, width: number, names: Iterable<string>): string {
  const start = prefix.toLowerCase();
  const longer = new Set<number>();
  let highest = 0;
  for (const name of names) {
    if (!name.toLowerCase().startsWith(start)) continue;
    const digits = /^\d{1,9}(?![\d]|-\d)/u.exec(name.slice(prefix.length))?.[0];
    if (digits && (width <= 1 || digits.length === width)) highest = Math.max(highest, Number(digits));
    else if (digits && digits.length > width) longer.add(Number(digits));
  }
  while (longer.has(highest + 1)) highest++;
  return String(highest + 1).padStart(width, "0");
}

/**
 * Writes a template's title. A value that is not known is left out; a name
 * or a date that means nothing stays as written, so that the mistake is seen.
 */
export function expandNoteTitle(template: string, context: NoteTitleContext): string {
  let numberWidth = 1, result = "", at = 0;
  const day = { now: context.now, weekStart: context.weekStart };
  for (const match of template.matchAll(VARIABLE)) {
    result += safe(template.slice(at, match.index), true);
    at = match.index + match[0].length;
    const [written, name, phrase, argument] = match, value = (text: string | undefined): string => safe(text ?? "", false).trim();
    switch (name.toLowerCase()) {
      case "date":
      case "time": {
        const date = phrase === undefined ? context.now : parseNaturalDate(phrase, day)?.date;
        const format = argument?.trim() || (name.toLowerCase() === "date" ? context.dateFormat : context.timeFormat);
        // A slash in the format was written on purpose, as a folder.
        result += date ? safe(formatDate(date, format, context.weekStart), true) : written;
        break;
      }
      case "title": result += value(context.title); break;
      case "folder": result += value(context.folder); break;
      case "workspace": result += value(context.workspace); break;
      case "heading": result += value(context.heading); break;
      case "selection": result += value(context.selection); break;
      case "property": result += value(propertyText(context.properties, argument ?? "")); break;
      case "number": numberWidth = Math.min(9, Math.max(1, argument?.trim().length ?? 1)); result += NUMBER_MARK; break;
      case "random": {
        const length = Math.min(32, Math.max(1, Number.parseInt(argument ?? "4", 10) || 4)), random = context.random ?? Math.random;
        for (let index = 0; index < length; index++) result += RANDOM_CHARACTERS[Math.floor(random() * RANDOM_CHARACTERS.length)];
        break;
      }
      default: result += written;
    }
  }
  result = (result + safe(template.slice(at), true)).replace(/ {2,}/gu, " ").replace(/^ /u, "");
  const mark = result.indexOf(NUMBER_MARK);
  if (mark < 0) return result;
  const prefix = result.slice(result.lastIndexOf("/", mark) + 1, mark);
  return result.replaceAll(NUMBER_MARK, nextNumber(prefix, numberWidth, context.noteNames ?? []));
}

/** A typed name as the path of a note: without `.md`, and without the spaces around its parts. */
export function cleanNotePath(value: string): string {
  return value.trim().replace(/\.md$/iu, "").split("/").map(part => part.trim()).join("/");
}

const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu;

/** Why no note can be created at this path (without `.md`), or null. The path is one inside the workspace folder. */
export function notePathProblem(path: string, windows: boolean): string | null {
  if (!path.trim()) return "Enter a name.";
  const parts = path.split("/");
  if (parts.some(part => !part.trim())) return "A folder or note name is missing around a /.";
  if (/[\p{Cc}\\:]/u.test(path)) return "A note's name cannot contain \\ or :.";
  if (/[[\]|#^]/u.test(path)) return "A note's name cannot contain square brackets, |, # or ^, because a wikilink could not name it.";
  if (parts.some(part => part.startsWith("."))) return "A name cannot start with a dot.";
  if (parts.some(part => new TextEncoder().encode(part).length > 250)) return "The name is too long.";
  if (windows && (/[*?"<>]/u.test(path) || parts.some(part => /[. ]$/u.test(part) || RESERVED.test(part)))) return "Windows does not allow this name.";
  return null;
}
