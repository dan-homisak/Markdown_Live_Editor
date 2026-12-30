import { Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { DiffBlock } from "../../shared/diffModel";
import { Filler } from "./comparisonField";

/** Smaller differences than this come from rounding to device pixels. */
const TOLERANCE = 0.1;

/** Lines `from` up to and not including `to`. */
export interface LineSpan { from: number; to: number }

/** A stretch that starts at the same height on both sides. Unchanged ones have the same lines on both. */
export interface Segment {
  original: LineSpan;
  modified: LineSpan;
  changed: boolean;
  /** Only in the inline view: the original's lines stand above the modified ones, or they are rows in the modified table. */
  inline?: "stacked" | "woven";
}

/** Where the lines of one side are when no filler is counted. */
export interface SideLines {
  /** The height at which a line starts. `lines + 1` is the end of the document. */
  top(line: number): number;
  /**
   * The line is drawn as part of a block that starts above it, such as a rendered table. Its top is
   * then that of the first line below the block.
   */
  inside(line: number): boolean;
  /** These lines are drawn as one block, such as a table or the bar for hidden lines. There is nothing to be level between them. */
  together(line: number, length: number): boolean;
  /** Lines that were on screen and measured, in order. The editor only guesses the height of others. */
  measured: readonly LineSpan[];
  /** Those on screen now. */
  visible: LineSpan;
  /** A guess that depends on nothing but the text. */
  estimate(span: LineSpan): number;
}
export interface FillerSpace { line: number; height: number }

export function comparisonSegments(pairs: readonly (readonly [number, number])[], end: readonly [number, number],
  blocks: readonly DiffBlock[]): Segment[] {
  const segments: Segment[] = [];
  let previous: readonly [number, number] = [1, 1], block = 0;
  for (const pair of [...pairs, end]) {
    if (pair[0] < previous[0] || pair[1] < previous[1] || (pair[0] === previous[0] && pair[1] === previous[1])) continue;
    while (block < blocks.length && blocks[block].original.end <= previous[0] && blocks[block].modified.end <= previous[1]) block++;
    const changed = block < blocks.length && blocks[block].original.start <= previous[0] && blocks[block].modified.start <= previous[1];
    segments.push({ original: { from: previous[0], to: pair[0] }, modified: { from: previous[1], to: pair[1] }, changed });
    previous = pair;
  }
  return segments;
}

/**
 * Fillers that make every segment equally high on both sides, and every line of the unchanged ones,
 * for example where a line wraps on one side only. A height counts only when it was measured on
 * both sides. Heights that were guessed would change with every filler, without end.
 *
 * Every line on screen is looked at. Elsewhere a stretch that is equally high in total is taken as
 * level, so that a long document needs few readings.
 */
export function levelSides(segments: readonly Segment[], original: SideLines, modified: SideLines): { original: FillerSpace[]; modified: FillerSpace[] } {
  const result = { original: [] as FillerSpace[], modified: [] as FillerSpace[] };
  // How much higher the original is than the modified side since the last filler.
  let owed = 0;
  const settle = (old: number, now: number): void => {
    // A block has no place for a filler in it. The two sides meet again below it.
    if (Math.abs(owed) < TOLERANCE || original.inside(old) !== modified.inside(now)) return;
    if (owed > 0) result.modified.push({ line: now, height: owed });
    else result.original.push({ line: old, height: -owed });
    owed = 0;
  };
  const height = (side: SideLines, from: number, to: number): number => side.top(to) - side.top(from);
  const level = (old: number, now: number, length: number): void => {
    if (length <= 0) return;
    const difference = height(original, old, old + length) - height(modified, now, now + length);
    const hidden = now >= modified.visible.to || now + length <= modified.visible.from;
    const even = Math.abs(difference) < TOLERANCE && Math.abs(owed) < TOLERANCE;
    if (length === 1 || (even && (hidden || (original.together(old, length) && modified.together(now, length))))) {
      if (Math.abs(difference) >= TOLERANCE) owed += difference;
      settle(old + length, now + length);
      return;
    }
    const half = length >> 1;
    level(old, now, half);
    level(old + half, now + half, length - half);
  };
  for (const segment of segments) {
    const { from: old, to: oldEnd } = segment.original, { from: now, to: nowEnd } = segment.modified;
    if (segment.inline) {
      const heightOf = (side: SideLines, span: LineSpan): number => covers(side.measured, span) ? height(side, span.from, span.to) : side.estimate(span);
      if (segment.inline === "stacked") {
        owed += heightOf(original, segment.original);
        // The end of the old lines is level with the start of the new ones.
        settle(oldEnd, now);
      }
      owed -= heightOf(modified, segment.modified);
      settle(oldEnd, nowEnd);
      continue;
    }
    if (segment.changed) {
      owed += covers(original.measured, segment.original) && covers(modified.measured, segment.modified)
        ? height(original, old, oldEnd) - height(modified, now, nowEnd)
        : original.estimate(segment.original) - modified.estimate(segment.modified);
      settle(oldEnd, nowEnd);
      continue;
    }
    for (const span of overlaps(original.measured, segment.original)) {
      const shift = now - old;
      for (const both of overlaps(modified.measured, { from: span.from + shift, to: span.to + shift })) {
        level(both.from - shift, both.from, both.to - both.from);
      }
    }
  }
  return result;
}

/**
 * A line near `line` and the one of the other side whose text belongs at the same height. In a
 * change that is where the change starts, or where it ends if the other side has none of it: the
 * room it leaves there stands above that line. In the inline view both sides are level below a change.
 */
export function counterpart(segments: readonly Segment[], side: "original" | "modified", line: number): { line: number; other: number } {
  const other = side === "original" ? "modified" : "original", segment = segmentAt(segments, side, line);
  if (!segment) return { line: 1, other: 1 };
  const edge = segment.inline || segment[other].from === segment[other].to ? "to" : "from";
  return segment.changed ? { line: segment[side][edge], other: segment[other][edge] }
    : { line, other: line - segment[side].from + segment[other].from };
}

/** The line of the original that this unchanged line of the modified side is, or null inside a change. */
export function unchangedOriginal(segments: readonly Segment[], line: number): number | null {
  const segment = segmentAt(segments, "modified", line);
  return segment && !segment.changed ? line - segment.modified.from + segment.original.from : null;
}

function segmentAt(segments: readonly Segment[], side: "original" | "modified", line: number): Segment | undefined {
  let low = 0, high = segments.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (segments[middle][side].to <= line) low = middle + 1;
    else high = middle;
  }
  return segments[Math.min(low, segments.length - 1)];
}

