import {
  CellAlignment,
  ensureTableCellSeparatorSafe,
  formatMarkdownRow,
  ParsedRow,
  ParsedTable,
  TableCellSourceEdit,
  ReadonlyDocText,
} from "./tableModel";

/**
 * Pure structural mutations for parsed markdown tables. Each function maps a
 * parsed table plus a target index to a single source edit (or null when the
 * operation is invalid), keeping row/column mutation logic fully separate
 * from the UI that triggers it.
 *
 * Row operations touch only the lines they insert, remove or move, so every
 * other line keeps its exact source bytes. Column operations rebuild each
 * table line from the row's raw cell text (padding ragged rows first), so
 * existing cell content and padding whitespace are preserved verbatim.
 */

/** Raw text for an inserted or padded empty data cell. */
const EMPTY_DATA_CELL_RAW = "  ";

/** Raw text for an inserted or padded delimiter cell (left-aligned). */
const EMPTY_DELIMITER_CELL_RAW = " --- ";

/** Insert above the header: the new blank row owns the header and the old
 * header becomes the first body row. Keep the existing alignment delimiter. */
export function prependTableHeaderRowEdit(table: ParsedTable): TableCellSourceEdit {
  const separator = getTableLineSeparator(table);
  return { from: table.header.from, to: table.delimiter.to,
    insert: [indentOf(table.header) + formatMarkdownRow(Array.from({ length: table.columnCount }, () => "")),
      table.delimiter.text, table.header.text].join(separator) };
}

/** Join compatible tables when deletion consumes their final intervening blank line. */
export function joinTablesAcrossDeletion(
  doc: ReadonlyDocText,
  tables: readonly ParsedTable[],
  from: number,
  to: number,
): { edit: TableCellSourceEdit; table: ParsedTable; merged: ParsedTable } | null {
  for (let index = 0; index + 1 < tables.length; index++) {
    const first = tables[index], second = tables[index + 1];
    if (first.columnCount !== second.columnCount || from < first.to || to > second.from || from === to) continue;
    const remaining = doc.sliceString(first.to, from) + doc.sliceString(to, second.from);
    if (remaining.trim().length > 0 || (remaining.match(/\n/g)?.length ?? 0) > 1) continue;
    // Retain the second header as a data row; only its structural delimiter is removed.
    const separator = first.delimiter.from - first.header.to === 2 ? "\r\n" : "\n";
    return { table: first, merged: second, edit: { from: first.to, to: second.delimiter.to,
      insert: separator + second.header.text } };
  }
  return null;
}

/**
 * Inserts an empty column so the new column has index `columnIndex`
 * (0 inserts at the left edge, `columnCount` appends at the right edge).
 * Every existing row gets an empty cell; the delimiter gets `---`.
 */
export function insertTableColumnEdit(
  table: ParsedTable,
  columnIndex: number,
): TableCellSourceEdit | null {
  if (
    !Number.isInteger(columnIndex) ||
    columnIndex < 0 ||
    columnIndex > table.columnCount
  ) {
    return null;
  }

  return replaceTableLines(table, (rawCells, emptyCellRaw) => {
    const next = [...rawCells];
    next.splice(columnIndex, 0, emptyCellRaw);
    return next;
  });
}

/**
 * Deletes the column at `columnIndex` from every row. Refuses to delete the
 * final remaining column, which would leave an invalid table.
 */
export function deleteTableColumnEdit(
  table: ParsedTable,
  columnIndex: number,
): TableCellSourceEdit | null {
  if (
    table.columnCount <= 1 ||
    !Number.isInteger(columnIndex) ||
    columnIndex < 0 ||
    columnIndex >= table.columnCount
  ) {
    return null;
  }

  return replaceTableLines(table, (rawCells) => {
    const next = [...rawCells];
    next.splice(columnIndex, 1);
    return next;
  });
}

/**
 * Inserts an empty body row so the new row has body index `bodyIndex`
 * (0 inserts directly below the header, `body.length` appends at the bottom).
 * The new row gets an empty cell per current column.
 */
export function insertTableRowEdit(
  table: ParsedTable,
  bodyIndex: number,
): TableCellSourceEdit | null {
  if (
    !Number.isInteger(bodyIndex) ||
    bodyIndex < 0 ||
    bodyIndex > table.body.length
  ) {
    return null;
  }

  const previousRow =
    bodyIndex === 0 ? table.delimiter : table.body[bodyIndex - 1];
  const rowText = formatMarkdownRow(
    Array.from({ length: table.columnCount }, () => ""),
  );
  return {
    from: previousRow.to,
    to: previousRow.to,
    insert: `${getTableLineSeparator(table)}${indentOf(previousRow)}${rowText}`,
  };
}

