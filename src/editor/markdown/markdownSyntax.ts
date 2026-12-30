import { SyntaxNode, Tree } from "@lezer/common";
import {
  Autolink,
  MarkdownExtension,
  parser,
  Strikethrough,
  TaskList,
} from "@lezer/markdown";
import { markdownFrontmatterParserExtension } from "./markdownBlockSyntax";
import { markdownCellWikiExtension, markdownWikiExtension } from "./markdownWikiSyntax";
import { markdownStandardSyntax } from "./markdownStandardSyntax";
import { markdownLineBoundaries } from "./markdownLineBoundaries";

/** Tables deliberately keep their existing parser and interaction owner. */
export const markdownParserExtensions: readonly MarkdownExtension[] = [
  Strikethrough,
  TaskList,
  Autolink,
  markdownFrontmatterParserExtension,
  markdownWikiExtension,
  markdownStandardSyntax,
  markdownLineBoundaries,
];

/** For on-demand source actions and tests; the view uses its own syntaxTree. */
export const markdownRenderingParser = parser.configure(markdownParserExtensions);

/** The same grammar for the text of one table cell, where a link's label follows `\|`. */
export const markdownCellParser = parser.configure(markdownParserExtensions.map(extension =>
  extension === markdownWikiExtension ? markdownCellWikiExtension : extension));

/** Accept CodeMirror Text without materializing the entire document. */
export type MarkdownSource = string | {
  readonly length: number;
  sliceString(from: number, to?: number): string;
};

export interface MarkdownRange {
  readonly from: number;
  readonly to: number;
}

interface MarkdownMarkerBase extends MarkdownRange {
  /** Exact characters covered, excluding surrounding whitespace. */
  readonly source: string;
}

export interface MarkdownBulletMarker extends MarkdownMarkerBase {
  readonly kind: "bullet";
}

export interface MarkdownRuleMarker extends MarkdownMarkerBase {
  readonly kind: "rule";
}

export interface MarkdownTaskMarker extends MarkdownMarkerBase {
  readonly kind: "task";
  readonly checkFrom: number;
  readonly checked: boolean;
  readonly itemFrom: number;
  readonly itemTo: number;
  /** A bounded source-derived label, to be assigned as text/ARIA, never HTML. */
  readonly label: string;
}

export type MarkdownMarker =
  | MarkdownBulletMarker
  | MarkdownRuleMarker
  | MarkdownTaskMarker;

export interface MarkdownTaskEdit extends MarkdownRange {
  readonly insert: "x" | " ";
}

function slice(source: MarkdownSource, from: number, to: number): string {
  return typeof source === "string"
    ? source.slice(from, to)
    : source.sliceString(from, to);
}

export function markdownRangesOverlap(a: MarkdownRange, b: MarkdownRange): boolean {
  return a.from < b.to && a.to > b.from;
}