function overlaps(spans: readonly LineSpan[], within: LineSpan): LineSpan[] {
  const result: LineSpan[] = [];
  for (const span of spans) {
    const from = Math.max(span.from, within.from), to = Math.min(span.to, within.to);
    if (from < to) result.push({ from, to });
  }
  return result;
}

function covers(spans: readonly LineSpan[], whole: LineSpan): boolean {
  return whole.from >= whole.to || spans.some(span => span.from <= whole.from && span.to >= whole.to);
}

/** Reads where the lines of an editor are, with its own fillers taken out. `measured` is in offsets. */
export function editorLines(view: EditorView, fillers: readonly Filler[], measured: readonly LineSpan[]): SideLines {
  const { doc } = view.state;
  const placed = fillerHeights(fillers);
  const columns = Math.max(10, Math.floor(view.contentDOM.clientWidth / Math.max(1, view.defaultCharacterWidth)));
  const inside = (line: number): boolean => {
    if (line > doc.lines) return false;
    const { from } = doc.line(line);
    return view.lineBlockAt(from).from < from;
  };
  return {
    inside,
    together: (line, length) => view.lineBlockAt(doc.line(line).from).to >= doc.line(Math.min(doc.lines, line + length - 1)).from,
    top: line => {
      const place = placeOf(view, line);
      // The top of a line's block includes the filler that stands before the line.
      return place === null ? view.lineBlockAt(doc.length).bottom - placed.total : view.lineBlockAt(place).top - placed.before(place);
    },
    measured: measured.map(span => ({ from: doc.lineAt(span.from).number, to: doc.lineAt(span.to).number + 1 })),
    visible: { from: doc.lineAt(view.viewport.from).number, to: doc.lineAt(view.viewport.to).number + 1 },
    estimate: span => {
      if (!view.lineWrapping) return (span.to - span.from) * view.defaultLineHeight;
      return estimatedRows(doc, columns, span) * view.defaultLineHeight;
    },
  };
}