/**
 * Deletes the body row at `bodyIndex` together with its preceding line break.
 * The header row cannot be deleted; a header-only table remains valid.
 */
export function deleteTableRowEdit(
  table: ParsedTable,
  bodyIndex: number,
): TableCellSourceEdit | null {
  if (!Number.isInteger(bodyIndex) || bodyIndex < 0) {
    return null;
  }

  const row = table.body[bodyIndex];
  if (!row) {
    return null;
  }

  const previousRow =
    bodyIndex === 0 ? table.delimiter : table.body[bodyIndex - 1];
  return { from: previousRow.to, to: row.to, insert: "" };
}

/**
 * Puts the body rows in the given order: the old index at each new place, where row 0 is the header,
 * which stays. Each row keeps its exact source, and each line break its place. When nothing changes
 * the edit is empty.
 */
export function reorderTableRowsEdit(table: ParsedTable, order: readonly number[]): TableCellSourceEdit | null {
  const rows = [table.header, ...table.body];
  if (order[0] !== 0 || order.length !== rows.length || new Set(order).size !== rows.length ||
    order.some(index => !rows[index])) {
    return null;
  }
  const changed = rows.flatMap((row, index) => row.text === rows[order[index]].text ? [] : [index]);
  if (changed.length === 0) {
    return { from: table.from, to: table.from, insert: "" };
  }
  const first = changed[0], last = changed[changed.length - 1];
  return {
    from: rows[first].from,
    to: rows[last].to,
    insert: order.slice(first, last + 1).map((index, offset) => offset === 0 ? rows[index].text
      : (rows[first + offset].from - rows[first + offset - 1].to === 2 ? "\r\n" : "\n") + rows[index].text).join(""),
  };
}

/** Puts the columns in the given order: the old index at each new place. Their alignment goes with them. */
export function reorderTableColumnsEdit(table: ParsedTable, order: readonly number[]): TableCellSourceEdit | null {
  if (order.length !== table.columnCount || new Set(order).size !== order.length ||
    order.some(column => !Number.isInteger(column) || column < 0 || column >= table.columnCount)) {
    return null;
  }
  const lines = [table.header, table.delimiter, ...table.body].map(row => {
    const count = row.cells.length;
    // The row is too short to hold any of what moves.
    if (order.every((from, to) => from === to || (from >= count && to >= count))) {
      return row.text;
    }
    const empty = row === table.delimiter ? EMPTY_DELIMITER_CELL_RAW : EMPTY_DATA_CELL_RAW;
    const cells = order.map(column => row.cells[column]?.raw ?? empty);
    const before = row.text.slice(0, row.cells[0].start - row.from);
    const after = row.text.slice(row.cells[count - 1].end - row.from);
    // An empty cell at the edge of a row without outer pipes would not be a cell.
    return wrapCells(cells, before.includes("|") && after.includes("|") ? [before, after] : ["|", "|"]);
  });
  return { from: table.from, to: table.to, insert: lines.join(getTableLineSeparator(table)) };
}

/** Copies the rows `first`..`last`, where row 0 is the header, directly below themselves. */
export function duplicateTableRowsEdit(table: ParsedTable, first: number, last: number): TableCellSourceEdit | null {
  const rows = [table.header, ...table.body];
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last < first || !rows[last]) {
    return null;
  }
  const at = last === 0 ? table.delimiter.to : rows[last].to;
  const separator = getTableLineSeparator(table);
  return { from: at, to: at, insert: rows.slice(first, last + 1).map(row => separator + row.text).join("") };
}

/**
 * Inserts rows of raw cell source so that the first of them becomes row `position`, where row 0 is
 * the header. Rows that are wider than the table add columns at its right edge.
 */
