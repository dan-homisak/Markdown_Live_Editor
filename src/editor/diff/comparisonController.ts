import { EditorSelection, StateField } from "@codemirror/state";
import { EditorView, ViewUpdate } from "@codemirror/view";
import { ComparisonCommandMessage, comparisonFingerprint, ComparisonState } from "../../shared/comparison";
import { alignedLines, DocumentDiff } from "../../shared/diffModel";
import { alignSides, changedOriginalLine, measuredLines, sameFillers, toFillers } from "./alignment";
import { ComparisonSide, ComparisonValue, Filler, setComparisonDiff, setComparisonFillers } from "./comparisonField";
import { changeFrom, overviewMarks } from "./comparisonNavigation";
import { ComparisonPanes } from "./comparisonPanes";
import { syncTableRowColors } from "./tableRowColors";

interface Side { view: EditorView; field: StateField<ComparisonValue> }

/** Measuring a filler can move a line by a rounding step. It must not go back and forth for ever. */
const MAXIMUM_ALIGNMENTS_IN_A_ROW = 12;

/** Keeps the two editors of a comparison level, colored and scrolled together. */
export class ComparisonController {
  private readonly sides: Record<ComparisonSide, Side>;
  /** The diff on show and the pairs of lines it puts level; null while the text is newer than it. */
  private shown: { diff: DocumentDiff; pairs: [number, number][] } | null = null;
  private waiting: ComparisonState | null = null;
  private latest: ComparisonState | null = null;
  private alignmentQueued = false;
  private alignmentsInARow = 0;
  /** Where the last command went, as long as the caret is still where it was put. */
  private visited: { index: number; head: number } | null = null;
  private readonly scrolledTo = new Map<EditorView, number>();
  private readonly viewport: HTMLElement;
  private readonly marks: Record<ComparisonSide, HTMLElement>;

  public constructor(private readonly panes: ComparisonPanes, original: Side, modified: Side,
    private readonly setOriginalText: (text: string) => void) {
    this.sides = { original, modified };
    const child = (className: string): HTMLElement => {
      const element = panes.overview.ownerDocument.createElement("div");
      element.className = className;
      panes.overview.append(element);
      return element;
    };
    this.marks = { original: child("mlrt-diff-marks mlrt-diff-marks-original"), modified: child("mlrt-diff-marks mlrt-diff-marks-modified") };
    this.viewport = child("mlrt-diff-viewport");
    for (const { view } of [original, modified]) {
      view.scrollDOM.addEventListener("scroll", () => this.followScroll(view), { passive: true });
    }
    panes.root.addEventListener("wheel", event => this.scrollBoth(event), { passive: false });
    panes.overview.addEventListener("pointerdown", event => this.dragViewport(event));
    panes.onLayout(() => {
      this.alignmentsInARow = 0;
      original.view.requestMeasure();
      modified.view.requestMeasure();
      this.queueAlignment();
    });
  }

  public apply(state: ComparisonState): void {
    if (state.originalText !== undefined) this.setOriginalText(state.originalText);
    this.latest = state;
    this.waiting = state;
    this.showWaiting();
  }

  /** The original editor started over, so what it showed has to be shown again. */
  public reapply(): void {
    if (this.latest && !this.waiting) this.waiting = this.latest;
    this.showWaiting();
  }

  /** Called with every update of either editor. */
  public update(side: ComparisonSide, update: ViewUpdate): void {
    if (update.docChanged) {
      this.shown = null;
      this.visited = null;
      if (this.waiting) queueMicrotask(() => this.showWaiting());
    }
    if (update.selectionSet && side === "modified" && this.visited?.head !== update.state.selection.main.head) this.visited = null;
    if (update.docChanged || update.selectionSet || update.focusChanged) this.alignmentsInARow = 0;
    if (update.docChanged || update.viewportChanged || update.geometryChanged) syncTableRowColors(update.view, this.sides[side].field);
    if (update.geometryChanged || update.docChanged) this.queueAlignment();
  }

  public run(command: ComparisonCommandMessage["command"]): void {
    const { view, field } = this.sides.modified, { blocks } = view.state.field(field);
    const head = view.state.selection.main.head;
    const index = this.visited?.head === head && blocks.length > 0
      ? (this.visited.index + (command === "nextChange" ? 1 : blocks.length - 1)) % blocks.length
      : changeFrom(blocks.map(block => view.state.doc.lineAt(block.from).number), view.state.doc.lineAt(head).number,
        view.state.doc.lines, command === "nextChange" ? "next" : "previous");
    if (index !== null) this.goTo(index);
  }

  public revealFirstChange(): void {
    if (this.sides.modified.view.state.field(this.sides.modified.field).blocks.length > 0) this.goTo(0);
  }

  private goTo(index: number): void {
    const { view, field } = this.sides.modified, block = view.state.field(field).blocks[index];
    view.dispatch({
      selection: EditorSelection.cursor(block.from),
      effects: EditorView.scrollIntoView(EditorSelection.range(block.from, block.to), { y: "center" }),
    });
    // A caret does not stay in a rendered table. The table's guard moves it in a microtask.
    queueMicrotask(() => queueMicrotask(() => { this.visited = { index, head: view.state.selection.main.head }; }));
  }

  private showWaiting(): void {
    const { waiting } = this, { original, modified } = this.sides;
    if (!waiting) return;
    const text = modified.view.state.doc.toString();
    if (comparisonFingerprint(text) !== waiting.modifiedText) return;
    this.waiting = null;
    const effects = setComparisonDiff.of({ diff: waiting.diff, indicators: waiting.options.indicators });
    original.view.dispatch({ effects });
    modified.view.dispatch({ effects });
    this.shown = { diff: waiting.diff, pairs: alignedLines(original.view.state.doc.toString(), text, waiting.diff) };
    this.alignmentsInARow = 0;
    syncTableRowColors(original.view, original.field);
    syncTableRowColors(modified.view, modified.field);
    this.align();
  }