const rowsOf = new WeakMap<Text, { columns: number; rows: Map<string, number> }>();

/** Asked again for every change on every scroll, so the answers are kept as long as the text and the width stay. */
function estimatedRows(doc: Text, columns: number, span: LineSpan): number {
  let known = rowsOf.get(doc);
  if (known?.columns !== columns) rowsOf.set(doc, known = { columns, rows: new Map() });
  const key = `${span.from}:${span.to}`;
  let rows = known.rows.get(key);
  if (rows === undefined) {
    rows = 0;
    for (let line = span.from; line < span.to; line++) rows += Math.max(1, Math.ceil(doc.line(line).length / columns));
    known.rows.set(key, rows);
  }
  return rows;
}

/** The height at which the text of a line starts, below a filler that stands before it. */
export function textTop(view: EditorView, fillers: readonly Filler[], line: number): number {
  const place = placeOf(view, line);
  if (place === null) return view.lineBlockAt(view.state.doc.length).bottom;
  return view.lineBlockAt(place).top + fillerHeights(fillers).at(place);
}

/** The height of the filler that stands before the line at this offset. */
export function fillerBefore(fillers: readonly Filler[], from: number): number { return fillerHeights(fillers).at(from); }

/** Where a line is drawn. The rows of a table count as equally high, which is near enough for a mark in the overview. */
export function drawnTop(view: EditorView, fillers: readonly Filler[], line: number): number {
  const { doc } = view.state;
  if (line > doc.lines) return textTop(view, fillers, line);
  const block = view.lineBlockAt(doc.line(line).from), first = doc.lineAt(block.from).number;
  if (first === line) return textTop(view, fillers, line);
  const top = textTop(view, fillers, first), lines = doc.lineAt(block.to).number + 1 - first;
  return top + (block.bottom - top) * (line - first) / lines;
}

/** Where the line above ends: the same place, but above the filler that stands between the two. */
export function drawnEnd(view: EditorView, fillers: readonly Filler[], line: number): number {
  const { doc } = view.state, last = fillers[fillers.length - 1];
  const filler = line <= doc.lines ? fillerBefore(fillers, doc.line(line).from) : last?.below ? last.height : 0;
  return drawnTop(view, fillers, line) - filler;
}

interface FillerHeights { total: number; before(position: number): number; at(position: number): number }

/** By the list itself, which is never changed: every line that is looked up asks for its sums. */
const heightsOf = new WeakMap<readonly Filler[], FillerHeights>();

function fillerHeights(fillers: readonly Filler[]): FillerHeights {
  let heights = heightsOf.get(fillers);
  if (!heights) heightsOf.set(fillers, heights = sumFillers(fillers));
  return heights;
}

function sumFillers(fillers: readonly Filler[]): FillerHeights {
  const above = [0];
  for (const filler of fillers) above.push(above[above.length - 1] + filler.height);
  const index = (position: number): number => {
    let low = 0, high = fillers.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (fillers[middle].below || fillers[middle].at >= position) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  return {
    total: above[above.length - 1],
    before: position => above[index(position)],
    at: position => {
      const filler = fillers[index(position)];
      return filler && !filler.below && filler.at === position ? filler.height : 0;
    },
  };
}

/** Where a filler for this line goes: before it, or before the first line below the block it is in. */
function placeOf(view: EditorView, line: number): number | null {
  const { doc } = view.state;
  if (line > doc.lines) return null;
  const { from } = doc.line(line), block = view.lineBlockAt(from);
  if (block.from === from) return from;
  return block.to >= doc.length ? null : block.to + 1;
}

export function toFillers(view: EditorView, spaces: readonly FillerSpace[]): Filler[] {
  const fillers: Filler[] = [];
  for (const { line, height } of spaces) {
    const place = placeOf(view, line);
    const filler = { at: place ?? view.state.doc.length, below: place === null, height };
    const last = fillers.at(-1);
    if (last?.at === filler.at && last.below === filler.below) fillers[fillers.length - 1] = { ...last, height: last.height + height };
    else fillers.push(filler);
  }
  return fillers;
}

export function sameFillers(a: readonly Filler[], b: readonly Filler[]): boolean {
  return a.length === b.length && a.every((filler, index) => filler.at === b[index].at && filler.below === b[index].below &&
    Math.abs(filler.height - b[index].height) < TOLERANCE);
}
