import {
  Compartment,
  EditorState,
  Extension,
  Facet,
  Range,
} from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  layer,
  LayerMarker,
  ViewPlugin,
  ViewUpdate,
} from "@codemirror/view";
import { getParsedTables } from "../shared/tableModel";
import { markdownPresentationField } from "./markdown/markdownPresentation";
import {
  SELECTION_CORNER_RADIUS_PX,
  SelectionPiece,
  SelectionRow,
  selectionPieces,
  snapToDevicePixel,
  styleSelectionRows,
} from "./selectionGeometry";
import {
  caretX,
  createMeasureContext,
  extentsByRow,
  lineElementAt,
  MeasureContext,
  piecesToMarkers,
  rowIndexAt,
  visualRows,
  whitespaceRects,
} from "./selectionMeasure";

/**
 * Prose selection painting, modeled on VS Code's editor
 * (`SelectionsOverlay` and `editor.renderWhitespace: "selection"`).
 *
 * - Each selection is painted in a layer behind the text as one piece per
 *   visual row. Every piece spans its row's full line box and its edges are
 *   snapped to device pixels, so rows meet without seams.
 * - A row ends at its last selected character; when the selection continues
 *   past the end of the line, the line break is shown as one character width,
 *   so an empty line in a selection reads as a one-character box.
 * - Corners follow VS Code: exposed corners are rounded, aligned corners are
 *   square, and inward steps get concave fillets.
 * - A row selected from its start begins at the page's text edge (including
 *   indented, bulleted, and quoted rows), matching how VS Code paints the
 *   leading whitespace of those lines.
 * - Focused selections use `editor.selectionBackground`; when the editor
 *   loses focus they use `editor.inactiveSelectionBackground`.
 * - Inline-code chrome under the selection is dropped so selected text reads
 *   as one surface, and selected whitespace shows VS Code's faint dots when
 *   `editor.renderWhitespace` allows it.
 *
 * Rendered tables own their selection presentation and are skipped here.
 */
export function createDocumentSelectionDecorations(showWhitespace = true, rounded = true): Extension {
  return [
    selectionWhitespaceCompartment.of(selectionWhitespaceFacet.of(showWhitespace)),
    roundedSelectionCompartment.of(roundedSelectionFacet.of(rounded)),
    selectionTextDecorations,
    proseSelectionLayer,
    selectedWhitespaceLayer,
  ];
}

export const roundedSelectionCompartment = new Compartment();
export const roundedSelectionFacet = Facet.define<boolean, boolean>({ combine: values => values.at(-1) ?? true });

export const selectionWhitespaceCompartment = new Compartment();
export const selectionWhitespaceFacet = Facet.define<boolean, boolean>({
  combine: (values) => values.at(-1) ?? true,
});

export interface SelectedLineSegment {
  /** Selected part of the line (document offsets; equal when empty). */
  from: number;
  to: number;
  lineFrom: number;
  lineTo: number;
  /** The selection includes the start of this line. */
  fromLineStart: boolean;
  /** The selection continues past this line's break. */
  continues: boolean;
}

/**
 * Pure: the per-line pieces of one selection range, like VS Code's
 * `linesVisibleRangesForRange(range, includeNewLines)`. Every line from the
 * range start to its end is listed, including a final line that the range
 * only touches at its start (a zero-width piece that still shapes its
 * neighbor's corners). Rendered table source is skipped.
 */
export function selectedLineSegments(
  state: EditorState,
  range: { from: number; to: number },
  viewport: { from: number; to: number } = { from: 0, to: state.doc.length },
): SelectedLineSegment[] {
  if (range.from >= range.to || range.to < viewport.from || range.from > viewport.to) return [];
  const tables = getParsedTables(state.doc).filter((table) => range.from <= table.to && range.to >= table.from);
  const segments: SelectedLineSegment[] = [];
  for (let line = state.doc.lineAt(Math.max(range.from, viewport.from)); ; line = state.doc.line(line.number + 1)) {
    if (!tables.some((table) => line.from >= table.from && line.to <= table.to)) {
      segments.push({
        from: Math.max(range.from, line.from),
        to: Math.min(range.to, line.to),
        lineFrom: line.from,
        lineTo: line.to,
        fromLineStart: range.from <= line.from,
        continues: range.to > line.to,
      });
    }
    if (line.to >= Math.min(range.to, viewport.to) || line.number >= state.doc.lines) break;
  }
  return segments;
}

interface MeasuredRow extends SelectionRow {
  empty: boolean;
}

const proseSelectionLayer = layer({
  above: false,
  class: "mlrt-prose-selection-layer",
  update: (update) =>
    update.selectionSet || update.docChanged || update.viewportChanged || update.geometryChanged ||
    update.startState.facet(roundedSelectionFacet) !== update.state.facet(roundedSelectionFacet),
  markers: (view) => measureSelection(view),
});

