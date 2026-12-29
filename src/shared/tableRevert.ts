import type { InnerChange, LineRange, TextRange } from "./diffModel";
import { cellText, TableDiff } from "./tableDiff";
import { ensureTableCellSeparatorSafe, ParsedRow, ParsedTable, parseMarkdownTables } from "./tableModel";

/** Selected text or cells: ranges that do not overlap. An empty one is a selected cell without any text. */
export class SelectedRanges {
  private readonly ranges: readonly TextRange[];
  private readonly filled: readonly TextRange[];

  public constructor(ranges: readonly TextRange[], offset = 0) {
    this.ranges = ranges.map(({ from, to }) => ({ from: from - offset, to: to - offset })).sort((a, b) => a.from - b.from || a.to - b.to);
    this.filled = this.ranges.filter(({ from, to }) => to > from);
  }

  public from(offset: number): SelectedRanges { return new SelectedRanges(this.ranges, offset); }

  /** Something is selected in this range, or on both sides of an empty one. To touch it is not enough, as in the stock diff. */
  public meets({ from, to }: TextRange): boolean {
    const last = lastFrom(this.filled, Math.max(from, to - 1), from === to);
    return !!last && last.to > from;
  }

  /** Something is selected in this range, be it a cell without any text, or right beside it. */
  public reaches({ from, to }: TextRange): boolean {
    const last = lastFrom(this.ranges, to, false);
    return !!last && last.to >= from;
  }

  public covers({ from, to }: TextRange): boolean {
    const last = lastFrom(this.ranges, from, false);
    return !!last && last.to >= to;
  }
}

/** The last range that starts at or before a place, or `strictly` before it. */
function lastFrom(ranges: readonly TextRange[], place: number, strictly: boolean): TextRange | undefined {
  let low = 0, high = ranges.length;
  while (low < high) {
    const middle = (low + high) >> 1, { from } = ranges[middle];
    if (strictly ? from < place : from <= place) low = middle + 1;
    else high = middle;
  }
  return ranges[low - 1];
}

/** One side's table with the text its offsets count in. */
export interface TableSource { table: ParsedTable; text: string }
/** Edits of the modified table: of characters, or of whole lines, counted from the header as line 0. */
export type TableRevertEdit = TextRange & { insert: string } | { lines: LineRange; text: string | null };

type Edit = TextRange & { insert: string };
/** What becomes of a cell that differs: all of it comes over, or parts of its text. */
interface CellRevert { all: boolean; edits: Edit[] }

type RowKind = "header" | "delimiter" | "body";
/** An empty cell, as the editor writes it, and dashes that align nothing. */
const BLANK: Record<RowKind, string> = { header: "  ", delimiter: " --- ", body: "  " };

/**
 * Brings over what is selected in a table: cells, and text in a cell. A row or a column that was added
 * goes when all of it is selected. One that is gone returns when all of what is now on both sides of
 * its place is selected, or the whole table. So cells never take each other's text, and the arrow
 * beside a row is there for the row.
 */