  /** After the measuring that is under way, and still before the next paint. */
  private queueAlignment(): void {
    if (this.alignmentQueued) return;
    this.alignmentQueued = true;
    queueMicrotask(() => {
      this.alignmentQueued = false;
      this.align();
    });
  }

  private align(): void {
    const { original, modified } = this.sides, { shown } = this;
    if (!shown) return;
    if (this.alignmentsInARow < MAXIMUM_ALIGNMENTS_IN_A_ROW) {
      const fillers = (side: Side): readonly Filler[] => side.view.state.field(side.field).fillers;
      const spaces = alignSides(shown.pairs, [original.view.state.doc.lines + 1, modified.view.state.doc.lines + 1],
        changedOriginalLine(shown.diff.blocks), measuredLines(original.view, fillers(original)), measuredLines(modified.view, fillers(modified)));
      let moved = false;
      for (const [side, space] of [[original, spaces.original], [modified, spaces.modified]] as const) {
        const next = toFillers(side.view, space);
        if (sameFillers(next, fillers(side))) continue;
        side.view.dispatch({ effects: setComparisonFillers.of(next) });
        moved = true;
      }
      this.alignmentsInARow = moved ? this.alignmentsInARow + 1 : 0;
    }
    this.followScroll(modified.view, true);
    this.paintOverview();
  }

  private followScroll(source: EditorView, force = false): void {
    const { scrollTop } = source.scrollDOM;
    // Setting a position reports a scroll as well. That one has nothing to pass on.
    if (!force && this.scrolledTo.get(source) === scrollTop) return;
    this.scrollTo(scrollTop, source);
  }

  private scrollTo(top: number, source?: EditorView): void {
    for (const { view } of Object.values(this.sides)) {
      const scroller = view.scrollDOM;
      if (view !== source && scroller.scrollTop !== top) scroller.scrollTop = top;
      this.scrolledTo.set(view, scroller.scrollTop);
    }
    this.paintViewport();
  }

  /** Both sides move in the same frame. Following scroll events alone, one would trail the other. */
  private scrollBoth(event: WheelEvent): void {
    if (event.defaultPrevented || event.ctrlKey || event.shiftKey || event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    const { root } = this.panes;
    for (let element = event.target instanceof Element ? event.target : null; element && element !== root; element = element.parentElement) {
      if (element.classList.contains("cm-scroller")) break;
      // A list or a source box with its own scrollbar goes first, as anywhere else.
      if (element.scrollHeight > element.clientHeight + 1 && /auto|scroll/u.test(getComputedStyle(element).overflowY)) return;
    }
    const { view } = this.sides.modified, { scrollDOM } = view;
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? view.defaultLineHeight
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? scrollDOM.clientHeight : 1;
    const limit = Math.max(0, scrollDOM.scrollHeight - scrollDOM.clientHeight);
    const top = Math.min(limit, Math.max(0, scrollDOM.scrollTop + event.deltaY * unit));
    event.preventDefault();
    if (top !== scrollDOM.scrollTop) this.scrollTo(top);
  }

  private paintOverview(): void {
    const { overview } = this.panes, height = overview.clientHeight;
    for (const name of ["original", "modified"] as const) {
      const { view, field } = this.sides[name];
      const scale = height / Math.max(1, view.scrollDOM.scrollHeight);
      const spans = view.state.field(field).blocks.filter(block => !block.empty)
        .map(block => ({ top: view.lineBlockAt(block.from).top, bottom: view.lineBlockAt(block.to).bottom }));
      this.marks[name].replaceChildren(...overviewMarks(spans, scale, height).map(mark => {
        const element = overview.ownerDocument.createElement("div");
        element.style.top = `${mark.top}px`;
        element.style.height = `${mark.height}px`;
        return element;
      }));
    }
    this.paintViewport();
  }

  private paintViewport(): void {
    const { scrollDOM } = this.sides.modified.view, height = this.panes.overview.clientHeight;
    const scale = height / Math.max(1, scrollDOM.scrollHeight);
    this.viewport.hidden = scrollDOM.scrollHeight <= scrollDOM.clientHeight;
    this.viewport.style.top = `${scrollDOM.scrollTop * scale}px`;
    this.viewport.style.height = `${scrollDOM.clientHeight * scale}px`;
  }

  /** Works as the scrollbar beside it: a press elsewhere goes there first. */
  private dragViewport(event: PointerEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    const { overview } = this.panes, { scrollDOM } = this.sides.modified.view;
    const box = overview.getBoundingClientRect(), scale = scrollDOM.scrollHeight / Math.max(1, box.height);
    const at = (event.clientY - box.top) * scale;
    if (at < scrollDOM.scrollTop || at > scrollDOM.scrollTop + scrollDOM.clientHeight) this.scrollTo(at - scrollDOM.clientHeight / 2);
    const start = scrollDOM.scrollTop, from = event.clientY;
    overview.setPointerCapture(event.pointerId);
    overview.classList.add("mlrt-diff-overview-active");
    const move = (next: PointerEvent): void => this.scrollTo(start + (next.clientY - from) * scale);
    const end = (): void => {
      overview.classList.remove("mlrt-diff-overview-active");
      overview.removeEventListener("pointermove", move);
      overview.removeEventListener("lostpointercapture", end);
    };
    overview.addEventListener("pointermove", move);
    overview.addEventListener("lostpointercapture", end);
  }
}
