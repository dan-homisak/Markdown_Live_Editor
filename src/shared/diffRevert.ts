import { DiffBlock, DocumentDiff, LineIndex, LineRange, TextRange } from "./diffModel";

/** An edit of the modified text that brings a piece of the original back. */
export interface RevertEdit extends TextRange { insert: string }

/** Brings the lines of one changed block over. Everything else in the modified text stays as it is. */
export function revertBlock(original: string, modified: string, block: DiffBlock): RevertEdit[] {
  return [replaceLines(original, new LineIndex(original), block.original, modified, new LineIndex(modified), block.modified)];
}

/**
 * Brings over the changes that the selected text meets, and no more of them than it meets: changed
 * characters one by one, and of lines that were added those with something selected in them.
 */
export function revertSelection(original: string, modified: string, diff: DocumentDiff, selection: readonly TextRange[]): RevertEdit[] {
  const before = new LineIndex(original), after = new LineIndex(modified), edits: RevertEdit[] = [];
  const meets = ({ from, to }: TextRange): boolean => selection.some(range => range.from < to && range.to > from);
  /** Where characters are gone, there is only a place, and it can be at the edge of what is selected. */
  const meetsPlace = ({ from, to }: TextRange): boolean => from === to && selection.some(range => range.from < range.to && range.from <= from && range.to >= from);
  for (const block of diff.blocks) {
    const { start, end } = block.modified;
    if (start === end) {
      const place = start > after.count ? modified.length : after.start(start);
      if (meets({ from: place, to: place })) edits.push(replaceLines(original, before, block.original, modified, after, block.modified));
    } else if (block.original.start === block.original.end) {
      for (let line = start; line < end; line++) {
        if (!meetsLine(line)) continue;
        const first = line;
        while (line + 1 < end && meetsLine(line + 1)) line++;
        edits.push(replaceLines(original, before, block.original, modified, after, { start: first, end: line + 1 }));
      }
    } else {
      for (const change of block.inner) {
        if (meets(change.modified) || meetsPlace(change.modified)) edits.push({ ...change.modified, insert: original.slice(change.original.from, change.original.to) });
      }
    }
  }
  return edits;

  /** An empty line is selected when its line break is. */
  function meetsLine(line: number): boolean {
    return meets({ from: after.start(line), to: Math.max(after.start(line) + 1, after.end(line)) });
  }
}

/** Lines are replaced with their line break, and at the end of a text with the one before them. */
function replaceLines(source: string, from: LineIndex, lines: LineRange, target: string, to: LineIndex, place: LineRange): RevertEdit {
  const text = lines.start === lines.end ? null : source.slice(from.start(lines.start), from.end(lines.end - 1));
  if (place.start < place.end) {
    const start = to.start(place.start), end = to.end(place.end - 1);
    if (text !== null) return { from: start, to: end, insert: text };
    if (place.end <= to.count) return { from: start, to: to.start(place.end), insert: "" };
    return { from: Math.max(0, start - 1), to: end, insert: "" };
  }
  if (text === null) return { from: 0, to: 0, insert: "" };
  if (place.start > to.count) return { from: target.length, to: target.length, insert: `\n${text}` };
  return { from: to.start(place.start), to: to.start(place.start), insert: `${text}\n` };
}
