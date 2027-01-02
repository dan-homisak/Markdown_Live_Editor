import { EditorView } from "@codemirror/view";
import { blockMoveOrder, blockSize, ReorderBlock, ReorderSlot } from "../../shared/tableReorder";
import { reorderTableColumnsEdit, reorderTableRowsEdit } from "../../shared/tableStructureEdits";
import { ParsedTable, TableCellSourceEdit } from "../../shared/tableModel";
import { inspectTableCellSet, rectangleEnds } from "../../shared/tableSelectionSet";
import { tableStructureSelection } from "../../shared/tableDeletion";
import { focusedElementIn, tableEditorScope } from "../editorScope";
import { announceEditorStatus } from "../editorStatus";
import { findCell, focusCellAtEnd, getCellSelectionOffsets, setCellSelectionOffsets } from "./cellSelection";
import { applyTableMutation } from "./tableMutation";
import {
  addressFromCell,
  cellFromAddress,
  getTableRangeSelection,
  selectionCells,
  selectionRectangle,
  setTableRangeSelection,
  TableCellAddress,
} from "./tableRangeSelection";
import { animateTableReorder, stopTableMotion, TableAxis, tableSlots } from "./tableReorderMotion";
import { refuseTableEdit } from "./tableSourceWrite";
import { findTableWidgetById, getTableWidgetId, getTableWidgetTable, TABLE_GAP_CLASS, TABLE_HIDDEN_ROW_CLASS } from "./tableWidgetState";

/** A comparison puts rows between the table's own or hides some, so its rows cannot be dragged over each other. */
export function canDragTable(view: EditorView, wrapper: HTMLElement): boolean {
  return !view.state.readOnly && !isComposing(view, wrapper) && !wrapper.querySelector(`.${TABLE_GAP_CLASS}, .${TABLE_HIDDEN_ROW_CLASS}`);
}

/** Text that is being composed belongs to the cell it is in and would be written to the one that takes its place. */
function isComposing(view: EditorView, wrapper: HTMLElement): boolean {
  return view.composing || view.compositionStarted || wrapper.querySelector('[data-composing="true"]') !== null;
}

/** The header stays where it is, so row 1 is the first place a row can go to. */
export const firstReorderIndex = (axis: TableAxis): number => axis === "rows" ? 1 : 0;
export const reorderCount = (table: ParsedTable, axis: TableAxis): number => axis === "rows" ? table.body.length + 1 : table.columnCount;

/**
 * What an action on the handle of a row or a column is about: the whole rows or columns that are
 * selected together with it and lie beside it, or else that one alone.
 */
export function structureBlock(wrapper: HTMLElement, table: ParsedTable, axis: TableAxis, index: number): ReorderBlock {
  const selection = getTableRangeSelection(tableEditorScope(wrapper));
  if (selection?.wrapper !== wrapper) return { first: index, last: index };
  if (selection.cells) {
    const info = inspectTableCellSet(table, selectionCells(selection));
    const whole = new Set(axis === "rows" ? info.fullRows : info.fullColumns);
    let first = index, last = index;
    if (whole.has(index)) {
      while (whole.has(first - 1)) first--;
      while (whole.has(last + 1)) last++;
    }
    return { first, last };
  }
  const rectangle = tableStructureSelection(table, axis, index, { rectangle: selectionRectangle(selection), kind: selection.kind });
  return axis === "rows" ? { first: rectangle.top, last: rectangle.bottom } : { first: rectangle.left, last: rectangle.right };
}

interface ReorderOptions {
  /** The rows or columns that were moved, at their new place. */
  block?: ReorderBlock;
  /** Where everything was seen before, when that is not where the table has it now. */
  before?: readonly ReorderSlot[];
  /** Marks the block for a moment, when nothing else shows where it went. */
  landed?: boolean;
  /** The cell that gets the caret when the table had neither a caret nor a selection. */
  focus: TableCellAddress;
}

/**
 * Puts the rows or the columns of a table in another order as one edit and lets them glide there.
 * The caret and the selection stay with the cells they were in. Returns false when the table could
 * not be changed.
 */
export function reorderTable(
  view: EditorView,
  wrapper: HTMLElement,
  axis: TableAxis,
  order: readonly number[],
  options: ReorderOptions,
): boolean {
  const table = getTableWidgetTable(wrapper);
  if (!table) {
    refuseTableEdit(view, "the table changed before it could be reordered");
    return false;
  }
  const edit = axis === "rows" ? reorderTableRowsEdit(table, order) : reorderTableColumnsEdit(table, order);
  if (!edit || view.state.readOnly || isComposing(view, wrapper)) return false;

  const before = options.before ?? tableSlots(wrapper, axis);
  // What is measured from here on is where things are and not where they are seen.
  stopTableMotion(wrapper);
  const places = new Map(order.map((old, place) => [old, place]));
  const moved = ({ row, column }: TableCellAddress): TableCellAddress => axis === "rows"
    ? { row: places.get(row) ?? row, column } : { row, column: places.get(column) ?? column };
  const selection = getTableRangeSelection(tableEditorScope(wrapper));
  const selected = selection?.wrapper === wrapper ? { ...selection, cells: selectionCells(selection).map(moved) } : null;
  const active = findCell(focusedElementIn(view));
  const focused = active && wrapper.contains(active) ? addressFromCell(active) : null;
  const caret = focused ? getCellSelectionOffsets(active!) : null;

  const id = getTableWidgetId(wrapper);
  const current = (): HTMLElement | null => wrapper.isConnected ? wrapper : id === undefined ? null : findTableWidgetById(view, id);
  const restore = (): void => {
    const target = current();
    if (!target) return;
    if (selected) {
      const ends = { anchor: moved(selected.anchor), head: moved(selected.head) };
      const rectangle = rectangleEnds(selected.cells, ends.anchor, ends.head), { anchor, head } = rectangle ?? ends;
      setTableRangeSelection(target, Number(target.dataset.srcFrom), anchor, head, true,
        rectangle ? selected.kind : "cells", rectangle && !selection!.cells ? undefined : selected.cells);
      return;
    }
    const cell = cellFromAddress(target, focused ? moved(focused) : options.focus);
    if (!cell) return;
    if (!caret) { focusCellAtEnd(cell, true); return; }
    cell.focus({ preventScroll: true });
    setCellSelectionOffsets(cell, caret.anchor, caret.head);
  };
  // Rows with the same text change places without a change to the document.
  if (view.state.doc.sliceString(edit.from, edit.to) === edit.insert) restore();
  else if (!applyTableMutation(view, table, edit, restore)) return false;

  const target = current();
  if (target) {
    if (options.block) showBlock(view, target, axis, options.block);
    animateTableReorder(target, axis, order, before, { block: options.block, landed: options.landed && !selected && !focused });
  }
  return true;
}

