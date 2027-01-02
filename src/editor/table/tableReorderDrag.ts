import { EditorView } from "@codemirror/view";
import { ParsedTable, sameTableContent } from "../../shared/tableModel";
import {
  blockMoveOrder,
  blockSize,
  edgeScrollSpeed,
  ReorderBlock,
  reorderLanding,
  reorderShifts,
  ReorderSlot,
  reorderTarget,
  resistPastEdges,
} from "../../shared/tableReorder";
import { EditorScope, tableEditorScope } from "../editorScope";
import { TABLE_CELL_SELECTOR } from "./cellSelection";
import { canDragTable, firstReorderIndex, moveTableBlock, structureBlock } from "./tableReordering";
import {
  animateTableReorder,
  cellsOf,
  rowsInView,
  shift,
  stopTableMotion,
  TableAxis,
  tableRows,
  tableSlots,
  TABLE_LIFTED_CLASS,
  TABLE_REORDERING_CLASS,
} from "./tableReorderMotion";
import { getTableWidgetTable } from "./tableWidgetState";

/**
 * Dragging a row or a column by its handle.
 *
 * The cells themselves follow the pointer, and the others make room as it passes them, so what is
 * seen before the button is released is what the table will be. All of it is transforms and one
 * overlay: nothing is measured again, no layout changes, and the document is not touched until the
 * drop, which is one edit. Escape, a lost pointer and any change to the table put everything back.
 */

/** A press that moves less than this is a click and opens the menu. */
const DRAG_THRESHOLD_PX = 4;

const activeScopes = new WeakSet<EditorScope>();

/** Presentation effects wait while rows or columns follow the pointer. */
export const isTableReorderActive = (scope: EditorScope): boolean => activeScopes.has(scope);

interface HandleDragOptions {
  wrapper: HTMLElement;
  view: EditorView;
  tableScroll: HTMLElement;
  tableElement: HTMLTableElement;
  handle: HTMLElement;
  axis: TableAxis;
  /** The row or column the handle is on now. */
  index: () => number | null;
  onStart: () => void;
  onEnd: () => void;
}

interface Gesture {
  block: ReorderBlock;
  table: ParsedTable;
  slots: ReorderSlot[];
  /** Where in the block it was taken hold of. */
  grip: number;
  target: number;
  start: number;
  extent: number;
  scrollLeft: number;
  rows: HTMLTableRowElement[];
  /** Which rows have their cells in place, to do no more than what has changed. */
  placed: Map<HTMLTableRowElement, number>;
  slot: HTMLElement;
  lift: HTMLElement;
}

export interface HandleDrag {
  /** From the press until everything is where it belongs, the handle stays with what it was pressed on. */
  isPressed: () => boolean;
  dispose: () => void;
}

