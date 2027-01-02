import { parseMarkdownTableRow } from "./tableModel";

/** What `Enter` writes after a typed header row, and the data row the caret goes to (0 is the first below the header). */
export interface TypedTablePlan {
  insert: string;
  row: number;
}

/**
 * `Enter` at the end of `| Name | Date |` makes a table of it: a delimiter row and an empty row.
 * The line has to be a whole row, with both outer pipes and two cells or more, so that `|x|` and
 * text with a pipe in it stay text. `nextLine` is the line below, empty at the end of the document,
 * and `tableBelow` says that a table begins there, which then stays one of its own.
 */
export function planTypedTable(line: string, nextLine: string, tableBelow = false): TypedTablePlan | null {
  const indent = /^ {0,3}(?=\|)/.exec(line)?.[0];
  if (indent === undefined || !/\|[ \t]*$/.test(line)) return null;
  const { cells, text } = parseMarkdownTableRow(0, 0, line);
  // The last pipe may be an escaped one, which is part of the last cell.
  if (cells.length < 2 || cells[cells.length - 1].end === text.length) return null;
  const contents = cells.map(cell => cell.raw.trim());
  if (contents.every(content => content === "") || contents.every(content => /^:?-+:?$/.test(content))) return null;

  const delimiter = `\n${indent}|${cells.map(() => " --- ").join("|")}|`;
  // Rows that stand there already are its rows.
  if (!tableBelow && /^ {0,3}\|/.test(nextLine)) return { insert: delimiter, row: 0 };
  const emptyRow = `\n${indent}|${cells.map(() => "  ").join("|")}|`;
  // Other Markdown readers take a line directly below a table for one of its rows.
  return { insert: delimiter + emptyRow + (nextLine.trim() === "" ? "" : "\n"), row: 0 };
}
