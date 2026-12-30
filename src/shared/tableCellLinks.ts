import { markdownCellParser } from "../editor/markdown/markdownSyntax";
import { findMarkdownLinkAt, LinkDefinitions, MarkdownSourceLink } from "./markdownLinkValidation";
import { markdownCellToDisplayText, ParsedTable } from "./tableModel";

/** A cell by where its table starts, and its row (0 is the header) and column. */
export interface TableCellPlace { readonly table: number; readonly row: number; readonly column: number }

export function isTableCellPlace(value: unknown): value is TableCellPlace {
  if (!value || typeof value !== "object") return false;
  const { table, row, column } = value as Record<string, unknown>;
  return [table, row, column].every(each => Number.isSafeInteger(each) && Number(each) >= 0);
}

/** The link at an offset of a cell's text. References are defined outside the table, so they come from the document. */
export function findCellLink(value: string, position: number, definitions: () => LinkDefinitions | null): MarkdownSourceLink | null {
  return findMarkdownLinkAt(value, markdownCellParser.parse(value), position, [], definitions);
}

/** The same for a cell of the document's own tables, as the host finds it again. */
export function findTableCellLink(tables: readonly ParsedTable[], cell: TableCellPlace, position: number,
    definitions: () => LinkDefinitions | null): MarkdownSourceLink | null {
  const table = tables.find(each => each.from === cell.table), row = cell.row === 0 ? table?.header : table?.body[cell.row - 1];
  if (!table || !row || cell.column >= table.columnCount) return null;
  return findCellLink(markdownCellToDisplayText(row.cells[cell.column]?.raw ?? ""), position, definitions);
}
