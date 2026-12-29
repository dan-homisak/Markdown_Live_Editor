import type { TextRange } from "../../shared/diffModel";
import type { ParsedTable } from "../../shared/tableModel";
import type { DocumentTableSelectionRegion } from "../documentSelectionState";

/**
 * The source of a selection as it is shown. A range that reaches into a table is wider or narrower
 * than the cells painted for it: with `regions`, those of a drag between text and tables, only their
 * cells count, and a table without one is not selected. Otherwise every table it meets is selected.
 */
export function selectedSource(range: TextRange, tables: readonly ParsedTable[], regions: readonly DocumentTableSelectionRegion[] | null): TextRange[] {
  const result: TextRange[] = [];
  let { from, to } = range;
  for (const table of tables) {
    if (table.to <= range.from || table.from >= range.to) continue;
    const rows = [table.header, ...table.body], region = regions?.find(({ tableFrom }) => tableFrom === table.from);
    if (!regions || region && region.top <= 0 && region.left <= 0 && region.bottom >= rows.length - 1 && region.right >= table.columnCount - 1) {
      from = Math.min(from, table.from);
      to = Math.max(to, table.to);
      continue;
    }
    if (table.from > from) result.push({ from, to: table.from });
    if (region) result.push(...rows.slice(region.top, region.bottom + 1).flatMap(row => row.cells.slice(region.left, region.right + 1).map(({ start, end }) => ({ from: start, to: end }))));
    from = table.to;
  }
  if (to > from) result.push({ from, to });
  return result;
}
