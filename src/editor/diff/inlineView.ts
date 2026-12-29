import type { Text } from "@codemirror/state";
import type { DocumentDiff, LineRange, TextRange } from "../../shared/diffModel";
import { getParsedTables } from "../../shared/tableModel";
import type { LineSpan, Segment } from "./alignment";
import type { InlineSide } from "./comparisonField";
import { InlinePiece, inlinePieces, inlineSegments, isWoven } from "./inlineLayout";
import { wovenTables } from "./wovenTables";

export interface InlineView {
  segments: Segment[];
  original: InlineSide;
  modified: InlineSide;
  /**
   * For each block of the diff its lines of the original that show above the new ones and belong to
   * its arrow, in offsets. Null where the modified side says it all.
   */
  above: (TextRange | null)[];
}

/** What the two editors show when they stand in the same place. */
export function inlineView(original: Text, modified: Text, diff: DocumentDiff): InlineView {
  const woven = wovenTables(original, modified, diff), starts = new Set(woven.map(({ from }) => modified.lineAt(from).number));
  // Only a table whose old rows were found gives up its place in the original.
  const tables = (diff.tables ?? []).filter(table => isWoven(table) && starts.has(table.modified.start));
  const pieces = inlinePieces(diff.blocks, tables, tableLines(original), tableLines(modified));
  const offsets = ({ from, to }: LineSpan): TextRange => ({ from: original.line(from).from, to: original.line(to - 1).to });
  const shown: TextRange[] = [], taken: TextRange[] = [];
  for (const { original: lines, table } of pieces) if (lines.from < lines.to) (table ? taken : shown).push(offsets(lines));

  // Both are in order, so each block goes on where the last one stopped.
  let first = 0;
  const own = diff.blocks.map(block => {
    while (first < pieces.length && pieces[first].original.to < block.original.start) first++;
    const found: InlinePiece[] = [];
    for (let index = first; index < pieces.length && pieces[index].original.from <= block.original.end; index++)
      if (!pieces[index].table && holds(pieces[index].original, block.original)) found.push(pieces[index]);
    return found;
  });
  const sharing = new Map<InlinePiece, number>();
  for (const piece of own.flat()) sharing.set(piece, (sharing.get(piece) ?? 0) + 1);
  const above = diff.blocks.map((block, index) => {
    const lines = own[index].filter(piece => sharing.get(piece) === 1 || block.modified.start === block.modified.end)
      .map(({ original: { from, to } }) => ({ from: Math.max(from, block.original.start), to: Math.min(to, block.original.end) }))
      .filter(({ from, to }) => from < to);
    return lines.length > 0 ? offsets({ from: lines[0].from, to: lines[lines.length - 1].to }) : null;
  });
  return { segments: inlineSegments(pieces, [original.lines + 1, modified.lines + 1]), above,
    original: { shown, taken, woven: [] }, modified: { shown: [], taken: [], woven } };
}

/** Has lines of the block, or the place where the block has none. */
function holds({ from, to }: LineSpan, { start, end }: LineRange): boolean {
  return start === end ? start >= from && start <= to : start < to && end > from;
}

function tableLines(text: Text): LineRange[] {
  return getParsedTables(text).map(({ startLine, endLine }) => ({ start: startLine + 1, end: endLine + 2 }));
}
