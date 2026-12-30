import { EditorView } from "@codemirror/view";
import { MarkdownSourceLink } from "../../shared/markdownLinkValidation";
import { followCellLink, linkInCell, linkLeadsSomewhere } from "../markdown/markdownLinks";
import { CELL_LINK_CLASS } from "../markdown/markdownWikiLinkStatus";
import { getDocumentSelectionProjection } from "../documentSelectionState";
import { tableEditorScope } from "../editorScope";
import { TableCellPlace } from "../../shared/tableCellLinks";
import { findCell, getCellSelectionOffsets, readCellDisplayValue } from "./cellSelection";
import { addressFromCell, getTableRangeSelection } from "./tableRangeSelection";
import { cellLinkRange } from "./tableCellPresentation";
import { getTableWidgetTable, TABLE_WIDGET_SELECTOR } from "./tableWidgetState";

/**
 * Links in table cells at rest. A plain click follows one, as in the text; a
 * click beside it edits the cell, a drag that starts on it selects cells, and
 * with Cmd or Ctrl a click selects cells wherever it lands.
 */

const HOVER_CLASS = "mlrt-markdown-link-actionable-hover";
/** A press that moves further than this is a drag. */
const CLICK_DISTANCE = 3;

interface CellLink { readonly element: HTMLElement; readonly link: MarkdownSourceLink; readonly cell: TableCellPlace }

function placeOf(cell: HTMLElement): TableCellPlace | null {
  const wrapper = cell.closest<HTMLElement>(TABLE_WIDGET_SELECTOR), table = wrapper && getTableWidgetTable(wrapper), address = addressFromCell(cell);
  return table && address ? { table: table.from, row: address.row, column: address.column } : null;
}

/** Follows the link at the caret of the cell that has the focus. False when there is none. */
export function followLinkAtCellCaret(view: EditorView, cell: HTMLElement): boolean {
  const selection = getCellSelectionOffsets(cell), place = placeOf(cell);
  if (!place || !selection || selection.anchor !== selection.head || cell.dataset.composing === "true") return false;
  const link = linkInCell(view, readCellDisplayValue(cell), selection.head);
  if (!link) return false;
  followCellLink(view, link, place, "command");
  return true;
}

/** Whether something is selected, which a click takes away before links can be followed. */
function hasSelection(wrapper: HTMLElement, view: EditorView): boolean {
  const { ranges, main } = view.state.selection, projection = getDocumentSelectionProjection(view.dom, main);
  if (ranges.length !== 1 || !main.empty || (projection && projection.anchor !== projection.head) || getTableRangeSelection(tableEditorScope(wrapper))) return true;
  const native = wrapper.ownerDocument.defaultView?.getSelection();
  return !!native && !native.isCollapsed && wrapper.contains(native.anchorNode);
}

export function bindTableCellLinks(wrapper: HTMLElement, view: EditorView): () => void {
  const doc = wrapper.ownerDocument;
  let hovered: HTMLElement | null = null;
  let pressed: { readonly id: number; readonly x: number; readonly y: number; readonly text: unknown; readonly at: CellLink } | null = null;

  const linkUnder = (event: PointerEvent): CellLink | null => {
    const element = event.target instanceof Element ? event.target.closest<HTMLElement>(`.${CELL_LINK_CLASS}`) : null;
    if (!element || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.getModifierState("AltGraph")) return null;
    const cell = findCell(element), range = cellLinkRange(element);
    if (!cell || !range || cell.dataset.markdownPreview !== "true" || wrapper.querySelector('[data-composing="true"]') || hasSelection(wrapper, view)) return null;
    const place = placeOf(cell), link = place && linkInCell(view, readCellDisplayValue(cell), range.from);
    return place && link && link.from === range.from && link.to === range.to && linkLeadsSomewhere(view, link) ? { element, link, cell: place } : null;
  };
  const hover = (element: HTMLElement | null): void => {
    if (hovered === element) return;
    hovered?.classList.remove(HOVER_CLASS);
    hovered = element;
    hovered?.classList.add(HOVER_CLASS);
  };
  const release = (): void => {
    pressed = null;
    doc.removeEventListener("pointermove", onDrag, true);
    doc.removeEventListener("pointerup", onUp, true);
    doc.removeEventListener("pointercancel", release, true);
  };
  const moved = (event: PointerEvent): boolean => !pressed || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > CLICK_DISTANCE;
  const onDrag = (event: PointerEvent): void => { if (event.pointerId === pressed?.id && moved(event)) { release(); hover(null); } };
  const onUp = (event: PointerEvent): void => {
    if (event.pointerId !== pressed?.id) return;
    const { at, text } = pressed, still = !moved(event) && event.button === 0 && view.state.doc === text ? linkUnder(event) : null;
    release();
    if (still?.element !== at.element) return;
    hover(null);
    followCellLink(view, still.link, still.cell, "pointer");
  };
  const onDown = (event: PointerEvent): void => {
    release();
    const at = event.button === 0 && event.isPrimary ? linkUnder(event) : null;
    if (!at) return;
    pressed = { id: event.pointerId, x: event.clientX, y: event.clientY, text: view.state.doc, at };
    doc.addEventListener("pointermove", onDrag, true);
    doc.addEventListener("pointerup", onUp, true);
    doc.addEventListener("pointercancel", release, true);
  };
  // The cell is not edited, so it takes no focus. The table still sees the press and can select cells from it.
  const onMouseDown = (event: MouseEvent): void => { if (pressed) event.preventDefault(); };
  const onMove = (event: PointerEvent): void => hover(event.buttons === 0 || pressed ? linkUnder(event)?.element ?? null : null);
  const onLeave = (): void => hover(null);
  wrapper.addEventListener("pointerdown", onDown, true);
  wrapper.addEventListener("mousedown", onMouseDown, true);
  wrapper.addEventListener("pointermove", onMove);
  wrapper.addEventListener("pointerleave", onLeave);
  return () => {
    release();
    wrapper.removeEventListener("pointerdown", onDown, true);
    wrapper.removeEventListener("mousedown", onMouseDown, true);
    wrapper.removeEventListener("pointermove", onMove);
    wrapper.removeEventListener("pointerleave", onLeave);
  };
}
