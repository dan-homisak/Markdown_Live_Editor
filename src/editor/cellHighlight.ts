import { EditorView } from "@codemirror/view";
import { cellTravel } from "./table/tableReorderMotion";
import { TABLE_HIDDEN_ROW_CLASS } from "./table/tableWidgetState";

/**
 * Painting text highlights inside rendered table cells.
 *
 * A cell's DOM must not change under the caret, so a highlight in a cell is
 * never a wrapper element. Its fill is painted through the CSS Custom Highlight
 * API. That API can only fill, so the border a theme asks for comes from one
 * positioned box per match, in a layer over the table. The occurrence highlight
 * and find both paint this way and share what is here.
 */
export interface CellRing {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Class of the ring's box; the layer's default when left out. */
  className?: string;
}

/** On every ring layer, whichever feature owns it. */
export const CELL_RING_LAYER_CLASS = "mlrt-table-highlight-rings";

export interface CellHighlightRegistry {
  set(name: string, highlight: object): void;
  delete(name: string): void;
}

export function cellHighlightRegistry(view: EditorView): CellHighlightRegistry | null {
  const css = (view.dom.ownerDocument.defaultView as (Window & { CSS?: { highlights?: unknown } }) | null)?.CSS;
  return (css?.highlights as CellHighlightRegistry | undefined) ?? null;
}

/**
 * A highlight name belongs to the whole page, while a comparison shows two editors on it. Each
 * editor's ranges are kept apart here and painted together, so neither replaces the other's.
 */
const rangesByEditor = new WeakMap<CellHighlightRegistry, Map<string, Map<EditorView, readonly Range[]>>>();

/**
 * On each cell that holds a highlight: their names. The rules ask for it, because a browser works
 * a `::highlight` rule out for every element it matches, and a large table has thousands of cells.
 */
const HIGHLIGHTED = "data-mlrt-highlight";
const cellsByEditor = new WeakMap<EditorView, Map<string, Set<Element>>>();

/** The cells in which `name` is painted. */
export function highlightedCells(name: string): string {
  return `[${HIGHLIGHTED}~="${name}"]`;
}

function markCells(view: EditorView, name: string, ranges: readonly Range[]): void {
  const names = cellsByEditor.get(view) ?? new Map<string, Set<Element>>(), cells = new Set<Element>();
  cellsByEditor.set(view, names);
  for (const { startContainer: start } of ranges) {
    const cell = (start?.nodeType === 1 ? start as Element : start?.parentElement)?.closest(".mlrt-table-cell, .mlrt-table-old-cell");
    if (cell) cells.add(cell);
  }
  const change = (cell: Element, has: boolean): void => {
    const held = (cell.getAttribute(HIGHLIGHTED) ?? "").split(" ").filter(other => other && other !== name);
    if (has) held.push(name);
    if (held.length > 0) cell.setAttribute(HIGHLIGHTED, held.join(" "));
    else cell.removeAttribute(HIGHLIGHTED);
  };
  for (const cell of names.get(name) ?? []) if (!cells.has(cell)) change(cell, false);
  for (const cell of cells) if (!names.get(name)?.has(cell)) change(cell, true);
  names.set(name, cells);
}

/** Registers this editor's `ranges` under `name`, or withdraws them when there are none. */
export function setCellHighlight(view: EditorView, name: string, ranges: readonly Range[], priority = 0): void {
  const registry = cellHighlightRegistry(view);
  if (!registry) return;
  markCells(view, name, ranges);
  const names = rangesByEditor.get(registry) ?? new Map<string, Map<EditorView, readonly Range[]>>();
  rangesByEditor.set(registry, names);
  const editors = names.get(name) ?? new Map<EditorView, readonly Range[]>();
  names.set(name, editors);
  if (ranges.length > 0) editors.set(view, ranges);
  else editors.delete(view);
  const painted = Array.from(editors.values()).flat();
  const win = view.dom.ownerDocument.defaultView as (Window & { Highlight?: new () => { priority: number; add(range: Range): void } }) | null;
  if (painted.length === 0 || !win?.Highlight) {
    registry.delete(name);
    return;
  }
  const highlight = new win.Highlight();
  for (const range of painted) highlight.add(range);
  highlight.priority = priority;
  registry.set(name, highlight);
}

/**
 * Whether the theme draws a border from `variable`, so ring boxes are needed.
 * No layer exists while it draws none.
 */
