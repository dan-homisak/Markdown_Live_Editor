import { Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";

/**
 * How a row of text stands around its letters, as custom properties of the editor.
 *
 * VS Code fills a highlight over the whole height of a row. The background of an inline element is
 * only as high as its font, so highlighted rows below each other would be striped. The font's height
 * is nothing CSS can calculate with, so it is measured on hidden text, once for the ordinary font and once
 * for the smaller one of inline code:
 *
 * - `--mlrt-row-above` and `--mlrt-row-below`: from the letters' box to the edges of the row, the
 *   padding a highlight needs. The padding of an inline element does not change the layout. The same for
 *   inline code, `--mlrt-code-row-above` and `--mlrt-code-row-below`.
 * - `--mlrt-row-height` and `--mlrt-row-baseline`: the row, and the baseline from its top. A
 *   highlight in a table cell has no box to pad. It is an underline as thick as the row.
 * - `--mlrt-pixel-ratio`: how many device pixels a CSS pixel has, for lines thinner than one.
 */
class RowMetrics {
  private readonly probe: HTMLElement;
  private readonly request: { read: () => Map<string, string>; write: (metrics: Map<string, string>) => void };
  private written = new Map<string, string>();

  public constructor(private readonly view: EditorView) {
    const { ownerDocument } = view.dom;
    this.probe = ownerDocument.createElement("div");
    this.probe.className = "mlrt-row-probe";
    this.probe.setAttribute("aria-hidden", "true");
    const text = ownerDocument.createElement("span"), code = ownerDocument.createElement("span"), codeText = ownerDocument.createElement("span");
    const baseline = ownerDocument.createElement("span");
    text.textContent = codeText.textContent = "x";
    code.className = "mlrt-markdown-inline-code";
    code.append(codeText);
    baseline.className = "mlrt-row-probe-baseline";
    this.probe.append(text, code, baseline);
    view.scrollDOM.append(this.probe);
    this.request = { read: () => this.measure(text, codeText, baseline), write: metrics => this.write(metrics) };
    view.requestMeasure(this.request);
    ownerDocument.defaultView?.addEventListener("resize", this.resized);
  }

  public update(update: ViewUpdate): void {
    if (update.geometryChanged) this.view.requestMeasure(this.request);
  }

  /** Also when the window moves to a display with other pixels, which changes no size in CSS pixels. */
  private readonly resized = (): void => { this.view.requestMeasure(this.request); };

  public destroy(): void {
    this.view.dom.ownerDocument.defaultView?.removeEventListener("resize", this.resized);
    this.probe.remove();
  }

  private measure(text: HTMLElement, code: HTMLElement, baseline: HTMLElement): Map<string, string> {
    const row = this.probe.getBoundingClientRect(), metrics = new Map<string, string>();
    if (row.height === 0) return metrics;
    const pixels = (value: number): string => `${Math.round(Math.max(0, value) * 1000) / 1000}px`;
    for (const [name, element] of [["row", text], ["code-row", code]] as const) {
      const box = element.getBoundingClientRect();
      metrics.set(`--mlrt-${name}-above`, pixels(box.top - row.top)).set(`--mlrt-${name}-below`, pixels(row.bottom - box.bottom));
    }
    metrics.set("--mlrt-row-height", pixels(row.height)).set("--mlrt-row-baseline", pixels(baseline.getBoundingClientRect().bottom - row.top));
    metrics.set("--mlrt-pixel-ratio", String(this.view.dom.ownerDocument.defaultView?.devicePixelRatio ?? 1));
    return metrics;
  }

  private write(metrics: Map<string, string>): void {
    for (const [name, value] of metrics) if (this.written.get(name) !== value) this.view.dom.style.setProperty(name, value);
    this.written = metrics;
  }
}

export function createRowMetrics(): Extension {
  return ViewPlugin.define(view => new RowMetrics(view));
}
