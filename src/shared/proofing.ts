/** What the page, the host and the proofing worker say to each other about spelling and grammar. */
export type ProofingKind = "spelling" | "grammar";
export const PROOFING_DIALECTS = ["american", "british", "canadian", "australian", "indian"] as const;
export type ProofingDialect = typeof PROOFING_DIALECTS[number];

/** What counts as an issue. Everything the answer for a text depends on, besides the text. */
export interface ProofingRules {
  readonly spelling: boolean;
  readonly grammar: boolean;
  readonly style: boolean;
  readonly dialect: ProofingDialect;
  readonly customWords: readonly string[];
  readonly disabledRules: readonly string[];
}

export interface ProseQuery {
  readonly text: string;
  /** Not a whole sentence: nothing asks for a capital. */
  readonly fragment: boolean;
}

export interface ProseIssue {
  readonly from: number;
  readonly to: number;
  readonly kind: ProofingKind;
  /** The engine's name for what it noticed, which `disabledRules` takes. */
  readonly rule: string;
  readonly message: string;
  /** What the range can become, best first. Empty text removes it. */
  readonly suggestions: readonly string[];
}

export const MAX_SUGGESTIONS = 5;
/** Texts in one question from the page, and their length together. */
export const MAX_QUERIES = 200;
export const MAX_QUERY_TEXT = 200_000;

/** What the page is told about its document's settings. What counts as an issue is decided by the host. */
export interface ProofingPageOptions {
  /** False when nothing is checked: all kinds off, a comparison, a document that takes no edits. */
  readonly active: boolean;
  /** Changes with anything that can change an answer, so that earlier answers no longer count. */
  readonly rulesKey: string;
  readonly underlines: boolean;
  readonly suggestOnHover: boolean;
  readonly suggestOnSelection: boolean;
  /** What the reader chose to ignore in this document, by `ignoreAllKey` and `ignoreOnceKey`. */
  readonly ignored: readonly string[];
}
export const NO_PROOFING: ProofingPageOptions = { active: false, rulesKey: "", underlines: true, suggestOnHover: true, suggestOnSelection: true, ignored: [] };

export interface CheckProseMessage { readonly type: "checkProse"; readonly sessionToken: string; readonly requestId: number; readonly queries: readonly ProseQuery[] }
export interface ProseIssuesMessage { readonly type: "proseIssues"; readonly requestId: number; readonly issues: readonly (readonly ProseIssue[])[] | null }

export type ProofingAction =
  | { readonly action: "addWord"; readonly word: string }
  | { readonly action: "disableRule"; readonly rule: string }
  | { readonly action: "ignore"; readonly key: string }
  | { readonly action: "toggle"; readonly setting: "underlines" | "suggestOnHover"; readonly value: boolean }
  | { readonly action: "openSettings" };
export type ProofingActionMessage = ProofingAction & { readonly type: "proofingAction"; readonly sessionToken: string };

const MAX_KEY = 400;
const record = (value: unknown): Record<string, unknown> | null => typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
const shortText = (value: unknown, most: number): value is string => typeof value === "string" && value.length > 0 && value.length <= most && !/[\r\n]/u.test(value);

export function isCheckProseMessage(value: unknown): value is CheckProseMessage {
  const message = record(value);
  if (message?.type !== "checkProse" || typeof message.sessionToken !== "string" || !Number.isSafeInteger(message.requestId) || !Array.isArray(message.queries) ||
      message.queries.length === 0 || message.queries.length > MAX_QUERIES) return false;
  let length = 0;
  return message.queries.every(each => {
    const query = record(each);
    return typeof query?.text === "string" && typeof query.fragment === "boolean" && (length += query.text.length) <= MAX_QUERY_TEXT;
  });
}

export function isProseIssuesMessage(value: unknown): value is ProseIssuesMessage {
  const message = record(value);
  return message?.type === "proseIssues" && Number.isSafeInteger(message.requestId) && (message.issues === null || Array.isArray(message.issues));
}

export function isProofingActionMessage(value: unknown): value is ProofingActionMessage {
  const message = record(value);
  if (message?.type !== "proofingAction" || typeof message.sessionToken !== "string") return false;
  switch (message.action) {
    case "addWord": return shortText(message.word, 100);
    case "disableRule": return shortText(message.rule, 100) && /^\w+$/u.test(message.rule);
    case "ignore": return shortText(message.key, MAX_KEY);
    case "toggle": return (message.setting === "underlines" || message.setting === "suggestOnHover") && typeof message.value === "boolean";
    case "openSettings": return true;
    default: return false;
  }
}

export function normalizeProofingOptions(value: unknown, fallback: ProofingPageOptions): ProofingPageOptions {
  const options = record(value);
  if (!options) return fallback;
  const flag = (name: "active" | "underlines" | "suggestOnHover" | "suggestOnSelection"): boolean => typeof options[name] === "boolean" ? options[name] : fallback[name];
  return { active: flag("active"), underlines: flag("underlines"), suggestOnHover: flag("suggestOnHover"), suggestOnSelection: flag("suggestOnSelection"),
    rulesKey: typeof options.rulesKey === "string" ? options.rulesKey : fallback.rulesKey,
    ignored: Array.isArray(options.ignored) ? options.ignored.filter((each): each is string => typeof each === "string") : fallback.ignored };
}

export const proseKey = (query: ProseQuery): string => `${query.fragment ? "f" : "s"}${query.text}`;

/** Names every issue like this one in a document. */
export function ignoreAllKey(text: string, issue: ProseIssue): string {
  return `all:${issue.kind === "spelling" ? "spelling" : issue.rule}:${text.slice(issue.from, issue.to)}`.slice(0, MAX_KEY);
}

/** Names one issue by what stands around it, so that it stays ignored while the document changes elsewhere. */
export function ignoreOnceKey(text: string, issue: ProseIssue): string {
  const around = (from: number, to: number): string => text.slice(Math.max(0, from), to);
  return `one:${issue.kind === "spelling" ? "spelling" : issue.rule}:${around(issue.from - 24, issue.from)}[${text.slice(issue.from, issue.to)}]${around(issue.to, issue.to + 24)}`.slice(0, MAX_KEY);
}

/**
 * Whether a selection asks for the corrections of an issue: it is what is underlined, or whole words
 * of it. Part of a word, and more than the issue, do not ask. Offsets are in `text`.
 */
export function selectionAsksFor(text: string, selection: { readonly from: number; readonly to: number }, issue: { readonly from: number; readonly to: number }): boolean {
  let { from, to } = selection;
  while (from < to && /\s/u.test(text[from])) from++;
  while (to > from && /\s/u.test(text[to - 1])) to--;
  const inWord = (at: number): boolean => /[\p{L}\p{N}]/u.test(text[at - 1] ?? "") && /[\p{L}\p{N}]/u.test(text[at] ?? "");
  return from < to && from >= issue.from && to <= issue.to && !inWord(from) && !inWord(to);
}

/** What a removal takes with it: one of the spaces that would otherwise be left side by side. */
export function removalRange(text: string, from: number, to: number): { from: number; to: number } {
  if (text[to] === " " && (from === 0 || text[from - 1] === " ")) return { from, to: to + 1 };
  return text[from - 1] === " " && (to === text.length || /[\s.,;:!?)]/u.test(text[to])) ? { from: from - 1, to } : { from, to };
}