export function cellRingsVisible(view: EditorView, variable: string): boolean {
  const win = view.dom.ownerDocument.defaultView;
  if (!win) return false;
  if (win.matchMedia?.("(forced-colors: active)").matches) return true;
  const border = win.getComputedStyle(view.dom).getPropertyValue(variable).trim();
  return border !== "" && border !== "transparent" && !/^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$/i.test(border);
}

/** How far a row of text reaches above and below its letters (rowMetrics.ts). */
export function rowAround(cell: HTMLElement): { above: number; below: number } {
  const style = cell.ownerDocument.defaultView?.getComputedStyle(cell);
  const read = (name: string): number => parseFloat(style?.getPropertyValue(name) ?? "") || 0;
  return { above: read("--mlrt-row-above"), below: read("--mlrt-row-below") };
}

/** Adds one ring per line box of `range`, as high as the row, positioned in its table's scroll container. */
export function collectCellRings(
  cell: HTMLElement,
  range: Range,
  rings: Map<HTMLElement, CellRing[]>,
  className?: string,
): void {
  const scroll = cell.closest<HTMLElement>(".mlrt-table-scroll");
  if (!scroll || cell.closest(`.${TABLE_HIDDEN_ROW_CLASS}`)) return;
  const origin = scroll.getBoundingClientRect(), { above, below } = rowAround(cell), travel = cellTravel(cell);
  let list = rings.get(scroll);
  if (!list) {
    list = [];
    rings.set(scroll, list);
  }
  for (const rect of Array.from(range.getClientRects())) {
    if (rect.width <= 0 || rect.height <= 0) continue;
    list.push({
      left: rect.left - travel.x - origin.left + scroll.scrollLeft,
      top: rect.top - travel.y - above - origin.top + scroll.scrollTop,
      width: rect.width,
      height: rect.height + above + below,
      className,
    });
  }
}

/** Writes one feature's ring layers, touching the DOM only where a ring moved. */
export function syncCellRings(
  view: EditorView,
  rings: Map<HTMLElement, CellRing[]>,
  layerClass: string,
  ringClass: string,
): void {
  for (const layer of Array.from(view.contentDOM.querySelectorAll<HTMLElement>(`.${layerClass}`))) {
    const scroll = layer.parentElement;
    if (!scroll || !rings.get(scroll)?.length) layer.remove();
  }
  rings.forEach((list, scroll) => {
    if (list.length === 0) return;
    const signature = list
      .map(ring => `${ring.left.toFixed(2)},${ring.top.toFixed(2)},${ring.width.toFixed(2)},${ring.height.toFixed(2)},${ring.className ?? ringClass}`)
      .join(";");
    let layer = scroll.querySelector<HTMLElement>(`:scope > .${layerClass}`);
    if (layer?.dataset.signature === signature) return;
    if (!layer) {
      layer = scroll.ownerDocument.createElement("div");
      layer.className = `${CELL_RING_LAYER_CLASS} ${layerClass}`;
      layer.setAttribute("aria-hidden", "true");
      scroll.append(layer);
    }
    const host = layer;
    while (host.childElementCount > list.length) host.lastElementChild?.remove();
    list.forEach((ring, index) => {
      let box = host.children[index] as HTMLElement | undefined;
      if (!box) {
        box = scroll.ownerDocument.createElement("div");
        host.append(box);
      }
      const className = ring.className ?? ringClass;
      if (box.className !== className) box.className = className;
      box.style.left = `${ring.left}px`;
      box.style.top = `${ring.top}px`;
      box.style.width = `${ring.width}px`;
      box.style.height = `${ring.height}px`;
    });
    host.dataset.signature = signature;
  });
}

/**
 * Whether a mutation can change what cell highlights should show: text or
 * structure inside a table widget, or a column width. A ring layer's own
 * writes are not such a change, whichever feature made them.
 */
export function affectsCellHighlights(record: MutationRecord): boolean {
  const target = record.target instanceof Element ? record.target : record.target.parentElement;
  if (!target || target.closest(`.${CELL_RING_LAYER_CLASS}`)) return false;
  if (record.type === "attributes") return target.classList.contains("mlrt-table-sized-col");
  if (!target.closest(".mlrt-table-cell, .mlrt-table-widget")) return false;
  if (record.type !== "childList") return true;
  const nodes = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
  return nodes.some(node => !(node instanceof Element && node.classList.contains(CELL_RING_LAYER_CLASS)));
}
