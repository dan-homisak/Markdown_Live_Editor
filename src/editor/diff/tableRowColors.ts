import { StateField } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { ComparisonValue } from "./comparisonField";

const key = {};

/** Colors the rows of rendered tables whose source is in a changed block. The table's own elements are not rebuilt. */
export function syncTableRowColors(view: EditorView, field: StateField<ComparisonValue>): void {
  view.requestMeasure({
    key,
    read: () => {
      const { blocks } = view.state.field(field);
      return Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".mlrt-table-widget tr")).map(row => {
        const from = Number(row.querySelector<HTMLElement>(".mlrt-table-cell[data-source-from]")?.dataset.sourceFrom ?? "NaN");
        const block = blocks.find(candidate => !candidate.empty && candidate.from <= from && from <= candidate.to);
        return { row, changed: !!block, whole: !!block?.whole };
      });
    },
    write: rows => {
      for (const { row, changed, whole } of rows) {
        row.classList.toggle("mlrt-diff-line", changed);
        row.classList.toggle("mlrt-diff-whole", whole);
      }
    },
  });
}
