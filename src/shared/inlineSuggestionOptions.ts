import { DateSettings, DEFAULT_DATE_SETTINGS, normalizeDateSettings } from "./dateSuggestions";
import { NoteTitleShortcut, normalizeNoteTitleShortcuts } from "./noteTitles";

/** The settings the editor needs for titles and dates while typing. */
export interface InlineSuggestionOptions {
  readonly titles: readonly NoteTitleShortcut[];
  readonly dates: DateSettings;
}

export const DEFAULT_INLINE_SUGGESTION_OPTIONS: InlineSuggestionOptions = { titles: [], dates: DEFAULT_DATE_SETTINGS };

export function normalizeInlineSuggestionOptions(value: unknown, fallback = DEFAULT_INLINE_SUGGESTION_OPTIONS): InlineSuggestionOptions {
  if (!value || typeof value !== "object") return fallback;
  const record = value as Record<string, unknown>;
  return { titles: normalizeNoteTitleShortcuts(record.titles), dates: normalizeDateSettings(record.dates) };
}

/** A command run in VS Code that writes at the caret, which only the editor knows. */
export type InlineSuggestionCommandMessage =
  /** Without a template, the list of titles opens. */
  { type: "inlineSuggestionCommand"; command: "insertTitle"; template?: string };

export function isInlineSuggestionCommandMessage(value: unknown): value is InlineSuggestionCommandMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  return message.type === "inlineSuggestionCommand" && message.command === "insertTitle" &&
    (message.template === undefined || typeof message.template === "string");
}
