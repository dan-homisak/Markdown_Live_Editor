import type { Extension } from "@codemirror/state";
import { EditorView, layer, LayerMarker } from "@codemirror/view";
import type { CaretLineOptions } from "../../shared/comparison";
import { RowPart } from "./rowEnds";

/**
 * The line with the caret, as the stock editor marks it: a fill behind all its rows and a frame around the one the caret is
 * in, below every other color. Nothing is marked while text is selected. Where it shows, and in which colors, is up to the
 * classes and properties `styleCaretLine` sets on the comparison.
 */
export function createCaretLine(): Extension {
  return layer({
    above: false,
    class: "mlrt-diff-caret-line",
    update: update => update.docChanged || update.selectionSet || update.viewportChanged || update.geometryChanged || update.transactions.length > 0,
    markers: view => Array.from(caretRows(view)),
  });
}

function* caretRows(view: EditorView): Iterable<LayerMarker> {
  const { scrollDOM, contentDOM, state: { selection: { ranges } } } = view;
  // Old lines above the new ones are not the text the caret is in.
  if (ranges.some(range => !range.empty) || view.dom.closest(".mlrt-diff-inline .mlrt-diff-original")) return;
  const origin = scrollDOM.getBoundingClientRect(), edge = contentDOM.getBoundingClientRect().right;
  for (const { head, assoc } of ranges) {
    if (head < view.viewport.from || head > view.viewport.to) continue;
    const { node } = view.domAtPos(head), line = (node instanceof Element ? node : node.parentElement)?.closest(".cm-line"), caret = view.coordsAtPos(head, assoc || 1);
    if (!line || !caret) continue;
    const { left, top, height } = line.getBoundingClientRect(), rows = Math.max(1, Math.round(height / view.defaultLineHeight)), row = height / rows;
    const at = Math.min(rows - 1, Math.max(0, Math.floor(((caret.top + caret.bottom) / 2 - top) / row)));
    for (let index = 0; index < rows; index++) yield new RowPart(index === at ? "mlrt-diff-caret-row mlrt-diff-caret-frame" : "mlrt-diff-caret-row",
      { left: left - origin.left + scrollDOM.scrollLeft, top: top + index * row - origin.top + scrollDOM.scrollTop, width: Math.max(0, edge - left), height: row });
  }
}

/** Says where the line with the caret is marked. A theme with a fill of its own has no frame, unless it names a color for one as well. */
export function styleCaretLine(root: HTMLElement, { text, numbers, focusedOnly, ruler, rulerBorder }: CaretLineOptions): void {
  root.classList.toggle("mlrt-diff-caret-text", text);
  root.classList.toggle("mlrt-diff-caret-numbers", numbers);
  root.classList.toggle("mlrt-diff-caret-focused", focusedOnly);
  root.classList.toggle("mlrt-diff-caret-ruler", ruler);
  root.classList.toggle("mlrt-diff-ruler-border", rulerBorder);
  const { classList } = root.ownerDocument.body, style = getComputedStyle(root);
  const read = (name: string): string => style.getPropertyValue(`--vscode-editor-${name}`).trim().toLowerCase();
  const fill = read("lineHighlightBackground"), border = read("lineHighlightBorder");
  const isFilled = fill !== "" && !/^(?:transparent|#[0-9a-f]{3}0|#[0-9a-f]{6}00|rgba?\(.*[,/]\s*0(?:\.0+)?%?\s*\))$/u.test(fill);
  // A page gets the color of the frame also when it is only the default, which the stock editor leaves out beside a fill.
  const isDefault = !classList.contains("vscode-high-contrast") && border === (classList.contains("vscode-light") ? "#eeeeee" : "#282828");
  root.classList.toggle("mlrt-diff-caret-framed", border !== "" && !(isFilled && isDefault));
}
