import { EditorView } from "@codemirror/view";
import { DiffBlock } from "../../shared/diffModel";
import { Filler } from "./comparisonField";

/** Differences smaller than this are rounding, and are carried on to the next pair of lines. */
const TOLERANCE = 0.5;

/** Where the lines of one side are when no filler is counted. */
export interface SideLines {
  /** The height at which a line starts. `lines + 1` is the end of the document. */
  top(line: number): number;
  /**
   * The line is drawn as part of a block that starts above it, such as a rendered table. Its top is
   * then that of the first line below the block.
   */
  inside(line: number): boolean;
}
export interface FillerSpace { line: number; height: number }

/**
 * Fillers that bring each pair of lines to the same height, given where the lines are without
 * any. Between two pairs the lines correspond one to one. Those stretches are looked into only
 * when their heights differ, for example because a line wraps on one side.
 */
export function alignSides(pairs: readonly (readonly [number, number])[], end: readonly [number, number],
  changed: (originalLine: number) => boolean, original: SideLines, modified: SideLines): { original: FillerSpace[]; modified: FillerSpace[] } {
  const result = { original: [] as FillerSpace[], modified: [] as FillerSpace[] };
  // How much further down the original has been moved than the modified side.
  let lead = 0;
  let previous: readonly [number, number] = [1, 1];
  const meet = (old: number, now: number): void => {
    // A block has no place for a filler in it. The two sides meet again below it.
    if (original.inside(old) !== modified.inside(now)) return;
    const difference = original.top(old) + lead - modified.top(now);
    if (Math.abs(difference) < TOLERANCE) return;
    if (difference > 0) result.modified.push({ line: now, height: difference });
    else result.original.push({ line: old, height: -difference });
    lead -= difference;
  };
  /** Lines of both sides are the same text; finds the ones of unequal height. */
  const even = (from: readonly [number, number], length: number): void => {
    if (length <= 0) return;
    const height = (side: SideLines, line: number): number => side.top(line + length) - side.top(line);
    if (Math.abs(height(original, from[0]) - height(modified, from[1])) < TOLERANCE) return;
    if (length === 1) {
      meet(from[0] + 1, from[1] + 1);
      return;
    }
    const half = length >> 1;
    even(from, half);
    even([from[0] + half, from[1] + half], length - half);
  };
  for (const pair of [...pairs, end]) {
    if (pair[0] < previous[0] || pair[1] < previous[1]) continue;
    const length = pair[0] - previous[0];
    if (length === pair[1] - previous[1] && !changed(previous[0])) even(previous, length);
    meet(pair[0], pair[1]);
    previous = pair;
  }
  return result;
}

/** Whether a line of the original is in a changed block. */
export function changedOriginalLine(blocks: readonly DiffBlock[]): (line: number) => boolean {
  return line => {
    let low = 0, high = blocks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (blocks[middle].original.end <= line) low = middle + 1;
      else high = middle;
    }
    return low < blocks.length && blocks[low].original.start <= line;
  };
}

/** Reads where the lines of an editor are, with its own fillers taken out. */
export function measuredLines(view: EditorView, fillers: readonly Filler[]): SideLines {
  const { doc } = view.state;
  const above = [0];
  for (const filler of fillers) above.push(above[above.length - 1] + filler.height);
  const total = above[above.length - 1];
  /** Height of the fillers above the one that may stand before `position`. */
  const filledBefore = (position: number): number => {
    let low = 0, high = fillers.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (fillers[middle].below || fillers[middle].at >= position) high = middle;
      else low = middle + 1;
    }
    return above[low];
  };
  const inside = (line: number): boolean => {
    if (line > doc.lines) return false;
    const { from } = doc.line(line);
    return view.lineBlockAt(from).from < from;
  };
  return {
    inside,
    top: line => {
      const place = placeOf(view, line);
      if (place === null) return view.lineBlockAt(doc.length).bottom - total;
      // The top of a line's block includes the filler that stands before the line.
      return view.lineBlockAt(place).top - filledBefore(place);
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
    Math.abs(filler.height - b[index].height) < TOLERANCE / 2);
}