function isHighContrast(view: EditorView): boolean {
  return view.dom.ownerDocument.body.matches(".vscode-high-contrast, .vscode-high-contrast-light");
}

function measureSelection(view: EditorView): LayerMarker[] {
  const ranges = view.state.selection.ranges.filter((range) => !range.empty);
  if (ranges.length === 0) return [];
  const context = createMeasureContext(view);
  const rounded = view.state.facet(roundedSelectionFacet) &&
    !isHighContrast(view) &&
    !view.dom.ownerDocument.defaultView?.matchMedia('(forced-colors: active)').matches;
  const markers: LayerMarker[] = [];
  for (const range of ranges) {
    const rows = measureRows(context, selectedLineSegments(view.state, range, view.viewport));
    const hasGaps = rows.some((row, index) => index > 0 && row.top === rows[index - 1].top);
    const pieces = selectionPieces(styleSelectionRows(rows, context.charWidth / 4), rounded && !hasGaps);
    markers.push(...piecesToMarkers(context, pieces, (piece) => pieceClass(piece, rows), SELECTION_CORNER_RADIUS_PX));
  }
  return markers;
}

/**
 * The dots and arrows VS Code draws on selected spaces and tabs
 * (`WhitespaceOverlay`), by the width of a space and at whole pixels from the
 * edge of the page. They have a layer of their own: a mark around each space
 * would cut the text into pieces, and its letters would move when it is
 * selected.
 */
const selectedWhitespaceLayer = layer({
  above: true,
  class: "mlrt-selection-whitespace-layer",
  update: (update) =>
    update.selectionSet || update.docChanged || update.viewportChanged || update.geometryChanged ||
    update.startState.facet(selectionWhitespaceFacet) !== update.state.facet(selectionWhitespaceFacet),
  markers: (view) => measureWhitespace(view),
});

function measureWhitespace(view: EditorView): LayerMarker[] {
  const ranges = view.state.selection.ranges.filter((range) => !range.empty);
  if (ranges.length === 0 || !view.state.facet(selectionWhitespaceFacet)) return [];
  const context = createMeasureContext(view), shapes: string[] = [];
  let top: number | undefined;
  for (const range of ranges) {
    for (const segment of selectedLineSegments(view.state, range, view.viewport)) {
      for (const { rect, tab } of whitespaceRects(view, segment.from, segment.to)) {
        top ??= rect.top;
        const left = Math.round(rect.left - context.pageLeft), center = rect.top + rect.height / 2 - top;
        shapes.push(tab ? arrowPath(left, center, context.charWidth) : dotPath(left + rect.width / 2, center, rect.width / 7));
      }
    }
  }
  return top === undefined ? [] : [new WhitespaceMarker(context.pageLeft - context.base.left, top - context.base.top, shapes.join(""))];
}

function dotPath(x: number, y: number, radius: number): string {
  const size = radius.toFixed(2), across = (radius * 2).toFixed(2);
  return `M${(x - radius).toFixed(2)} ${y.toFixed(2)}a${size} ${size} 0 1 0 ${across} 0a${size} ${size} 0 1 0 -${across} 0Z`;
}

/** Right-pointing, in parts of the width of a space. */
const ARROW = [[0, 0.0714], [0.8, 0.0714], [0.64, 0.2314], [0.72, 0.3114], [1, 0.0314], [1, -0.0314], [0.72, -0.3114], [0.64, -0.2314], [0.8, -0.0714], [0, -0.0714]];

function arrowPath(left: number, y: number, width: number): string {
  return `M${ARROW.map(([across, down]) => `${(left + across * width).toFixed(2)} ${(y + down * width).toFixed(2)}`).join("L")}Z`;
}

class WhitespaceMarker implements LayerMarker {
  public constructor(private readonly left: number, private readonly top: number, private readonly path: string) {}

  public draw(): HTMLElement {
    const box = document.createElement("div"), namespace = "http://www.w3.org/2000/svg";
    box.appendChild(document.createElementNS(namespace, "svg")).appendChild(document.createElementNS(namespace, "path"));
    this.adjust(box);
    return box;
  }

  public update(box: HTMLElement): boolean {
    this.adjust(box);
    return true;
  }

  public eq(other: LayerMarker): boolean {
    return other instanceof WhitespaceMarker && other.left === this.left && other.top === this.top && other.path === this.path;
  }

  private adjust(box: HTMLElement): void {
    box.style.left = `${this.left}px`;
    box.style.top = `${this.top}px`;
    box.querySelector("path")!.setAttribute("d", this.path);
  }
}

function pieceClass(piece: SelectionPiece, rows: readonly MeasuredRow[]): string {
  if (piece.role === "fillet") {
    return "mlrt-selection-fillet mlrt-selection-fill";
  }
  const empty = rows.some((row) => row.empty && row.top === piece.top && row.left === piece.left);
  return `mlrt-prose-selection mlrt-prose-selection-rect mlrt-selection-fill${empty ? " mlrt-prose-selection-empty-line" : ""}`;
}

