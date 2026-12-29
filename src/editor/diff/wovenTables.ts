import type { Text } from "@codemirror/state";
import type { DocumentDiff, TextRange } from "../../shared/diffModel";
import { cellDisplayOffset, getParsedTables, ParsedCell, ParsedRow, ParsedTable, rowToDisplayValues } from "../../shared/tableModel";
import { blockAt, sideBlocks, SideTable, sideTables } from "./comparisonField";
import { isWoven } from "./inlineLayout";

export interface OldCell {
  /** The text as the cell of a table holds it. */
  value: string;
  changed: boolean;
  /** Changed characters, in offsets into `value`. */
  ranges: TextRange[];
}

/** A row of the original that the inline view draws into the modified table. */
export interface OldRow {
  /** The start of the row it stands above. Past the end of the table when no row follows. */
  at: number;
  /** Its line in the original. */
  line: number;
  head: boolean;
  /** The modified side has no such row any more. */
  whole: boolean;
  cells: OldCell[];
}

/** What a table of the modified side shows of the original's, in offsets of the modified text. */
export interface WovenTable {
  from: number;
  to: number;
  rows: readonly OldRow[];
  /** Rows that did not change, with their line in the original. */
  numbers: readonly { at: number; line: number }[];
}

/**
 * The old rows for each table whose columns are the same on both sides. An old row stands right
 * above the one that replaced it, so that two versions of a cell are next to each other.
 */
export function wovenTables(original: Text, modified: Text, diff: DocumentDiff): WovenTable[] {
  const tables = (diff.tables ?? []).filter(isWoven);
  if (tables.length === 0) return [];
  const old = byLine(getParsedTables(original)), now = byLine(getParsedTables(modified)), blocks = sideBlocks(modified, diff, "modified");
  const changes = sideTables(original, tables, "original");
  return tables.flatMap((table, index) => {
    const before = old.get(table.original.start), after = now.get(table.modified.start);
    if (!before || !after) return [];
    const rows: OldRow[] = [], numbers: { at: number; line: number }[] = [];
    const lineOf = (row: ParsedRow): number => original.lineAt(row.from).number;
    const add = (row: ParsedRow, at: number, whole: boolean, dashes?: ParsedRow): void => {
      rows.push({ at, line: lineOf(row), head: !!dashes, whole, cells: oldCells(row, before, changes[index], whole, dashes) });
    };
    if (blockAt(blocks, after.header.from, after.delimiter.to)) add(before.header, after.header.from, false, before.delimiter);
    else numbers.push({ at: after.header.from, line: lineOf(before.header) });
    let next = 0;
    for (const [from, to] of table.rows) {
      if (to !== null) next = to + 1;
      if (from === null) continue;
      const row = before.body[from], place = after.body[to ?? next];
      if (to === null) add(row, place?.from ?? after.to + 1, true);
      else if (blockAt(blocks, place.from, place.to)) add(row, place.from, false);
      else numbers.push({ at: place.from, line: lineOf(row) });
    }
    return [{ from: after.from, to: after.to, rows, numbers }];
  });
}

function byLine(tables: readonly ParsedTable[]): Map<number, ParsedTable> {
  return new Map(tables.map(table => [table.startLine + 1, table]));
}

function oldCells(row: ParsedRow, table: ParsedTable, changes: SideTable, whole: boolean, dashes?: ParsedRow): OldCell[] {
  return rowToDisplayValues(row, table.columnCount).map((value, column) => {
    const own = row.cells[column], change = own && !whole ? changedCell(changes, own) : undefined;
    // The row of dashes is not drawn, so the header stands for it.
    const aligned = !!dashes?.cells[column] && !!changedCell(changes, dashes.cells[column]);
    return { value, changed: !!change || aligned, ranges: change ? displayRanges(own, change) : [] };
  });
}

/** The change in this cell, if there is one. */
export function changedCell(table: SideTable, { start, end }: ParsedCell): SideTable["cells"][number] | undefined {
  const { cells } = table;
  let low = 0, high = cells.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cells[middle].to < start) low = middle + 1;
    else high = middle;
  }
  return low < cells.length && cells[low].from >= start && cells[low].from <= end ? cells[low] : undefined;
}

/** Changed characters in offsets into the text a cell holds for editing. */
export function displayRanges(own: ParsedCell, change: SideTable["cells"][number]): TextRange[] {
  const text = own.raw.trim(), start = text ? own.start + own.raw.indexOf(text) : change.from;
  return change.inner.map(({ from, to }) => {
    const at = cellDisplayOffset(text, Math.max(0, from - start));
    return { from: at, to: from === to ? at : cellDisplayOffset(text, Math.max(0, to - start), true) };
  });
}