/** Moves a block of rows or columns to `target`, the new index of its first one. */
export function moveTableBlock(
  view: EditorView,
  wrapper: HTMLElement,
  axis: TableAxis,
  block: ReorderBlock,
  target: number,
  options: Pick<ReorderOptions, "before" | "landed"> = {},
): boolean {
  const table = getTableWidgetTable(wrapper);
  const order = table && blockMoveOrder(reorderCount(table, axis), block.first, block.last, target);
  if (!table) {
    refuseTableEdit(view, "the table changed before it could be reordered");
    return false;
  }
  if (!order || Math.min(target, block.first) < firstReorderIndex(axis)) return false;
  return reorderTable(view, wrapper, axis, order, {
    ...options,
    block: { first: target, last: target + block.last - block.first },
    focus: axis === "rows" ? { row: target, column: 0 } : { row: 0, column: target },
  });
}

/** Moves the rows or columns with the caret or the selection in them by one place, for a key. */
export function moveTableByKey(view: EditorView, wrapper: HTMLElement, axis: TableAxis, direction: -1 | 1): void {
  const table = getTableWidgetTable(wrapper);
  if (!table || view.state.readOnly) return;
  const selection = getTableRangeSelection(tableEditorScope(wrapper)), cell = findCell(focusedElementIn(view));
  const address = cell && wrapper.contains(cell) ? addressFromCell(cell) : null;
  const cells = selection?.wrapper === wrapper ? selectionCells(selection) : address ? [address] : [];
  const indexes = new Set(cells.map(each => axis === "rows" ? each.row : each.column));
  if (!indexes.size) return;
  const first = Math.min(...indexes), last = Math.max(...indexes);
  if (last - first + 1 !== indexes.size) {
    announceEditorStatus(wrapper.ownerDocument, `Select ${axis} that are next to each other to move them.`);
    return;
  }
  moveTableBlock(view, wrapper, axis, { first, last }, first + direction);
}

/**
 * Adds rows with an edit that inserts `count` of them so that the first becomes row `first`. The
 * rows below make room for them, and `restoreFocus` gets the table as it is then.
 */
export function addTableRows(
  view: EditorView,
  wrapper: HTMLElement,
  table: ParsedTable,
  edit: TableCellSourceEdit,
  { first, count }: { first: number; count: number },
  restoreFocus: (wrapper: HTMLElement) => void,
): boolean {
  if (isComposing(view, wrapper)) return false;
  const before = tableSlots(wrapper, "rows"), id = getTableWidgetId(wrapper);
  stopTableMotion(wrapper);
  const current = (): HTMLElement | null => wrapper.isConnected ? wrapper : id === undefined ? null : findTableWidgetById(view, id);
  const changed = applyTableMutation(view, table, edit, () => {
    const target = current();
    if (target) restoreFocus(target);
  });
  const target = changed ? current() : null;
  const places = target ? tableSlots(target, "rows").length : 0;
  if (target && places === before.length + count) {
    const block = { first, last: first + count - 1 };
    showBlock(view, target, "rows", block);
    animateTableReorder(target, "rows", Array.from({ length: places }, (_, place) =>
      place < first ? place : place <= block.last ? null : place - count), before, { block, landed: true });
  }
  return changed;
}

/** Scrolls by what is missing and no more, so that keys can carry a row through a long table. */
function showBlock(view: EditorView, wrapper: HTMLElement, axis: TableAxis, block: ReorderBlock): void {
  const slots = tableSlots(wrapper, axis), table = wrapper.querySelector(".mlrt-table")!.getBoundingClientRect();
  const { start } = slots[block.first], size = blockSize(slots, block);
  if (axis === "rows") {
    const rect = view.scrollDOM.getBoundingClientRect();
    view.scrollDOM.scrollTop += missing(table.top + start, size, rect.top, rect.bottom);
    return;
  }
  // The line numbers stay at the left edge, above what scrolls under them.
  const scroll = wrapper.querySelector<HTMLElement>(".mlrt-table-scroll")!, rect = scroll.getBoundingClientRect();
  const gutter = wrapper.querySelector(".mlrt-table-source-line")?.getBoundingClientRect().width ?? 0;
  scroll.scrollLeft += missing(table.left + start, size, rect.left + gutter, rect.right);
}

function missing(start: number, size: number, low: number, high: number): number {
  if (start < low || size > high - low) return start - low;
  return Math.max(0, start + size - high);
}
