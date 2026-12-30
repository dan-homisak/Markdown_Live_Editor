import { Extension } from "@codemirror/state";
import { EditorView, layer, LayerMarker } from "@codemirror/view";

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A box over a part of a row. */
export class RowPart implements LayerMarker {
  public constructor(private readonly className: string, private readonly box: Box) {}

  public eq(other: LayerMarker): boolean {
    return other instanceof RowPart && other.className === this.className &&
      (["left", "top", "width", "height"] as const).every(key => other.box[key] === this.box[key]);
  }

  public draw(): HTMLElement {
    const element = document.createElement("div");
    this.place(element);
    return element;
  }

  public update(element: HTMLElement): boolean {
    this.place(element);
    return true;
  }

  private place(element: HTMLElement): void {
    element.className = this.className;
    for (const key of ["left", "top", "width", "height"] as const) element.style[key] = `${this.box[key]}px`;
  }
}

/**
 * What the stock diff draws for each row of a wrapped line. Where a line wraps is known only once it is drawn.
 *
 * A change that goes on in the next row is colored to the edge of the editor. Nothing but the end of a
 * row lies below this layer, so its color mixes with that of the line as it does behind the text. A
 * high-contrast theme draws frames instead of colors: around each row of a line, and of a change in it.
 */
export function createRowEnds(): Extension {
  return layer({
    above: true,
    class: "mlrt-diff-row-ends",
    update: update => update.docChanged || update.viewportChanged || update.geometryChanged || update.transactions.length > 0,
    markers: view => Array.from(rowParts(view)),
  });
}

function* rowParts(view: EditorView): Iterable<LayerMarker> {
  const { scrollDOM, contentDOM } = view, origin = scrollDOM.getBoundingClientRect(), edge = contentDOM.getBoundingClientRect().right;
  const part = (className: string, left: number, right: number, top: number, height: number): LayerMarker =>
    new RowPart(className, { left: left - origin.left + scrollDOM.scrollLeft, top: top - origin.top + scrollDOM.scrollTop, width: Math.max(0, right - left), height });
  const framed = view.dom.ownerDocument.body.matches(".vscode-high-contrast, .vscode-high-contrast-light");
  // Old lines above the new ones are colored, and framed, behind their text only.
  const textOnly = view.dom.closest(".mlrt-diff-inline .mlrt-diff-original") !== null;
  if (framed) for (const line of Array.from(contentDOM.querySelectorAll(".cm-line.mlrt-diff-line"))) {
    const { left, top, height } = line.getBoundingClientRect(), rows = Math.max(1, Math.round(height / view.defaultLineHeight));
    for (let row = 0; row < rows; row++) yield part("mlrt-diff-frame mlrt-diff-frame-open", left, edge, top + row * height / rows, height / rows);
  }
  // A changed line break has the rest of its row, in one frame with the changed text before it.
  const breaks = new Set(framed ? Array.from(contentDOM.querySelectorAll(".mlrt-diff-line-break"), element => element.getBoundingClientRect()) : []);
  for (const text of Array.from(contentDOM.querySelectorAll(".mlrt-diff-text"))) {
    const rows = Array.from(text.getClientRects());
    for (const [index, { left, right, top, height }] of rows.entries()) {
      const next = Array.from(breaks).find(box => Math.abs(box.left - right) < 1 && Math.abs(box.top - top) < 1);
      if (next) breaks.delete(next);
      const goesOn = !textOnly && index < rows.length - 1;
      if (framed) yield part(goesOn || next ? "mlrt-diff-frame mlrt-diff-frame-open" : "mlrt-diff-frame", left, goesOn || next ? edge : right, top, height);
      else if (goesOn) yield part("mlrt-diff-row-end", right, edge, top, height);
    }
  }
  for (const { left, top, height } of breaks) yield part("mlrt-diff-frame mlrt-diff-frame-open", left, edge, top, height);
  // The thin line at the left of the scrollbar. In this layer it lies above the text and below the bars of hidden lines, as in the stock editor.
  // Old lines above the new ones cover that of the modified side, so each has a piece of its own.
  for (const place of textOnly ? Array.from(contentDOM.querySelectorAll(".cm-line.mlrt-diff-line")) : [contentDOM]) {
    const { top, height } = place.getBoundingClientRect();
    yield part("mlrt-diff-scrollbar-line", edge - 14, edge, top, height);
  }
}
