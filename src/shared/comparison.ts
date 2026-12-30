import type { DocumentDiff } from "./diffModel";

/** What the page needs to show one comparison. The texts use LF line breaks. */
export interface ComparisonState {
  /** Absent in updates that leave the original as it was. */
  originalText?: string;
  diff: DocumentDiff;
  /** Identifies the modified text the diff was made from; the page drops a diff of another text. */
  modifiedText: string;
  options: ComparisonOptions;
}

/** Stands where a fingerprint goes while the changes are still being looked for. It matches no text. */
export const NOT_COMPARED = "";

export interface ViewModeOptions {
  /** `diffEditor.renderSideBySide` */
  sideBySide: boolean;
  /** `diffEditor.useInlineViewWhenSpaceIsLimited` */
  inlineWhenNarrow: boolean;
  /** `diffEditor.renderSideBySideInlineBreakpoint`, in CSS pixels */
  breakpoint: number;
}

export interface RegionOptions {
  /** `diffEditor.hideUnchangedRegions.enabled` */
  enabled: boolean;
  /** `diffEditor.hideUnchangedRegions.contextLineCount`: lines that stay beside a change. */
  contextLines: number;
  /** `diffEditor.hideUnchangedRegions.minimumLineCount`: fewer lines than this are not worth hiding. */
  minimumLines: number;
  /** `diffEditor.hideUnchangedRegions.revealLineCount`: how many show with one click. */
  revealLines: number;
}

/** `editor.renderLineHighlight`: how the line with the caret is marked, in the text and beside it. */
export interface CaretLineOptions {
  text: boolean;
  numbers: boolean;
  /** `editor.renderLineHighlightOnlyWhenFocus` */
  focusedOnly: boolean;
  /** Whether the caret has a mark on the scrollbar: not `editor.hideCursorInOverviewRuler`. */
  ruler: boolean;
  /** `editor.overviewRulerBorder`: the thin line around the place of the scrollbar. */
  rulerBorder: boolean;
}

export interface ComparisonOptions {
  view: ViewModeOptions;
  caretLine: CaretLineOptions;
  regions: RegionOptions;
  /** `diffEditor.renderIndicators`: the + and - beside changed lines. */
  indicators: boolean;
  /** `diffEditor.renderGutterMenu`: the arrows between the sides. */
  arrows: boolean;
}

export interface ComparisonMessage extends ComparisonState { type: "comparison" }
export const COMPARISON_COMMANDS = ["nextChange", "previousChange", "automaticView", "collapseAllRegions", "showAllRegions"] as const;
export type ComparisonCommand = typeof COMPARISON_COMMANDS[number];
export interface ComparisonCommandMessage { type: "comparisonCommand"; command: ComparisonCommand }

/** A short stand-in for a text, to tell whether two sides mean the same one. */
export function comparisonFingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return `${text.length}:${hash >>> 0}`;
}

/** The parts of an address the rules below look at. */
export interface ComparisonSide { scheme: string; path: string }

/** Documents whose comparisons no other extension is waiting on. */
const REPLACEABLE_SCHEMES = new Set(["file", "vscode-remote", "untitled", "git", "gitlens", "vscode-local-history", "markdown-live-saved"]);

export function isMarkdownSide(side: ComparisonSide): boolean {
  return /\.(?:md|markdown)$/iu.test(side.path);
}

/** `git difftool` puts versions into such a directory and removes them when the comparison closes. */
function isDifftoolFile({ scheme, path }: ComparisonSide): boolean {
  return scheme === "file" && /\/git-blob-[^/]+\/[^/]+$/u.test(path);
}

/**
 * Where a rendered diff may open. An extension can hold its comparison open while it waits for an
 * answer and take the closing of that tab as a refusal, so only comparisons made from ordinary
 * and version-control documents have their tab replaced. Any other one gets a tab beside it.
 */
export function comparisonPlacement(original: ComparisonSide, modified: ComparisonSide): "replace" | "beside" | null {
  if (!isMarkdownSide(original) || !isMarkdownSide(modified)) return null;
  return [original, modified].every(side => REPLACEABLE_SCHEMES.has(side.scheme) && !isDifftoolFile(side)) ? "replace" : "beside";
}

/** Which original belongs to an open comparison. Kept so that a comparison survives a reload; never any content. */
export interface StoredComparison {
  original: string;
  modified: string;
  title: string;
}

/** Reads what an earlier session stored, which may be from another version or damaged. */
export function readStoredComparisons(value: unknown): StoredComparison[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is StoredComparison => !!entry && typeof entry === "object" &&
    ["original", "modified", "title"].every(key => typeof (entry as Record<string, unknown>)[key] === "string"));
}
