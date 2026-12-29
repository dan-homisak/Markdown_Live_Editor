import { StateField } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { blockAt, changeWithin, ComparisonValue } from "./comparisonField";

const key = {};

/**
 * Colors the rows of rendered tables whose source is in a changed block, and the cells that differ
 * in them. The table's own elements are not rebuilt.
 */
export function syncTableRowColors(view: EditorView, field: StateField<ComparisonValue>): void {
  view.requestMeasure({
    key,
    read: () => {
      const { blocks, indicators } = view.state.field(field), { doc } = view.state;
      return Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".mlrt-table-widget tr")).map(row => {
        const cells = Array.from(row.querySelectorAll<HTMLElement>(".mlrt-table-cell[data-source-from]"));
        const from = Number(cells[0]?.dataset.sourceFrom ?? "NaN");
        if (Number.isNaN(from) || from > doc.length) return { row, changed: false, whole: false, signed: false, cells: [] };
        // The row of dashes below the header is not drawn, so the header stands for it.
        const line = doc.lineAt(from), to = cells[0].dataset.rowKind === "header" && line.number < doc.lines ? doc.line(line.number + 1).to : from;
        const block = blockAt(blocks, from, to);
        return {
          row,
          changed: !!block,
          whole: !!block?.whole && block.from <= from,
          signed: !!block && indicators,
          cells: cells.map(cell => ({ cell, changed: !!block && !block.whole &&
            changeWithin(block, Number(cell.dataset.sourceFrom), Number(cell.dataset.sourceTo)) })),
        };
      });
    },
    write: rows => {
      for (const { row, changed, whole, signed, cells } of rows) {
        row.classList.toggle("mlrt-diff-line", changed);
        row.classList.toggle("mlrt-diff-whole", whole);
        row.classList.toggle("mlrt-diff-signed-row", signed);
        for (const { cell, changed: cellChanged } of cells) cell.classList.toggle("mlrt-diff-cell", cellChanged);
      }
    },
  });
}