/** Visible client-space rows for one range, top to bottom, device-snapped. */
function measureRows(context: MeasureContext, segments: readonly SelectedLineSegment[]): MeasuredRow[] {
  const { view } = context;
  const snap = (value: number): number => snapToDevicePixel(value, context.devicePixelRatio);
  const rows: MeasuredRow[] = [];
  for (const segment of segments) {
    if (segment.lineTo < view.viewport.from || segment.lineFrom > view.viewport.to) continue;
    const lineElement = lineElementAt(view, segment.lineFrom);
    if (!lineElement) continue;
    // Collapsed source positions can map to the preceding visible line.
    if (view.posAtDOM(lineElement) !== segment.lineFrom) continue;
    const lineRect = lineElement.getBoundingClientRect();
    if (lineRect.height <= 0) continue;
    const visual = visualRows(view, lineElement, lineRect);
    const lineRows: Array<{ row: number; left: number; right: number }> = [];
    const extents = extentsByRow(view, segment.from, segment.to, visual);
    if (extents.size > 0) {
      const firstRow = Math.min(...extents.keys());
      for (const [row, spans] of [...extents.entries()].sort((left, right) => left[0] - right[0])) {
        const fromRowStart = segment.fromLineStart || row > firstRow;
        // In LTR text a logical selection is contiguous, including inline
        // padding/hidden syntax. Bidi selections can have unselected islands.
        const bidi = view.bidiSpans(view.state.doc.lineAt(segment.lineFrom)).length > 1;
        const extents = bidi ? spans : [{ left: spans[0].left, right: spans.at(-1)!.right }];
        for (const [index, extent] of extents.entries()) {
          lineRows.push({ row, left: fromRowStart && index === 0 ? Math.min(context.pageLeft, extent.left) : extent.left, right: extent.right });
        }
      }
    } else if (segment.fromLineStart) {
      // Empty line, a selection that ends at this line's start, or text that
      // is entirely hidden: a zero-width piece at the line's start.
      lineRows.push({ row: 0, left: context.pageLeft, right: context.pageLeft });
    } else {
      const caret = caretX(view, segment.from, segment.from === segment.lineTo ? -1 : 1);
      if (!caret) continue;
      lineRows.push({ row: Math.max(0, rowIndexAt(visual, caret.y)), left: caret.x, right: caret.x });
    }
    if (segment.continues) {
      // VS Code shows a selected line break as one character width.
      lineRows[lineRows.length - 1].right += context.charWidth;
    }
    const empty = segment.lineFrom === segment.lineTo;
    for (const row of lineRows) {
      // Like VS Code, whose ranges start at, and are wide, a whole number of CSS pixels.
      const left = context.pageLeft + Math.round(row.left - context.pageLeft);
      rows.push({
        left: snap(left),
        right: snap(left + Math.max(0, Math.round(row.right - row.left))),
        top: snap(visual[row.row].top),
        bottom: snap(visual[row.row].bottom),
        empty,
      });
    }
  }
  return rows;
}

const selectedText = Decoration.mark({ class: "mlrt-selection-text" });
const selectedInlineCode = Decoration.mark({ class: "mlrt-selection-inline-code" });

/**
 * Text-level selection decorations: inline-code chrome suppression and, in
 * the high contrast themes only, as in VS Code, the color of selected text.
 * Only visible text is decorated.
 */
const selectionTextDecorations = ViewPlugin.fromClass(
  class {
    public decorations: DecorationSet;
    private highContrast: boolean;

    public constructor(view: EditorView) {
      this.highContrast = isHighContrast(view);
      this.decorations = buildSelectionTextDecorations(view);
    }

    public update(update: ViewUpdate): void {
      const highContrast = isHighContrast(update.view), themeChanged = highContrast !== this.highContrast;
      this.highContrast = highContrast;
      if (
        themeChanged || update.selectionSet || update.docChanged || update.viewportChanged ||
        update.startState.field(markdownPresentationField, false) !== update.state.field(markdownPresentationField, false)
      ) {
        this.decorations = buildSelectionTextDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

function buildSelectionTextDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const ranges = state.selection.ranges.filter((range) => !range.empty);
  if (ranges.length === 0) return Decoration.none;
  const marks: Range<Decoration>[] = [];
  const inlineCode = state.field(markdownPresentationField, false)?.inlineCodeDecorations;
  const highContrast = isHighContrast(view);
  for (const range of ranges) {
    inlineCode?.between(range.from, range.to, (from, to) => {
      const start = Math.max(from, range.from), end = Math.min(to, range.to);
      if (start < end) marks.push(selectedInlineCode.range(start, end));
    });
    if (!highContrast) continue;
    for (const visible of view.visibleRanges) {
      const from = Math.max(range.from, visible.from), to = Math.min(range.to, visible.to);
      if (from >= to) continue;
      marks.push(selectedText.range(from, to));
    }
  }
  return Decoration.set(marks, true);
}