export function insertCopiedTableRowsEdit(
  table: ParsedTable,
  position: number,
  copied: readonly (readonly string[])[],
): TableCellSourceEdit | null {
  const rows = [table.header, ...table.body];
  if (!Number.isInteger(position) || position < 0 || position > rows.length || copied.length === 0 ||
    copied.some(cells => cells.length === 0)) {
    return null;
  }
  const width = copied.reduce((widest, cells) => Math.max(widest, cells.length), table.columnCount);
  const indent = indentOf(position > 1 ? rows[position - 1] : table.header);
  const inserted = copied.map(cells =>
    indent + wrapCells(Array.from({ length: width }, (_, column) => cells[column] ?? EMPTY_DATA_CELL_RAW)));
  const separator = getTableLineSeparator(table);
  if (width === table.columnCount && position > 0) {
    const at = position === 1 ? table.delimiter.to : rows[position - 1].to;
    return { from: at, to: at, insert: inserted.map(text => separator + text).join("") };
  }
  const widened = (row: ParsedRow, empty: string): string =>
    width === table.columnCount ? row.text : fullRowText(row, width, empty);
  const texts = rows.map(row => widened(row, EMPTY_DATA_CELL_RAW));
  texts.splice(position, 0, ...inserted);
  return {
    from: table.from,
    to: table.to,
    insert: [texts[0], widened(table.delimiter, EMPTY_DELIMITER_CELL_RAW), ...texts.slice(1)].join(separator),
  };
}

/** Aligns the columns `first`..`last`. Only their cells of the delimiter row change, and only in their colons. */
export function setTableColumnAlignmentEdit(
  table: ParsedTable,
  first: number,
  last: number,
  alignment: CellAlignment,
): TableCellSourceEdit | null {
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last < first || last >= table.columnCount) {
    return null;
  }
  const { delimiter } = table;
  const cells = paddedRawCells(delimiter, table.columnCount, EMPTY_DELIMITER_CELL_RAW)
    .map((raw, column) => column < first || column > last || table.alignments[column] === alignment
      ? raw : alignedDelimiterCell(raw, alignment));
  return last < delimiter.cells.length
    ? { from: delimiter.cells[first].start, to: delimiter.cells[last].end, insert: cells.slice(first, last + 1).join("|") }
    : { from: delimiter.from, to: delimiter.to, insert: wrapCells(cells) };
}

/** The same cell with other colons. It stays as wide as it was where three dashes leave the room. */
function alignedDelimiterCell(raw: string, alignment: CellAlignment): string {
  const [, before, marker, after] = /^(\s*)(.*?)(\s*)$/.exec(raw)!;
  const open = alignment === "center" ? ":" : "", close = alignment === "left" ? "" : ":";
  const dashes = Math.max(3, marker.length - open.length - close.length);
  return `${before}${open}${"-".repeat(dashes)}${close}${after}`;
}

/** The row's own text, or the row written out when it has fewer cells than the table has columns. */
function fullRowText(row: ParsedRow, columnCount: number, emptyCellRaw: string): string {
  return row.cells.length >= columnCount ? row.text : wrapCells(paddedRawCells(row, columnCount, emptyCellRaw));
}

function wrapCells(rawCells: readonly string[], [before, after]: readonly [string, string] = ["|", "|"]): string {
  return `${before}${rawCells.map(ensureTableCellSeparatorSafe).join("|")}${after}`;
}

/**
 * Rebuilds every table line from raw cell text (padded to the full column
 * count so ragged rows stay consistent through structural edits) and returns
 * one whole-table replacement edit.
 */
function replaceTableLines(
  table: ParsedTable,
  mutateRawCells: (rawCells: string[], emptyCellRaw: string) => string[],
): TableCellSourceEdit {
  const lines = [table.header, table.delimiter, ...table.body].map((row) => {
    const emptyCellRaw =
      row === table.delimiter ? EMPTY_DELIMITER_CELL_RAW : EMPTY_DATA_CELL_RAW;
    const rawCells = mutateRawCells(
      paddedRawCells(row, table.columnCount, emptyCellRaw),
      emptyCellRaw,
    );
    return wrapCells(rawCells);
  });
  return {
    from: table.from,
    to: table.to,
    insert: lines.join(getTableLineSeparator(table)),
  };
}

function paddedRawCells(
  row: ParsedRow,
  columnCount: number,
  emptyCellRaw: string,
): string[] {
  return Array.from(
    { length: columnCount },
    (_, column) => row.cells[column]?.raw ?? emptyCellRaw,
  );
}

/** Line separator in use between the table's own lines (`\n` or `\r\n`). */
/** What stands before a row. In a list item a row without it would end the item, and the table with it. */
function indentOf(row: ParsedRow): string {
  return /^[ \t]*/.exec(row.text)![0];
}

function getTableLineSeparator(table: ParsedTable): string {
  return table.delimiter.from - table.header.to === 2 ? "\r\n" : "\n";
}
