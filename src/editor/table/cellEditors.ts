import type { CellTextEditSnapshot } from "../../shared/tableCellInput";
import { TABLE_WIDGET_SELECTOR } from "./tableWidgetState";

/**
 * How other parts of the editor write to a cell: through the very function
 * its table uses for typed text, so that the claim is checked, the caret is
 * kept and the step is one Undo, as for typing.
 */
export type CellEditor = (cell: HTMLElement, snapshot: CellTextEditSnapshot) => void;

const editors = new WeakMap<Element, CellEditor>();

export function registerCellEditor(wrapper: HTMLElement, edit: CellEditor): void {
  editors.set(wrapper, edit);
}

/** Replaces the text of a cell; false when its table takes no edits. */
export function editTableCell(cell: HTMLElement, snapshot: CellTextEditSnapshot): boolean {
  const wrapper = cell.closest(TABLE_WIDGET_SELECTOR), edit = wrapper && editors.get(wrapper);
  if (!edit) return false;
  edit(cell, snapshot);
  return true;
}