export function revertInTable(diff: TableDiff, original: TableSource, modified: TableSource, selection: SelectedRanges): TableRevertEdit[] {
  const { columns, rows } = diff, old = original.table, now = modified.table, shown = [now.header, ...now.body];
  const isCovered = (row: ParsedRow, column: number): boolean => coversCell(selection, row, column);
  const isRowCovered = (row: ParsedRow): boolean => row.cells.every((_, column) => isCovered(row, column));
  const isWhole = isWholeTable(now, selection);

  const isColumnCovered = columns.map(([, column]) => column !== null && shown.every(row => !row.cells[column] || isCovered(row, column)));
  /** By position in `columns`: an added one goes, a removed one returns. */
  const isBrought = columns.map(([a, b], index) => a === null || b === null ? isWhole || (b !== null ? isColumnCovered[index] : isBetween(columns, index, at => isColumnCovered[at])) : false);
  const anyColumn = isBrought.includes(true), everyColumn = columns.every(([a, b], index) => a !== null && b !== null || isBrought[index]);

  const changes = new Map(diff.cells.flatMap(change => change.modified ? [[change.modified.from, change.inner] as const] : []));
  const edits: TableRevertEdit[] = [
    ...matched("header", old.header, now.header, isRowCovered(now.header), (_, b) => cellRevert(now.header, b)),
    // The dashes are not shown. What they set belongs to the header above them.
    ...matched("delimiter", old.delimiter, now.delimiter, false, (a, b) => old.alignments[a] === now.alignments[b] ? null : { all: isCovered(now.header, b), edits: [] }),
  ];
  let line = 2;
  for (let index = 0; index < rows.length;) {
    const [a, b] = rows[index];
    if (a !== null && b !== null) {
      const row = now.body[b];
      edits.push(...matched("body", old.body[a], row, isRowCovered(row), (_, column) => cellRevert(row, column)));
      line++;
      index++;
      continue;
    }
    const start = line, text: string[] = [];
    let isChanged = false;
    for (; index < rows.length; index++) {
      const [a, b] = rows[index];
      if (a !== null && b !== null) break;
      if (a !== null) {
        if (!isWhole && !isBetween([[0, 0], ...rows], index + 1, at => isRowCovered(shown[at === 0 ? 0 : rows[at - 1][1]! + 1]))) continue;
        text.push(returning(old.body[a]));
        isChanged = true;
      } else {
        const row = now.body[b!];
        line++;
        if (isWhole || isRowCovered(row)) isChanged = true;
        else {
          text.push(anyColumn ? composed("body", row, columns.map(([a, b], at) => b === null ? isBrought[at] ? BLANK.body : null : a === null && isBrought[at] ? null : row.cells[b]?.raw)) : row.text);
          isChanged ||= anyColumn;
        }
      }
    }
    if (isChanged) edits.push({ lines: { start, end: line }, text: text.length > 0 ? text.join("\n") : null });
  }
  return edits;

  function cellRevert(row: ParsedRow, column: number): CellRevert | null {
    const inner = changes.get(cellText(row, column)!.from);
    if (!inner) return null;
    const met = inner.filter(change => selection.meets(change.modified));
    return { all: isCovered(row, column), edits: met.map(change => edited(change)) };
  }

  function edited({ original: { from, to }, modified }: InnerChange): Edit {
    return { ...modified, insert: original.text.slice(from, to) };
  }

  /** A row both sides have. `revert` says what of a cell that differs comes over. */
  function matched(kind: RowKind, before: ParsedRow, after: ParsedRow, isAll: boolean, revert: (a: number, b: number) => CellRevert | null): Edit[] {
    const edits: Edit[] = [];
    let isLeft = false, isShort = false;
    const cells = columns.map(([a, b], index): string | null | undefined => {
      if (a === null) return isBrought[index] ? null : after.cells[b!]?.raw;
      if (b === null) return isBrought[index] ? before.cells[a]?.raw : null;
      const was = before.cells[a], is = after.cells[b];
      if (!is) {
        // A short row shows an empty cell here, which has no place in the source that could be selected.
        if (!was?.raw.trim()) return undefined;
        if (!isAll) isLeft = true;
        else isShort = true;
        return isAll ? was.raw : undefined;
      }
      const change = revert(a, b);
      if (!change) return is.raw;
      const text = applyEdits(is.raw, change.edits, is.start);
      // Without some of its characters, what is left of a text can hold a bare pipe. Then all of the cell comes over.
      if (change.all || change.edits.length > 0 && !isOneCell(text)) {
        const insert = was ? ensureTableCellSeparatorSafe(was.raw) : BLANK[kind];
        edits.push({ from: is.start, to: is.end, insert });
        return insert;
      }
      isLeft = true;
      edits.push(...change.edits);
      return text;
    });
    // With nothing left to bring over, the row is the original's again, down to its spaces.
    const isDone = everyColumn && (isWhole || isAll || !isLeft && (anyColumn || edits.length > 0));
    if (isDone) return [{ from: after.from, to: after.to, insert: before.text }];
    if (!anyColumn && !isShort && (edits.length === 0 || readsAs(kind, applyEdits(after.text, edits, after.from), presentCells(kind, cells)))) return edits;
    return [{ from: after.from, to: after.to, insert: composed(kind, after, cells) }];
  }

  /** A row that is only in the original, with the columns the table has afterwards. */
  function returning(row: ParsedRow): string {
    return everyColumn ? row.text : composed("body", row, columns.map(([a, b], index) => a === null ? isBrought[index] ? null : BLANK.body : b === null && !isBrought[index] ? null : row.cells[a]?.raw));
  }
}

function coversCell(selection: SelectedRanges, row: ParsedRow, column: number): boolean {
  const text = cellText(row, column);
  return !!text && selection.covers(text);
}

export function isWholeTable({ header, body }: ParsedTable, selection: SelectedRanges): boolean {
  return [header, ...body].every(row => row.cells.every((_, column) => coversCell(selection, row, column)));
}

/** Whether what a list still has on both sides of a place is there and passes. */
function isBetween(list: readonly (readonly [number | null, number | null])[], index: number, passes: (at: number) => boolean): boolean {
  let above = index - 1, below = index + 1;
  while (above >= 0 && list[above][1] === null) above--;
  while (below < list.length && list[below][1] === null) below++;
  return above >= 0 && below < list.length && passes(above) && passes(below);
}

/** `null` is no cell, `undefined` one that a short row leaves out. */
type Cells = readonly (string | null | undefined)[];

function presentCells(kind: RowKind, cells: Cells): string[] {
  const present = cells.filter(cell => cell !== null);
  while (present.length > 1 && present.at(-1) === undefined) present.pop();
  return present.map(cell => cell ?? BLANK[kind]);
}

/** A row with these cells and the outer pipes of another one, unless it would not be read as they are meant. */
function composed(kind: RowKind, like: ParsedRow, cells: Cells): string {
  const raw = presentCells(kind, cells), first = like.cells[0], last = like.cells[like.cells.length - 1];
  const line = like.text.slice(0, first.start - like.from) + raw.map((cell, index) => index < raw.length - 1 ? ensureTableCellSeparatorSafe(cell) : cell).join("|") + like.text.slice(last.end - like.from);
  return readsAs(kind, line, raw) ? line : `|${raw.map(cell => ` ${cell.trim()} `).join("|")}|`;
}

/**
 * Whether a line is a row of a table with exactly these cells. An empty first cell needs an outer
 * pipe, a backslash hides the pipe after it, and a deep indent makes the line code.
 */
function readsAs(kind: RowKind, line: string, cells: readonly string[]): boolean {
  const lines = { header: [line, "| --- |"], delimiter: ["| a |", line], body: ["| a |", "| --- |", line] }[kind], [table] = parseMarkdownTables(lines.join("\n"));
  const row = table?.startLine === 0 ? kind === "body" ? table.body[0] : table[kind] : undefined;
  return row?.cells.length === cells.length && cells.every((cell, index) => cell.trim() === row.cells[index].raw.trim());
}

function isOneCell(text: string): boolean { return readsAs("body", `|${ensureTableCellSeparatorSafe(text)}|`, [text]); }

function applyEdits(text: string, edits: readonly Edit[], offset: number): string {
  let result = "", at = 0;
  for (const { from, to, insert } of edits) {
    result += text.slice(at, from - offset) + insert;
    at = to - offset;
  }
  return result + text.slice(at);
}