export function bindTableHandleDrag(options: HandleDragOptions): HandleDrag {
  const { wrapper, view, tableScroll, tableElement, handle, axis } = options;
  const doc = wrapper.ownerDocument, win = doc.defaultView!;
  const scope = tableEditorScope(wrapper);
  const along = (event: { clientX: number; clientY: number }): number => axis === "rows" ? event.clientY : event.clientX;
  let press: { pointerId: number; x: number; y: number; index: number } | null = null;
  let pointer = { clientX: 0, clientY: 0 };
  let gesture: Gesture | null = null;
  let frame = 0;
  let swallowClick = false;

  const onPointerDown = (event: PointerEvent): void => {
    swallowClick = false;
    const index = options.index();
    if (event.button !== 0 || !event.isPrimary || event.ctrlKey || event.metaKey || index === null) return;
    press = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, index };
    handle.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!press || event.pointerId !== press.pointerId) return;
    pointer = { clientX: event.clientX, clientY: event.clientY };
    if (gesture) { event.preventDefault(); return; }
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_THRESHOLD_PX) return;
    begin();
  };

  const begin = (): void => {
    const table = getTableWidgetTable(wrapper), { index } = press!;
    if (!table || index < firstReorderIndex(axis) || !canDragTable(view, wrapper)) return;
    const block = structureBlock(wrapper, table, axis, index);
    if (block.first < firstReorderIndex(axis)) return;
    options.onStart();
    stopTableMotion(wrapper);
    const slots = tableSlots(wrapper, axis);
    const corner = tableElement.getBoundingClientRect();
    wrapper.classList.add(TABLE_REORDERING_CLASS);
    wrapper.dataset.reordering = axis;
    handle.dataset.dragging = "true";
    activeScopes.add(scope);
    swallowClick = true;
    const element = (className: string): HTMLElement => {
      const created = doc.createElement("div");
      created.className = className;
      created.setAttribute("aria-hidden", "true");
      tableScroll.append(created);
      return created;
    };
    gesture = {
      block, table, slots, target: block.first,
      grip: (axis === "rows" ? press!.y - corner.top : press!.x - corner.left) - slots[block.first].start,
      start: slots[block.first].start,
      extent: axis === "rows" ? corner.width : corner.height,
      scrollLeft: tableScroll.scrollLeft,
      rows: tableRows(wrapper), placed: new Map(),
      slot: element("mlrt-table-drop-slot"), lift: element("mlrt-table-drag-lift"),
    };
    // The line numbers belong to places and not to rows, so the frame of a row begins after them.
    const gutter = tableElement.querySelector(".mlrt-table-source-line")?.getBoundingClientRect().width ?? 0;
    const size = blockSize(slots, block);
    for (const box of [gesture.slot, gesture.lift]) {
      const across = { low: axis === "rows" ? gutter : 0, size: axis === "rows" ? gesture.extent - gutter : gesture.extent };
      Object.assign(box.style, axis === "rows"
        ? { left: `${across.low}px`, width: `${across.size}px`, top: `${tableElement.offsetTop}px`, height: `${size}px` }
        : { top: `${tableElement.offsetTop}px`, height: `${across.size}px`, left: "0px", width: `${size}px` });
      box.style.transform = shift(axis, gesture.start);
    }
    doc.addEventListener("keydown", onKeyDown, true);
    win.addEventListener("blur", cancel);
    follow();
  };

  /** Once a frame: where the pointer is now decides everything, also while the view scrolls under it. */
  const follow = (): void => {
    frame = 0;
    const current = gesture;
    if (!current) return;
    const latest = getTableWidgetTable(wrapper);
    if (!wrapper.isConnected || !latest || (latest !== current.table && !sameTableContent(latest, current.table))) { cancel(); return; }
    scrollAtEdge();
    const corner = tableElement.getBoundingClientRect();
    const lowest = current.slots[firstReorderIndex(axis)].start;
    const highest = reorderLanding(current.slots, current.block, current.slots.length - 1 - (current.block.last - current.block.first));
    const wanted = along(pointer) - (axis === "rows" ? corner.top : corner.left) - current.grip;
    current.start = resistPastEdges(wanted, lowest, highest);
    current.target = reorderTarget(current.slots, current.block, current.start, firstReorderIndex(axis));
    place(current);
    frame = win.requestAnimationFrame(follow);
  };

  const scrollAtEdge = (): void => {
    if (axis === "rows") {
      const rect = view.scrollDOM.getBoundingClientRect();
      view.scrollDOM.scrollTop += edgeScrollSpeed(pointer.clientY, rect.top, rect.bottom);
    } else if (tableScroll.scrollWidth > tableScroll.clientWidth) {
      const rect = tableScroll.getBoundingClientRect(), left = wrapper.getBoundingClientRect().left;
      tableScroll.scrollLeft += edgeScrollSpeed(pointer.clientX, left, rect.right);
    }
  };

  const place = (current: Gesture): void => {
    const { block, slots, target, start } = current, shifts = reorderShifts(slots, block, target);
    const moved = start - slots[block.first].start;
    const inBlock = (index: number): boolean => index >= block.first && index <= block.last;
    const visible = rowsInView(wrapper, current.rows);
    const numbers = axis === "rows" ? lineNumberShifts(current) : null;
    const setShift = (element: HTMLElement, distance: number): void => {
      const value = distance === 0 ? "" : shift(axis, distance);
      if (element.style.transform !== value) element.style.transform = value;
    };
    current.rows.forEach((row, index) => {
      if (!visible.has(row) && !(axis === "rows" && inBlock(index))) return;
      // Rows that are not dragged change only when the place does.
      const fresh = current.placed.get(row) !== target;
      current.placed.set(row, target);
      if (axis === "columns") {
        cellsOf(row).forEach((cell, column) => {
          if (inBlock(column)) { cell.classList.add(TABLE_LIFTED_CLASS); setShift(cell, moved); }
          else if (fresh) setShift(cell, shifts[column]);
        });
        return;
      }
      if (inBlock(index)) cellsOf(row).forEach(cell => { cell.classList.add(TABLE_LIFTED_CLASS); setShift(cell, moved); });
      else if (fresh) cellsOf(row).forEach(cell => setShift(cell, shifts[index]));
      const number = fresh && row.querySelector<HTMLElement>(".mlrt-table-source-line");
      if (number) setShift(number, numbers![index]);
    });
    current.slot.style.transform = shift(axis, reorderLanding(slots, block, target));
    current.lift.style.transform = shift(axis, start);
    handle.style.transform = shift(axis, moved - (tableScroll.scrollLeft - current.scrollLeft) * (axis === "columns" ? 1 : 0));
  };

  /** The number of a line stays at the top of the row that is on that line. */
  const lineNumberShifts = ({ slots, block, target }: Gesture): number[] => {
    let top = slots[0].start;
    return blockMoveOrder(slots.length, block.first, block.last, target)!.map((old, index) => {
      const distance = top - slots[index].start;
      top += slots[old].size;
      return distance;
    });
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (!press || event.pointerId !== press.pointerId) return;
    pointer = { clientX: event.clientX, clientY: event.clientY };
    if (gesture) { if (frame) win.cancelAnimationFrame(frame); follow(); }
    finish(true);
  };
  const onPointerLost = (event: PointerEvent): void => { if (press && event.pointerId === press.pointerId) finish(false); };
  const cancel = (): void => finish(false);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  };

  const finish = (drop: boolean): void => {
    const pressed = press, current = gesture;
    press = null;
    gesture = null;
    if (frame) win.cancelAnimationFrame(frame);
    frame = 0;
    if (pressed && handle.hasPointerCapture(pressed.pointerId)) handle.releasePointerCapture(pressed.pointerId);
    if (!current) { if (pressed) options.onEnd(); return; }
    doc.removeEventListener("keydown", onKeyDown, true);
    win.removeEventListener("blur", cancel);
    // The places things are seen at are the start of the way to the places they get.
    const before = wrapper.isConnected ? tableSlots(wrapper, axis) : null;
    const { block, target } = current;
    current.slot.remove();
    current.lift.remove();
    for (const cell of Array.from(wrapper.querySelectorAll<HTMLElement>(`${TABLE_CELL_SELECTOR}, .mlrt-table-source-line`))) {
      if (cell.style.transform) cell.style.transform = "";
      cell.classList.remove(TABLE_LIFTED_CLASS);
    }
    handle.style.transform = "";
    delete handle.dataset.dragging;
    delete wrapper.dataset.reordering;
    activeScopes.delete(scope);
    if (before) {
      const moved = drop && target !== block.first &&
        moveTableBlock(view, wrapper, axis, block, target, { before, landed: true });
      if (!moved) animateTableReorder(wrapper, axis, before.map((_, index) => index), before, { block });
    }
    options.onEnd();
  };

  const onClick = (event: MouseEvent): void => {
    if (!swallowClick) return;
    swallowClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  handle.addEventListener("pointerdown", onPointerDown);
  handle.addEventListener("pointermove", onPointerMove);
  handle.addEventListener("pointerup", onPointerUp);
  handle.addEventListener("pointercancel", onPointerLost);
  handle.addEventListener("lostpointercapture", onPointerLost);
  handle.addEventListener("click", onClick, true);
  return {
    isPressed: () => press !== null,
    dispose: () => {
      finish(false);
      stopTableMotion(wrapper);
      handle.removeEventListener("pointerdown", onPointerDown);
      handle.removeEventListener("pointermove", onPointerMove);
      handle.removeEventListener("pointerup", onPointerUp);
      handle.removeEventListener("pointercancel", onPointerLost);
      handle.removeEventListener("lostpointercapture", onPointerLost);
      handle.removeEventListener("click", onClick, true);
    },
  };
}
