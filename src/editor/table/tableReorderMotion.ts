import { ReorderBlock, ReorderSlot } from "../../shared/tableReorder";
import { TABLE_CELL_SELECTOR } from "./cellSelection";
import { tableBodyRows } from "./tableWidgetState";

export type TableAxis = "rows" | "columns";

/** Around the whole table while rows or columns are dragged, and until they have settled. */
export const TABLE_REORDERING_CLASS = "mlrt-table-reordering";
/** On the cells that move above the others. */
export const TABLE_LIFTED_CLASS = "mlrt-table-lifted";

const SETTLE_EASING = "cubic-bezier(0.2, 0, 0, 1)";
const SHORTEST_MS = 130, LONGEST_MS = 260, LANDED_MS = 700;

/** From the start of a drag until its cells have settled. What a cell cannot draw while it is away is drawn for it. */
export function markReordering(wrapper: HTMLElement, axis: TableAxis | null): void {
  wrapper.classList.toggle(TABLE_REORDERING_CLASS, axis !== null);
  wrapper.classList.toggle("mlrt-table-reordering-columns", axis === "columns");
}

interface Motion { animations: Animation[]; finish: () => void }
const motions = new WeakMap<HTMLElement, Motion>();

export function prefersReducedMotion(element: HTMLElement): boolean {
  return element.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** The header row and the body rows. Row 0 is the header. */
export function tableRows(wrapper: HTMLElement): HTMLTableRowElement[] {
  return [...Array.from(wrapper.querySelectorAll<HTMLTableRowElement>("thead tr")), ...tableBodyRows(wrapper)];
}

/** The rows on screen or close to it. Nothing else has to move to look right. */
export function rowsInView(wrapper: HTMLElement, rows: readonly HTMLTableRowElement[] = tableRows(wrapper)): Set<HTMLTableRowElement> {
  const view = wrapper.closest(".cm-scroller")?.getBoundingClientRect();
  const margin = 200;
  return new Set(rows.filter(row => {
    const rect = row.getBoundingClientRect();
    return !view || (rect.bottom > view.top - margin && rect.top < view.bottom + margin);
  }));
}

export const cellsOf = (row: HTMLElement): HTMLElement[] => Array.from(row.querySelectorAll<HTMLElement>(TABLE_CELL_SELECTOR));
export const shift = (axis: TableAxis, distance: number): string =>
  axis === "rows" ? `translateY(${distance}px)` : `translateX(${distance}px)`;

/** Where each row or column is seen now, in the middle of a movement too, measured from the table's corner. */
export function tableSlots(wrapper: HTMLElement, axis: TableAxis): ReorderSlot[] {
  const table = wrapper.querySelector(".mlrt-table")!.getBoundingClientRect();
  // A row's cells move and the row does not, so its first cell tells where it is.
  const cells = axis === "rows" ? tableRows(wrapper).map(row => row.querySelector<HTMLElement>(TABLE_CELL_SELECTOR)!)
    : cellsOf(tableRows(wrapper)[0]);
  return cells.map(cell => {
    const rect = cell.getBoundingClientRect();
    return axis === "rows" ? { start: rect.top - table.top, size: rect.height } : { start: rect.left - table.left, size: rect.width };
  });
}

/** How far a cell is seen from its place while it glides there. */
export function cellTravel(cell: HTMLElement): { x: number; y: number } {
  const transform = cell.getAnimations?.().length ? cell.ownerDocument.defaultView?.getComputedStyle(cell).transform : undefined;
  const matrix = transform && transform !== "none" ? new DOMMatrixReadOnly(transform) : null;
  return { x: matrix?.m41 ?? 0, y: matrix?.m42 ?? 0 };
}

/** Ends a movement at once, with everything in its final place. */
export function stopTableMotion(wrapper: HTMLElement): void {
  motions.get(wrapper)?.finish();
}

/**
 * Lets rows or columns that already have their new places glide there from where they were seen.
 * Only transforms and colors are animated, so the layout is the final one from the start and the
 * next edit, key or measurement never waits. `order` names the old index at each new place, and
 * null for a row that is new and fades in.
 */
export function animateTableReorder(
  wrapper: HTMLElement,
  axis: TableAxis,
  order: readonly (number | null)[],
  before: readonly ReorderSlot[],
  options: { block?: ReorderBlock; landed?: boolean } = {},
): void {
  stopTableMotion(wrapper);
  const { block, landed = false } = options;
  const rows = tableRows(wrapper), after = tableSlots(wrapper, axis);
  const scroller = wrapper.closest<HTMLElement>(".cm-scroller");
  const inBlock = (place: number): boolean => !!block && place >= block.first && place <= block.last;
  const still = prefersReducedMotion(wrapper);
  // Something that comes from far outside the view only has to be seen arriving.
  const reach = (axis === "rows" ? scroller?.clientHeight : scroller?.clientWidth) ?? 600;
  const distances = order.map((old, place) => still || old === null ? 0 : Math.max(-reach, Math.min(reach, before[old].start - after[place].start)));
  const duration = Math.min(LONGEST_MS, SHORTEST_MS + 0.5 * Math.max(0, ...distances.map(Math.abs)));
  const view = rowsInView(wrapper, rows);
  const animations: Animation[] = [], lifted: HTMLElement[] = [];

  const animate = (cell: HTMLElement, place: number): void => {
    const distance = distances[place];
    if (Math.abs(distance) >= 0.5) {
      animations.push(cell.animate([{ transform: shift(axis, distance) }, { transform: "none" }], { duration, easing: SETTLE_EASING }));
      if (inBlock(place)) { cell.classList.add(TABLE_LIFTED_CLASS); lifted.push(cell); }
    }
    if (order[place] === null && !still) animations.push(cell.animate([{ offset: 0, opacity: 0 }], { duration, easing: "ease-out" }));
    if (landed && inBlock(place)) {
      animations.push(cell.animate([{ offset: 0, backgroundColor: "var(--mlrt-landed-fill)" }],
        { duration: LANDED_MS, delay: still ? 0 : duration, easing: "ease-out" }));
    }
  };
  rows.forEach((row, index) => {
    if (!view.has(row)) return;
    if (axis === "rows") cellsOf(row).forEach(cell => animate(cell, index));
    else cellsOf(row).forEach((cell, column) => animate(cell, column));
  });
  // The frame of a selection goes with the rows it is around.
  const overlay = wrapper.querySelector<SVGElement>(".mlrt-table-selection-overlay");
  if (overlay && block && Math.abs(distances[block.first]) >= 0.5 && !wrapper.classList.contains(TABLE_REORDERING_CLASS)) {
    animations.push(overlay.animate([{ transform: shift(axis, distances[block.first]) }, { transform: "none" }], { duration, easing: SETTLE_EASING }));
  }

  const settled = (): void => {
    lifted.forEach(cell => cell.classList.remove(TABLE_LIFTED_CLASS));
    markReordering(wrapper, null);
  };
  if (!animations.length) { settled(); return; }
  const motion: Motion = {
    animations,
    finish: () => {
      if (motions.get(wrapper) !== motion) return;
      motions.delete(wrapper);
      animations.forEach(animation => animation.cancel());
      settled();
    },
  };
  motions.set(wrapper, motion);
  const moving = animations.filter(animation => animation.effect?.getTiming().duration === duration);
  void Promise.allSettled(moving.map(animation => animation.finished)).then(() => {
    if (motions.get(wrapper) === motion) settled();
  });
  void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
    if (motions.get(wrapper) === motion) motions.delete(wrapper);
  });
}