// Tables are looked up for every node of a document, on every edit, so a lookup must not look at
// all of them. The two below take ranges in document order that do not overlap, as the table
// parser returns them. Then a single range can be the answer, and halving the list finds it.
function countLeading(ranges: readonly MarkdownRange[], test: (range: MarkdownRange) => boolean): number {
  let low = 0, high = ranges.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (test(ranges[middle])) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Whether one of the ordered ranges contains this one, ends included. */
export function markdownRangeContained(range: MarkdownRange, ordered: readonly MarkdownRange[]): boolean {
  const count = countLeading(ordered, candidate => candidate.from <= range.from);
  return count > 0 && range.to <= ordered[count - 1].to;
}

function protectedMarker(
  marker: MarkdownRange,
  ordered: readonly MarkdownRange[],
): boolean {
  const count = countLeading(ordered, candidate => candidate.to <= marker.from);
  return count < ordered.length && markdownRangesOverlap(marker, ordered[count]);
}

function protectedPosition(position: number, protectedRanges: readonly MarkdownRange[]): boolean {
  return protectedRanges.some((range) => range.from <= position && position < range.to);
}

/** A task belongs to the first paragraph directly owned by this list item. */
function taskForItem(source: MarkdownSource, item: SyntaxNode): MarkdownTaskMarker | null {
  let paragraph: SyntaxNode | null = null;
  for (let child = item.firstChild; child; child = child.nextSibling) {
    if (child.name === "Paragraph" || child.name === "Task") {
      paragraph = child;
      break;
    }
  }
  if (!paragraph || paragraph.to - paragraph.from < 3) {
    return null;
  }
  const from = paragraph.from;
  const token = slice(source, from, from + 3);
  // Lezer's TaskList also recognizes later paragraphs and excludes markers at
  // EOL. Validate this product's narrower character subset and EOL extension
  // against the first parsed paragraph, not just a TaskMarker node.
  if (token !== "[ ]" && token !== "[x]" && token !== "[X]") {
    return null;
  }
  const following = slice(source, from + 3, Math.min(source.length, from + 4));
  if (following && !/\s/u.test(following)) {
    return null;
  }
  return {
    kind: "task",
    from,
    to: from + 3,
    source: token,
    checkFrom: from + 1,
    checked: token !== "[ ]",
    itemFrom: item.from,
    itemTo: item.to,
    label: slice(source, from + 3, Math.min(paragraph.to, from + 163))
      .split(/\r?\n/u, 1)[0]
      .trim() || "Task",
  };
}

/**
 * Classify only the requested source windows using the configured editor tree.
 * Enclosing list nodes supply task ownership even when their starts are outside
 * a window. Callers must supply a tree for this exact document and only windows
 * whose parse is ready. Protected ranges are in document order and do not overlap.
 * No parsing, mutations, DOM reads, or history are used.
 */
export function classifyMarkdownMarkers(
  source: MarkdownSource,
  tree: Tree,
  protectedRanges: readonly MarkdownRange[] = [],
  visibleRanges: readonly MarkdownRange[] = [{ from: 0, to: source.length }],
): MarkdownMarker[] {
  const markers: MarkdownMarker[] = [];
  const seen = new Set<string>();
  const add = (marker: MarkdownMarker, window: MarkdownRange): void => {
    if (
      !markdownRangesOverlap(marker, window) ||
      protectedMarker(marker, protectedRanges)
    ) {
      return;
    }
    const key = `${marker.kind}:${marker.from}`;
    if (!seen.has(key)) {
      seen.add(key);
      markers.push(marker);
    }
  };
  for (const window of visibleRanges) {
    if (window.from >= window.to) {
      continue;
    }
    tree.iterate({
      from: Math.max(0, window.from),
      to: Math.min(source.length, window.to),
      enter(reference) {
        const name = reference.name;
        if (literalNodeNames.has(name) || markdownTextBlocks.has(name)) {
          return false;
        }
        if (name === "ListItem") {
          const task = taskForItem(source, reference.node);
          if (task) {
            add(task, window);
          }
        } else if (
          name === "ListMark" &&
          reference.node.parent?.parent?.name === "BulletList"
        ) {
          const token = slice(source, reference.from, reference.to);
          if (token === "-" || token === "+" || token === "*") {
            add({ kind: "bullet", from: reference.from, to: reference.to, source: token }, window);
          }
        } else if (name === "HorizontalRule") {
          const token = slice(source, reference.from, reference.to).replace(/[\t ]+$/u, "");
          if (token && !/[\r\n]/u.test(token)) {
            add({
              kind: "rule",
              from: reference.from,
              to: reference.from + token.length,
              source: token,
            }, window);
          }
        }
      },
    });
  }
  return markers.sort((a, b) => a.from - b.from || a.to - b.to);
}

/** Blocks that hold only inline text: no list, marker or rule is inside them. */
export const markdownTextBlocks: ReadonlySet<string> = new Set(["Paragraph", "Task", "LinkReference",
  "ATXHeading1", "ATXHeading2", "ATXHeading3", "ATXHeading4", "ATXHeading5", "ATXHeading6",
  "SetextHeading1", "SetextHeading2"]);

const literalNodeNames = new Set([
  "FencedCode", "CodeBlock", "InlineCode", "HTMLBlock", "HTMLTag", "Comment", "MarkdownFrontmatter",
]);

function positionAfterLeadingIndent(source: MarkdownSource, position: number): number {
  // Block nodes exclude their leading indentation. Associate that indentation
  // with its own row's construct so a caret before nested ordinary-list/code
  // content cannot accidentally operate on an enclosing parent task.
  for (let offset = position - 1; offset >= 0; offset--) {
    const character = slice(source, offset, offset + 1);
    if (character === "\n" || character === "\r") break;
    if (character !== " " && character !== "\t") return position;
  }
  let next = position;
  while (next < source.length && /[\t ]/u.test(slice(source, next, next + 1))) next++;
  const character = slice(source, next, next + 1);
  return character && character !== "\n" && character !== "\r" ? next : position;
}

function enclosingItem(tree: Tree, position: number): SyntaxNode | null {
  // Prefer a construct beginning at the caret. At a construct's trailing edge,
  // the left association retains ordinary end-of-line caret targeting.
  for (const side of [1, -1] as const) {
    for (let node: SyntaxNode | null = tree.resolveInner(position, side); node; node = node.parent) {
      if (literalNodeNames.has(node.name)) {
        return null;
      }
      if (node.name === "ListItem") {
        return node;
      }
    }
  }
  return null;
}

/** The nearest list item must itself be a task; never climb to a parent task.
 * Protected ranges are in document order and do not overlap. */
export function findTaskAtCaret(
  source: MarkdownSource,
  tree: Tree,
  position: number,
  protectedRanges: readonly MarkdownRange[] = [],
): MarkdownTaskMarker | null {
  if (
    !Number.isInteger(position) || position < 0 || position > source.length ||
    position > tree.length || protectedPosition(position, protectedRanges)
  ) {
    return null;
  }
  const syntaxPosition = positionAfterLeadingIndent(source, position);
  if (protectedPosition(syntaxPosition, protectedRanges)) return null;
  const item = enclosingItem(tree, syntaxPosition);
  const task = item && taskForItem(source, item);
  return task && !protectedMarker(task, protectedRanges) ? task : null;
}

/**
 * Revalidate a marker against the current source/tree before constructing the
 * smallest edit. The caller must also check composition, effective selection,
 * enablement, and host read-only state, then use the existing mutation queue.
 */
export function planTaskToggle(
  source: MarkdownSource,
  tree: Tree,
  markerFrom: number,
  protectedRanges: readonly MarkdownRange[] = [],
): MarkdownTaskEdit | null {
  const task = findTaskAtCaret(source, tree, markerFrom, protectedRanges);
  if (!task || task.from !== markerFrom) {
    return null;
  }
  return {
    from: task.checkFrom,
    to: task.checkFrom + 1,
    insert: task.checked ? " " : "x",
  };
}
