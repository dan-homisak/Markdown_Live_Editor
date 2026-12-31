import { syntaxTree } from "@codemirror/language";
import { ChangeDesc, EditorSelection, Extension, StateField } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { getDocumentSelectionProjection } from "../documentSelectionState";
import { focusedElementIn } from "../editorScope";
import { CaretLineOptions, ComparisonCommandMessage, comparisonFingerprint, ComparisonState } from "../../shared/comparison";
import { alignedLines, TextRange } from "../../shared/diffModel";
import { RevertEdit, Reverts } from "../../shared/diffRevert";
import type { TableDiff } from "../../shared/tableDiff";
import { cellSourceOffset, getParsedTables, ParsedTable } from "../../shared/tableModel";
import { allowTableSourceChange, tableEditIntent } from "../../shared/tableSourceProtection";
import { getCellSelectionOffsets } from "../table/cellSelection";
import { TABLE_SELECTION_CHANGE_EVENT } from "../table/tableRangeSelection";
import { goesToCell } from "../find/findState";
import { getRenderedTableModel, TABLE_GAP_CLASS, TABLE_HIDDEN_ROW_CLASS, TABLE_WIDGET_SELECTOR } from "../table/tableWidgetState";
import { comparisonSegments, counterpart, drawnEnd, drawnTop, editorLines, fillerBefore, levelSides, LineSpan, sameFillers, Segment, textTop, toFillers, unchangedOriginal } from "./alignment";
import { endsInHidden, selectionOutside } from "../hiddenLines";
import { ComparisonSide, ComparisonValue, Filler, sameRegions, SideBlock, setComparisonDiff, setComparisonFillers, setComparisonRegions, setComparisonRooms } from "./comparisonField";
import { ActionItem, ComparisonActions } from "./comparisonActions";
import { styleCaretLine } from "./caretLine";
import { styleSigns } from "./signs";
import { caretMarks, changeFrom, overviewMarks } from "./comparisonNavigation";
import { ComparisonPanes } from "./comparisonPanes";
import { cutRegions, drawnRegions, findRegions } from "./comparisonRegions";
import { ComparisonTables } from "./comparisonTables";
import { ViewMode } from "./inlineLayout";
import { InlineView, inlineView } from "./inlineView";
import { REGION_BAR_CLASS, REGION_BAR_HEIGHT } from "./regionBar";
import { listenToRegionBars, RegionRequest } from "./regionHandles";
import { hiddenLines, Region, showAll, showLine, showMore } from "./regions";
import { selectedSource } from "./selectedSource";
import { DrawnPair, TableLeveler } from "./tableLeveling";

interface Side {
  view: EditorView;
  field: StateField<ComparisonValue>;
  tables: ComparisonTables;
  /** What was on screen since the last change of size or font, in offsets and in order. */
  measured: LineSpan[];
  /** What those heights depend on. */
  metrics: string;
}

/** The text on the modified side, and what brings changes over as long as it stays that one. */
interface Current { modified: string; reverts: Reverts }

/** How often an open composition or a press on a table is looked at again. */
const RETRY_MS = 50;

/** As long as this the arrows stay without effect after an edit. A new diff is usually there long before. */
const KEEP_ARROWS_MS = 500;

/** A guard for a layout that never settles. Measured heights do not depend on fillers, so it should not be needed. */
const MAXIMUM_ALIGNMENTS_IN_A_ROW = 20;

const measureKey = {};

/**
 * Reports what an editor has on screen each time it has measured it. A plugin asks within the
 * editor's own round of measuring, so the answer comes before that frame is painted.
 */
export function comparisonMeasuring(measured: (view: EditorView) => void): Extension {
  const request = (view: EditorView): void => view.requestMeasure({ key: measureKey, read: () => null, write: () => measured(view) });
  return ViewPlugin.fromClass(class {
    constructor(view: EditorView) { request(view); }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged || update.geometryChanged) request(update.view);
    }
  });
}

/** Keeps the two editors of a comparison level, colored and scrolled together. */
export class ComparisonController {
  private readonly sides: Record<ComparisonSide, Side>;
  /** The stretches the diff on show puts level; null while the text is newer than it. */
  private segments: readonly Segment[] | null = null;
  private tables: readonly TableDiff[] = [];
  private leveler = new TableLeveler();
  private waiting: ComparisonState | null = null;
  private latest: ComparisonState | null = null;
  private alignmentQueued = false;
  private alignmentsInARow = 0;
  /** Where the last command went, as long as the caret is still where it was put. */
  private visited: { index: number; head: number } | null = null;
  /** The side whose position the other one follows: the one last scrolled or worked in. */
  private leader: ComparisonSide = "modified";
  private readonly scrolledTo = new Map<EditorView, number>();
  private readonly viewport: HTMLElement;
  private readonly marks: Record<ComparisonSide, HTMLElement>;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private pressedOnTable = false;
  private actionsQueued = false;
  private revealsFirst = false;
  private readonly actions: ComparisonActions;
  /** The diff on screen, as long as the modified text is the one it was made from. */
  private current: Current | null = null;
  /** What the selection would bring over. Scrolling asks for it again and again. */
  private chosen: RevertEdit[] | null = null;
  private showsArrows = true;
  private outdatedSince = 0;
  private scrollbarsTimer: ReturnType<typeof setTimeout> | undefined;
  /** The mouse button is down on an arrow. The arrow stays and stands for what was selected when the press began. */
  private pressedOnArrow = false;
  private caretsQueued = false;
  private caretLine: CaretLineOptions = { text: false, numbers: false, focusedOnly: false, ruler: false, rulerBorder: false };
  private readonly mode = new ViewMode({ sideBySide: true, inlineWhenNarrow: true, breakpoint: 900 });
  /** What the inline view shows, or null while the sides stand beside each other. */
  private inline: InlineView | null = null;
  /** Unchanged stretches of the diff on screen, or null when they are not to be hidden. */
  private regions: readonly Region[] | null = null;
  private headingsComplete = true;
  /** What to do with all regions once the next diff is there. */
  private regionsNext: "collapseAllRegions" | "showAllRegions" | null = null;
  private revealQueued = false;
  /** What the marks beside the scrollbar were painted from. */
  private painted: readonly unknown[] = [];

  /** `isInputSettled` says whether typed text has reached the document and the host. */
  public constructor(private readonly panes: ComparisonPanes, original: Pick<Side, "view" | "field">, modified: Pick<Side, "view" | "field">,
    private readonly setOriginalText: (text: string) => void, private readonly isInputSettled: () => boolean) {
    const side = ({ view, field }: Pick<Side, "view" | "field">): Side => ({ view, field, tables: new ComparisonTables(view, field, tables => this.cellsRedrawn(view, tables)), measured: [], metrics: "" });
    this.sides = { original: side(original), modified: side(modified) };
    this.actions = new ComparisonActions(panes.actions);
    const child = (className: string): HTMLElement => {
      const element = panes.overview.ownerDocument.createElement("div");
      element.className = className;
      panes.overview.append(element);
      return element;
    };
    this.marks = { original: child("mlrt-diff-marks mlrt-diff-marks-original"), modified: child("mlrt-diff-marks mlrt-diff-marks-modified") };
    this.viewport = child("mlrt-diff-viewport");
    for (const name of ["original", "modified"] as const) {
      const { view } = this.sides[name], lead = (): void => { this.leader = name; };
      view.scrollDOM.addEventListener("scroll", () => this.scrolled(name), { passive: true });
      for (const event of ["pointerdown", "keydown", "focusin"]) panes[name].addEventListener(event, lead, { capture: true, passive: true });
    }
    const page = panes.root.ownerDocument;
    // A display with other pixels changes no size in CSS pixels, only how the marks are rounded.
    page.defaultView?.addEventListener("resize", () => this.paintOverview());
    styleSigns(page);
    page.addEventListener("pointerdown", event => {
      this.pressedOnTable = event.target instanceof Element && !!event.target.closest(".mlrt-table-widget") && !event.target.closest(`.${REGION_BAR_CLASS}`);
    }, { capture: true, passive: true });
    // Before the document hears of it: a table gives up its selection on a press anywhere outside it.
    page.defaultView!.addEventListener("pointerdown", event => {
      if (!this.current || !(event.target instanceof Node) || !panes.actions.contains(event.target)) return;
      this.chosen = null;
      this.selected(this.current);
      this.pressedOnArrow = true;
    }, { capture: true, passive: true });
    const released = (): void => {
      this.pressedOnTable = false;
      if (!this.pressedOnArrow) return;
      // The click comes right after the release.
      setTimeout(() => {
        this.pressedOnArrow = false;
        this.queueActions();
      });
    };
    // A release outside the window is not reported; the next movement shows it.
    page.addEventListener("pointermove", event => { if (event.buttons === 0) released(); }, { capture: true, passive: true });
    for (const event of ["pointerup", "pointercancel"]) page.addEventListener(event, released, { capture: true, passive: true });
    page.addEventListener("selectionchange", () => this.queueActions());
    page.addEventListener(TABLE_SELECTION_CHANGE_EVENT, () => this.queueActions(), true);
    panes.root.addEventListener("wheel", event => this.scrollBoth(event), { passive: false });
    for (const track of [panes.overview, panes.scrollbars.original, panes.scrollbars.modified]) track.addEventListener("pointerdown", event => this.dragViewport(event, track));
    listenToRegionBars(panes.root, () => modified.view.defaultLineHeight, () => this.regions && this.segments && { regions: this.regions, diff: this.segments }, (region, request) => this.reshape(region, request));
    // A key in a table can lead to a row that is hidden.
    panes.root.addEventListener("focusin", event => {
      if (event.target instanceof Element && event.target.closest(`.${TABLE_HIDDEN_ROW_CLASS}`)) this.revealCaret();
    });
    // Which colors there are depends on the theme.
    new MutationObserver(() => styleCaretLine(panes.root, this.caretLine)).observe(page.body, { attributeFilter: ["class", "data-vscode-theme-id"] });
    this.mode.setWidth(panes.root.clientWidth);
    panes.onLayout(() => {
      this.mode.setWidth(panes.root.clientWidth);
      if (this.mode.inline !== this.isInline) this.reapply();
      this.alignmentsInARow = 0;
      original.view.requestMeasure();
      modified.view.requestMeasure();
      this.paintOverview();
    });
  }

  /** Both editors stand in the same place, and there is nothing to read in the original by itself. */
  public get isInline(): boolean { return !!this.inline; }

  public apply(state: ComparisonState): void {
    if (state.originalText !== undefined) this.setOriginalText(state.originalText);
    this.latest = state;
    this.waiting = state;
    this.showWaiting();
  }

  /** The original editor started over, so what it showed has to be shown again. */
  public reapply(): void {
    if (this.latest && !this.waiting) this.waiting = this.latest;
    // The setting behind it may have changed any height, also of lines that are not on screen now.
    for (const { view } of Object.values(this.sides)) {
      this.sideOf(view)!.measured = [];
      view.requestMeasure({ key: measureKey, read: () => null, write: () => this.measured(view) });
    }
    this.showWaiting();
  }

  private get views(): Record<ComparisonSide, EditorView> { return { original: this.sides.original.view, modified: this.sides.modified.view }; }

  private sideOf(view: EditorView): Side | undefined {
    return Object.values(this.sides).find(side => side.view === view);
  }

  /** Text is being composed, or a table is being dragged in. Its page must not change under it. */
  private isBusy(): boolean {
    return this.pressedOnTable || !this.isInputSettled() || Object.values(this.sides).some(({ view }) =>
      view.composing || view.compositionStarted || !!view.contentDOM.querySelector('.mlrt-table-cell[data-composing="true"]'));
  }

  private tryLater(): void {
    this.retry ??= setTimeout(() => {
      this.retry = undefined;
      this.showWaiting();
      this.align();
    }, RETRY_MS);
  }

  /** Called with every update of either editor. */
  public update(side: ComparisonSide, update: ViewUpdate): void {
    if (update.docChanged) {
      this.segments = null;
      if (this.current) {
        this.outdatedSince = performance.now();
        this.panes.actions.ariaBusy = "true";
        setTimeout(() => this.queueActions(), KEEP_ARROWS_MS);
      }
      this.current = this.chosen = null;
      this.visited = null;
      this.sides[side].measured = mapSpans(this.sides[side].measured, update.changes);
      if (this.waiting) queueMicrotask(() => this.showWaiting());
    }
    const sought = update.transactions.flatMap(({ effects }) => effects).find(effect => effect.is(goesToCell));
    if (update.selectionSet || sought) this.revealCaret(sought?.value as number | undefined);
    if (!this.headingsComplete && side === "modified" && !update.docChanged && syntaxTree(update.startState) !== syntaxTree(update.state)) queueMicrotask(() => { if (this.segments && this.regions) this.drawRegions(this.regions); });
    if (update.selectionSet && side === "modified" && this.visited?.head !== update.state.selection.main.head) this.visited = null;
    this.sides[side].tables.draw();
    if (side === "modified" && (update.selectionSet || update.docChanged || update.focusChanged)) this.queueActions();
    if (update.selectionSet) this.queueCarets();
  }

  private queueCarets(): void {
    if (this.caretsQueued) return;
    this.caretsQueued = true;
    this.panes.root.ownerDocument.defaultView?.requestAnimationFrame(() => {
      this.caretsQueued = false;
      this.paintCarets();
    });
  }

  /** Beside the row each caret is in, by its share of the whole height. */
  private paintCarets(): void {
    for (const name of ["original", "modified"] as const) {
      const { view } = this.sides[name], { state, scrollDOM, defaultLineHeight } = view, ruler = this.panes.rulers[name];
      const tops = state.selection.ranges.map(({ head, assoc }) => {
        const top = drawnTop(view, this.fillers(name), state.doc.lineAt(head).number);
        if (head < view.viewport.from || head > view.viewport.to) return top;
        const { node } = view.domAtPos(head), line = (node instanceof Element ? node : node.parentElement)?.closest(".cm-line"), caret = view.coordsAtPos(head, assoc || 1);
        return line && caret ? top + Math.max(0, Math.floor(((caret.top + caret.bottom) / 2 - line.getBoundingClientRect().top) / defaultLineHeight)) * defaultLineHeight : top;
      });
      const ratio = view.dom.ownerDocument.defaultView?.devicePixelRatio ?? 1;
      const marks = caretMarks(tops, scrollDOM.scrollHeight, ruler.clientHeight, ratio), signature = JSON.stringify([marks, ratio]);
      if (ruler.dataset.marks === signature) continue;
      ruler.style.setProperty("--mlrt-pixel-ratio", String(ratio));
      ruler.dataset.marks = signature;
      ruler.replaceChildren(...marks.map(({ top, height }) => {
        const element = ruler.ownerDocument.createElement("div");
        element.style.top = `${top}px`;
        element.style.height = `${height}px`;
        return element;
      }));
    }
  }

  private queueActions(): void {
    if (this.actionsQueued) return;
    this.actionsQueued = true;
    this.panes.root.ownerDocument.defaultView?.requestAnimationFrame(() => {
      this.actionsQueued = false;
      if (this.pressedOnArrow) return;
      this.chosen = null;
      this.showActions();
    });
  }

  /** A cell shows its source or its rendering now. One row can have grown by what another one shrank. */
  private cellsRedrawn(view: EditorView, tables: readonly HTMLElement[]): void {
    for (const table of tables) this.leveler.forget(table);
    view.requestMeasure();
  }

  /** Called when an editor knows the heights of what it has on screen. */
  public measured(view: EditorView): void {
    const side = this.sideOf(view);
    if (!side) return;
    const metrics = `${view.contentDOM.clientWidth} ${view.defaultLineHeight} ${view.defaultCharacterWidth}`;
    if (metrics !== side.metrics) {
      side.measured = [];
      this.setNumbersWidth();
    }
    side.metrics = metrics;
    side.measured = addSpan(side.measured, view.viewport);
    this.queueAlignment();
  }

  public run(command: ComparisonCommandMessage["command"]): void {
    if (command === "automaticView") {
      this.mode.reset();
      if (this.mode.inline !== this.isInline) this.reapply();
      return;
    }
    if (command === "collapseAllRegions" || command === "showAllRegions") {
      // Right after an edit it waits for the diff of the new text.
      if (!this.segments) this.regionsNext = command;
      else if (this.isBusy()) setTimeout(() => this.run(command), RETRY_MS);
      else this.changeRegions(regions => command === "showAllRegions" ? regions.map(showAll) : findRegions(this.views, this.latest!.diff.blocks, this.latest!.options.regions, null));
      return;
    }
    // Text that is being composed keeps its caret.
    if (this.isBusy()) return;
    const { view, field } = this.sides.modified, { blocks } = view.state.field(field);
    const cell = focusedElementIn(view)?.closest(".mlrt-table-cell[data-source-from]"), head = this.caret();
    const index = !cell && this.visited?.head === head && blocks.length > 0
      ? (this.visited.index + (command === "nextChange" ? 1 : blocks.length - 1)) % blocks.length
      : changeFrom(blocks.map(block => view.state.doc.lineAt(block.from).number), view.state.doc.lineAt(head).number,
        view.state.doc.lines, command === "nextChange" ? "next" : "previous");
    if (index === null) return;
    // The keys go where the caret goes. Leaving a cell first hands in what was typed there.
    for (const side of Object.values(this.sides)) focusedElementIn(side.view)?.closest<HTMLElement>(".mlrt-table-cell")?.blur();
    this.goTo(index);
    view.focus();
  }

  /** Where the caret is on the modified side. In a table it is the cell's, and the editor's own is where it was before. */
  private caret(): number {
    const { view } = this.sides.modified, cell = focusedElementIn(view)?.closest<HTMLElement>(".mlrt-table-cell[data-source-from]");
    return cell ? Math.min(Number(cell.dataset.sourceFrom), view.state.doc.length) : view.state.selection.main.head;
  }

  /** At once, or when the changes are known. */
  public revealFirstChange(): void {
    this.revealsFirst = this.waiting !== null;
    if (!this.waiting && this.sides.modified.view.state.field(this.sides.modified.field).blocks.length > 0) this.goTo(0);
  }

  private goTo(index: number): void {
    this.leader = "modified";
    const { view, field } = this.sides.modified, block = view.state.field(field).blocks[index];
    view.dispatch({
      selection: EditorSelection.cursor(block.from),
      effects: EditorView.scrollIntoView(EditorSelection.range(block.from, block.to), { y: "center" }),
    });
    // A caret does not stay in a rendered table. The table's guard moves it in a microtask, and scrolls to it.
    queueMicrotask(() => queueMicrotask(() => {
      this.visited = { index, head: view.state.selection.main.head };
      if (view.state.field(field).blocks[index] === block) this.centerRows(block);
    }));
  }

  /** To the editor a table is one block. The change can be anywhere in it. */
  private centerRows({ from, to, empty }: SideBlock): void {
    const { view, tables } = this.sides.modified;
    // Has the editor scroll to the table first, which draws it.
    view.elementAtHeight(0);
    const boxes = tables.rowsOf(from, to, empty).map(row => row.getBoundingClientRect());
    if (boxes.length === 0) return;
    const pane = view.scrollDOM.getBoundingClientRect(), top = boxes[0].top, bottom = boxes[boxes.length - 1].bottom;
    const place = bottom - top > pane.height ? top - pane.top : (top + bottom) / 2 - (pane.top + pane.bottom) / 2;
    this.scrollTo(view.scrollDOM.scrollTop + place / view.scaleY);
  }

  private showWaiting(): void {
    const { waiting } = this, { original, modified } = this.sides;
    if (!waiting) return;
    const text = modified.view.state.doc.toString();
    if (comparisonFingerprint(text) !== waiting.modifiedText) return;
    if (this.isBusy()) {
      this.tryLater();
      return;
    }
    this.waiting = null;
    // Whoever has begun to read or to write by now stays there.
    const untouched = modified.view.scrollDOM.scrollTop < 1 && modified.view.state.selection.main.head === 0;
    const { doc } = original.view.state, old = doc.toString(), { diff } = waiting, { indicators, view } = waiting.options;
    // Somebody who has the screen read to them gets one document after the other however narrow it is, as in the stock diff.
    const { classList } = this.panes.root.ownerDocument.body;
    this.mode.setOptions({ ...view, inlineWhenNarrow: view.inlineWhenNarrow && !classList.contains("vscode-using-screen-reader") });
    this.setInline(this.mode.inline ? inlineView(doc, modified.view.state.doc, diff) : null);
    for (const name of ["original", "modified"] as const) this.sides[name].view.dispatch({ effects: setComparisonDiff.of({ diff, indicators, inline: this.inline?.[name] }) });
    this.segments = this.inline?.segments ?? comparisonSegments(alignedLines(old, text, diff), [doc.lines + 1, modified.view.state.doc.lines + 1], diff.blocks);
    this.tables = waiting.diff.tables ?? [];
    this.showsArrows = waiting.options.arrows;
    this.caretLine = waiting.options.caretLine;
    styleCaretLine(this.panes.root, this.caretLine);
    this.chosen = null;
    this.current = { modified: text, reverts: new Reverts(old, text, waiting.diff, () => getParsedTables(modified.view.state.doc)) };
    const found = findRegions(this.views, diff.blocks, waiting.options.regions, this.regions && this.regionsNext !== "collapseAllRegions" ? modified.view.state.field(modified.field).hidden : null);
    const regions = this.regionsNext === "showAllRegions" ? found.map(showAll) : found;
    this.regionsNext = null;
    const collapses = !this.regions, place = untouched ? null : this.placeInView();
    this.regions = waiting.options.regions.enabled ? regions : null;
    // Whoever reads the first line below hidden ones gets the bar as well.
    if (place && collapses && regions.some(region => { const lines = hiddenLines(region)?.[place.side]; return lines && lines.to === place.line; })) place.offset = Math.min(place.offset, -REGION_BAR_HEIGHT);
    this.showRegions(regions, place);
    this.align();
    if (this.revealsFirst && untouched) this.revealFirstChange();
    this.revealsFirst = false;
  }

  /** What is at the top of the leading side, to have it there again when heights have changed. */
  private placeInView(line?: number): { side: ComparisonSide; line: number; offset: number } {
    const side = this.leader, { view } = this.sides[side], place = line === undefined ? this.topLine(side) : { line, offset: view.scrollDOM.scrollTop - textTop(view, this.fillers(side), line) };
    return { side, ...place };
  }

  /** This offset of the modified side, or that of the bar right above it: whoever reads the first line below hidden ones gets the bar as well. */
  public withBarAbove(offset: number): number {
    const { view, field } = this.sides.modified;
    return view.state.field(field).hidden.find(({ to, inTable }) => !inTable && to + 1 === offset)?.from ?? offset;
  }

  /** Has both sides leave out what these regions hide, with this place where it is. */
  private showRegions(regions: readonly Region[], place: { side: ComparisonSide; line: number; offset: number } | null): void {
    if (!this.drawRegions(regions) || !place) return;
    for (const { view } of Object.values(this.sides)) {
      view.requestMeasure();
      view.elementAtHeight(0);
    }
    this.align();
    this.leader = place.side;
    this.setScroll(place.side, textTop(this.sides[place.side].view, this.fillers(place.side), place.line) + place.offset);
    this.follow();
    this.showActions();
  }

  private drawRegions(regions: readonly Region[]): boolean {
    const next = drawnRegions(this.views, regions);
    this.headingsComplete = next.complete;
    let changed = false;
    for (const name of ["original", "modified"] as const) {
      const side = this.sides[name], { view, field } = side, value = view.state.field(field);
      if (sameRegions(next[name], value)) continue;
      changed = true;
      // How high a line is that was hidden is not known yet.
      side.measured = value.hidden.reduce((spans, lines) => without(spans, lines), side.measured);
      // No caret stays in lines that nobody sees.
      const outside = selectionOutside(view.state.selection, next[name].hidden.filter(({ inTable }) => !inTable), view.state.doc.length);
      const row = focusedElementIn(view)?.closest<HTMLElement>(".mlrt-table-cell[data-source-from]"), at = Number(row?.dataset.sourceFrom ?? "NaN");
      if (row && next[name].hidden.some(({ from, to }) => at >= from && at <= to)) row.blur();
      view.dispatch({ effects: setComparisonRegions.of(next[name]), selection: outside ?? undefined });
    }
    return changed;
  }

  /** `keep` is the line of the modified side that stays where it is on screen. */
  private changeRegions(change: (regions: readonly Region[]) => readonly Region[], keep?: number): void {
    // Until the next diff is there, nobody knows which lines are the same.
    if (!this.regions || !this.segments || this.isBusy()) return;
    if (keep !== undefined) this.leader = "modified";
    const place = this.placeInView(keep);
    this.regions = cutRegions(this.views, change(this.regions), this.latest!.options.regions);
    this.showRegions(this.regions, place);
  }

  private reshape(index: number, request: RegionRequest): void {
    const regions = request.kind === "more" ? request.since.regions : this.regions, region = regions?.[index];
    // Another diff can have come since the press.
    if (!regions || !region || (request.kind === "more" && request.since.diff !== this.segments)) return;
    const lines = hiddenLines(region)?.modified;
    const next = request.kind === "more" ? showMore(region, request.side, request.lines === "step" ? this.latest!.options.regions.revealLines : request.lines)
      : request.kind === "heading" && lines ? showMore(region, "below", lines.to - request.line) : showAll(region);
    // What comes in from below comes in above the lines that show there.
    const end = region.modified + region.length, below = request.kind === "more" && request.side === "below" && end <= this.sides.modified.view.state.doc.lines;
    this.changeRegions(() => regions.map((each, at) => at === index ? next : each), below ? end : undefined);
  }

  /** Shows the lines up to the caret when it got into hidden ones, or up to a match that find goes to. Waits for the input that led there. */
  private revealCaret(sought?: number): void {
    if (!this.regions || this.revealQueued && sought === undefined) return;
    this.revealQueued = true;
    this.panes.root.ownerDocument.defaultView?.requestAnimationFrame(() => {
      this.revealQueued = false;
      if (this.isBusy()) {
        setTimeout(() => this.revealCaret(sought), RETRY_MS);
        return;
      }
      for (const name of ["original", "modified"] as const) {
        const { view, field } = this.sides[name], { hidden } = view.state.field(field), cell = focusedElementIn(view)?.closest<HTMLElement>(".mlrt-table-cell[data-source-from]");
        const place = name === "modified" && sought !== undefined ? sought : cell ? Number(cell.dataset.sourceFrom) : null;
        const all = place === null ? endsInHidden(view.state.selection, hidden) : hidden.some(({ from, to }) => place >= from && place <= to) ? [place] : [];
        if (all.length > 0) this.revealAt(name, all, place ?? view.state.selection.main.head);
      }
    });
  }

  /** Shows the hidden lines up to each of these places, and goes to `main` if it is one of them. */
  private revealAt(name: ComparisonSide, places: readonly number[], main: number): void {
    const lines = new Map<number, number[]>(), { hidden: before } = this.sides[name].view.state.field(this.sides[name].field);
    for (const place of places) {
      const region = before.find(({ from, to }) => place >= from && place <= to)!.bar.region;
      lines.set(region, [...lines.get(region) ?? [], this.sides[name].view.state.doc.lineAt(place).number]);
    }
    if (!this.segments) {
      // The text is newer than the diff. The whole region shows until the next one.
      for (const { view, field } of Object.values(this.sides)) {
        const { hidden, regions } = view.state.field(field);
        view.dispatch({ effects: setComparisonRegions.of({ regions, hidden: hidden.filter(({ bar }) => !lines.has(bar.region)) }) });
      }
    } else {
      this.leader = name;
      this.changeRegions(regions => regions.map((region, index) => (lines.get(index) ?? []).reduce((next, line) => showLine(next, line - region[name] + region.modified), region)));
    }
    if (!places.includes(main)) return;
    const { view, tables } = this.sides[name], [row] = tables.rowsOf(main, main, false);
    if (row) row.scrollIntoView({ block: "nearest" });
    else view.dispatch({ effects: EditorView.scrollIntoView(main, { y: "nearest", yMargin: view.defaultLineHeight }) });
  }

  private setInline(next: InlineView | null): void {
    const changed = !next !== !this.inline;
    this.inline = next;
    this.panes.setInline(!!next);
    this.setNumbersWidth();
    if (!changed) return;
    this.actions.setInline(!!next);
    this.leveler = new TableLeveler();
    this.leader = "modified";
    // Nothing in the original has the focus when it is not a document of its own any more.
    if (next && focusedElementIn(this.sides.original.view)) this.sides.modified.view.focus();
    for (const side of Object.values(this.sides)) {
      side.measured = [];
      side.view.dispatch({ effects: setComparisonRooms.of([]) });
      side.view.requestMeasure();
    }
  }

  /** The stock editor gives a column of numbers whole pixels. */
  private setNumbersWidth(): void {
    const { state, defaultCharacterWidth } = this.sides.original.view;
    this.panes.setNumbersWidth(Math.round(Math.max(3, `${state.doc.lines}`.length) * defaultCharacterWidth));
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
    const { original, modified } = this.sides, { segments } = this;
    if (!segments) return;
    if (this.isBusy()) {
      this.tryLater();
      this.follow();
      return;
    }
    this.levelTables();
    const spaces = levelSides(segments, this.lines("original"), this.lines("modified"));
    const next = { original: toFillers(original.view, spaces.original), modified: toFillers(modified.view, spaces.modified) };
    const changed = (["original", "modified"] as const).filter(name => !sameFillers(next[name], this.fillers(name)));
    if (changed.length === 0) this.alignmentsInARow = 0;
    else if (++this.alignmentsInARow <= MAXIMUM_ALIGNMENTS_IN_A_ROW) {
      // What is being read stays where it is when room is made above it.
      const place = this.topLine(this.leader);
      for (const name of changed) this.sides[name].view.dispatch({ effects: setComparisonFillers.of(next[name]) });
      const { view } = this.sides[this.leader];
      if (changed.includes(this.leader)) this.setScroll(this.leader, textTop(view, this.fillers(this.leader), place.line) + place.offset);
    }
    this.follow();
    this.paintOverview();
    original.tables.paint();
    modified.tables.paint();
    this.showActions();
  }

  /** The arrows for the changes in view, or the one for what is selected. */
  private showActions(): void {
    if (this.pressedOnArrow) return;
    const { view, field } = this.sides.modified, { current } = this, isPossible = this.showsArrows && !view.state.readOnly;
    this.panes.showActions(isPossible);
    if (!isPossible || !current && performance.now() - this.outdatedSince >= KEEP_ARROWS_MS) {
      this.actions.show([], 0);
      return;
    }
    this.panes.actions.ariaBusy = `${!current}`;
    const { blocks } = view.state.field(field), room = view.scrollDOM.clientHeight;
    const chosen = current ? this.selected(current) : [];
    const items: ActionItem[] = [];
    if (chosen.length > 0) {
      // Blocks and edits are in order, so that the first and the last of them say how far it reaches.
      const from = chosen[0].from - 1, to = chosen[chosen.length - 1].to + 1;
      const first = countLeading(blocks, block => block.to < from), last = countLeading(blocks, block => block.from <= to) - 1;
      if (first <= last) {
        const { top } = this.extentOf(first), end = this.extentOf(last);
        items.push({ id: "selection", top, height: end.top + end.height - top, label: "Revert Selection", always: true,
          // What was selected when the press began.
          run: () => this.bringOver(current, current ? this.selected(current) : []) });
      }
    } else {
      const start = countLeading(blocks, block => block.to < view.viewport.from), end = countLeading(blocks, block => block.from <= view.viewport.to);
      // A long table is drawn as a whole. Changes stand below each other, so a few of them tell which are in view.
      const above = countLeading(Array.from({ length: Math.max(0, end - start) }, (_, index) => start + index), index => { const { top, height } = this.extentOf(index); return top + height < 0; });
      const caret = this.caret();
      for (let index = start + above; index < end; index++) {
        const { top, height } = this.extentOf(index);
        if (top > room) break;
        items.push({ id: `${index}`, top, height, label: "Revert Block", always: !blocks[index].empty && caret >= blocks[index].from && caret <= blocks[index].to,
          run: () => this.bringOver(current, current?.reverts.block(index) ?? []) });
      }
    }
    this.actions.show(items, room);
  }

  /** How far down a change reaches, in the inline view with the old lines above it. Heights count from the top of the pane. */
  private extentOf(index: number): { top: number; height: number } {
    const { view, field } = this.sides.modified, own = this.extentIn("modified", view.state.field(field).blocks[index]), above = this.inline?.above[index];
    if (!above) return own;
    const old = this.extentIn("original", { ...above, empty: false }), top = Math.min(own.top, old.top);
    return { top, height: Math.max(own.top + own.height, old.top + old.height) - top };
  }

  /** Where the lines and rows of one side stand, with the room beside those that are gone. */
  private extentIn(name: ComparisonSide, { from, to, empty }: Pick<SideBlock, "from" | "to" | "empty">): { top: number; height: number } {
    const { view, tables } = this.sides[name], { doc } = view.state, fillers = this.fillers(name), pane = view.scrollDOM.getBoundingClientRect();
    const isGap = (row: Element | null | undefined): row is Element => !!row?.classList.contains(TABLE_GAP_CLASS);
    /** Rows that are gone beside a changed one belong to the same change. */
    const edge = (row: Element, side: "top" | "bottom"): number => {
      const beside = (element: Element): Element | null | undefined => side === "bottom" ? element.nextElementSibling
        // The old header is in a group of its own above the header.
        : element.previousElementSibling ?? element.closest("thead")?.previousElementSibling?.firstElementChild;
      for (let next: Element | null | undefined = row; isGap(next = beside(row));) row = next;
      return (row.getBoundingClientRect()[side] - pane.top) / view.scaleY;
    };
    const topOf = (line: number): number => drawnTop(view, fillers, line) - view.scrollDOM.scrollTop, line = doc.lineAt(from).number;
    if (empty) {
      const [gap] = tables.rowsOf(from, to, true);
      if (isGap(gap)) return { top: edge(gap, "top"), height: edge(gap, "bottom") - edge(gap, "top") };
      const last = fillers.at(-1), below = from === doc.length && last?.below ? last.height : 0, height = below || fillerBefore(fillers, from);
      return { top: topOf(below ? line + 1 : line) - height, height };
    }
    const [first] = tables.rowsOf(from, from, false), [last] = tables.rowsOf(to, to, false);
    const top = first ? edge(first, "top") : topOf(line);
    return { top, height: (last ? edge(last, "bottom") : topOf(doc.lineAt(to).number + 1)) - top };
  }

  /** What is selected on the modified side: cells, text in a cell, or text. */
  private selection(): TextRange[] {
    const { view } = this.sides.modified, sourceOf = (cell: HTMLElement): TextRange[] => {
      const from = Number(cell.dataset.sourceFrom ?? "NaN"), to = Number(cell.dataset.sourceTo ?? "NaN");
      return Number.isFinite(from) && Number.isFinite(to) ? [{ from, to }] : [];
    };
    const cells = Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".mlrt-table-cell-selected[data-source-from]"));
    if (cells.length > 0) return cells.flatMap(sourceOf);
    const focused = focusedElementIn(view)?.closest<HTMLElement>(".mlrt-table-cell[data-source-from]");
    if (focused) {
      const [cell] = sourceOf(focused), offsets = getCellSelectionOffsets(focused);
      if (!cell || !offsets || offsets.anchor === offsets.head) return [];
      const raw = view.state.doc.sliceString(cell.from, cell.to), text = raw.trim(), start = cell.from + raw.indexOf(text);
      return [{ from: start + cellSourceOffset(text, Math.min(offsets.anchor, offsets.head)), to: start + cellSourceOffset(text, Math.max(offsets.anchor, offsets.head)) }];
    }
    const { ranges, main } = view.state.selection, tables = getParsedTables(view.state.doc), shown = getDocumentSelectionProjection(view.dom);
    const regions = shown && shown.anchor === main.anchor && shown.head === main.head ? shown.tableRegions : null;
    // Only the main range selects cells.
    return ranges.filter(range => !range.empty).flatMap(range => selectedSource(range, tables, range === main ? regions : []));
  }

  private selected({ reverts }: Current): RevertEdit[] {
    if (!this.chosen) {
      const selection = this.selection();
      this.chosen = selection.length > 0 ? reverts.selection(selection) : [];
    }
    return this.chosen;
  }

  /** Brings a piece of the original over, as one edit of the document and one step of its Undo. */
  private bringOver(current: Current | null, edits: readonly RevertEdit[]): void {
    const { view } = this.sides.modified;
    if (!current || this.current !== current || view.state.readOnly || this.isBusy()) return;
    const changes = edits.filter(({ from, to, insert }) => current.modified.slice(from, to) !== insert);
    // The cell shows its rendering again. What was typed in it is in the document already, or the comparison would be busy.
    focusedElementIn(view)?.closest<HTMLElement>(".mlrt-table-cell")?.blur();
    if (this.current !== current || changes.length === 0) return;
    const tables = getParsedTables(view.state.doc), touched = tables.filter(table => changes.some(({ from, to }) => from >= table.from && to <= table.to));
    view.dispatch({ changes: changes.map(({ from, to, insert }) => ({ from, to, insert })), userEvent: "input.revert", annotations: [
      allowTableSourceChange.of(true),
      // Where only tables change, their guard holds the edit to them.
      ...(changes.every(({ inTable }) => inTable) ? [tableEditIntent.of({ kind: "tables", tableFroms: touched.map(({ from }) => from) })] : []),
    ] });
    view.focus();
  }

  /** The room in tables comes first: with their rows level, the text below them needs none. */
  private levelTables(): void {
    const { original, modified } = this.sides, rooms = ({ view, field }: Side) => () => view.state.field(field).rooms;
    const changed = this.leveler.level(this.drawnPairs(), { original: { view: original.view, rooms: rooms(original) }, modified: { view: modified.view, rooms: rooms(modified) } },
      (name, next) => this.sides[name].view.dispatch({ effects: setComparisonRooms.of(next) }));
    if (!changed) return;
    for (const { view } of [original, modified]) {
      // Reading a height has the editor measure at once, so that this frame is already right.
      view.requestMeasure();
      view.elementAtHeight(0);
    }
  }

  private drawnPairs(): DrawnPair[] {
    // In the inline view a table that changed has the old rows in it or above it, and nothing beside it.
    const changed = this.inline ? [] : this.tables;
    const mounted = ({ view }: Side): Map<number, HTMLElement> => new Map(Array.from(view.contentDOM.querySelectorAll<HTMLElement>(TABLE_WIDGET_SELECTOR)).flatMap(wrapper => {
      const table = getRenderedTableModel(wrapper);
      return table ? [[table.startLine + 1, wrapper] as const] : [];
    }));
    const old = mounted(this.sides.original);
    return Array.from(mounted(this.sides.modified)).flatMap(([line, modified]): DrawnPair[] => {
      const table = changed.find(({ modified: { start } }) => start === line);
      if (table) {
        const original = old.get(table.original.start);
        return original ? [{ original, modified, rows: table.rows }] : [];
      }
      // Without a change the same table stands at the line's counterpart. It can still wrap differently.
      const place = unchangedOriginal(this.segments!, line), original = place === null ? undefined : old.get(place);
      const model = getRenderedTableModel(modified)!;
      return original && getRenderedTableModel(original)?.body.length === model.body.length ? [{ original, modified, rows: sameRows(model) }] : [];
    });
  }

  private fillers(name: ComparisonSide): readonly Filler[] {
    const { view, field } = this.sides[name];
    return view.state.field(field).fillers;
  }

  private lines(name: ComparisonSide): ReturnType<typeof editorLines> {
    const { view, measured } = this.sides[name];
    return editorLines(view, this.fillers(name), measured);
  }

  /** The last line that starts at or above the top of the pane, and how far above. */
  private topLine(name: ComparisonSide): { line: number; offset: number } {
    const { view } = this.sides[name], top = view.scrollDOM.scrollTop, fillers = this.fillers(name);
    let line = view.state.doc.lineAt(view.lineBlockAtHeight(top).from).number;
    if (line > 1 && textTop(view, fillers, line) > top) line = view.state.doc.lineAt(view.lineBlockAt(view.state.doc.line(line).from - 1).from).number;
    return { line, offset: top - textTop(view, fillers, line) };
  }

  /** Puts the other side level with the leader. The heights far above may differ, so the position is found by line. */
  private follow(): void {
    const follower = this.leader === "modified" ? "original" : "modified";
    const { view } = this.sides[this.leader], { segments } = this, top = view.scrollDOM.scrollTop;
    let target = top;
    if (segments) {
      const place = counterpart(segments, this.leader, this.topLine(this.leader).line);
      target = textTop(this.sides[follower].view, this.fillers(follower), place.other) + top - textTop(view, this.fillers(this.leader), place.line);
    }
    this.setScroll(follower, target);
    this.paintViewport();
  }

  private setScroll(name: ComparisonSide, top: number): void {
    const { view } = this.sides[name];
    if (Math.abs(view.scrollDOM.scrollTop - top) > 0.05) view.scrollDOM.scrollTop = top;
    this.scrolledTo.set(view, view.scrollDOM.scrollTop);
  }

  private scrolled(name: ComparisonSide): void {
    this.showScrollbars();
    const { view } = this.sides[name];
    // Setting a position reports a scroll as well. That one has nothing to pass on.
    if (this.scrolledTo.get(view) === view.scrollDOM.scrollTop) return;
    this.scrolledTo.set(view, view.scrollDOM.scrollTop);
    this.follow();
    this.showActions();
  }

  private scrollTo(top: number): void {
    this.leader = "modified";
    this.setScroll("modified", top);
    this.follow();
    // The scroll this reports passes nothing on, and the editor measures only when it needs other lines.
    this.showActions();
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

  /** Marks both sides by the heights of the modified one, so that a change is one row of the ruler. */
  private paintOverview(): void {
    const { overview } = this.panes, height = overview.clientHeight, { original, modified } = this.sides;
    const from = [height, this.segments, this.fillers("original"), this.fillers("modified"),
      original.view.scrollDOM.scrollHeight, modified.view.scrollDOM.scrollHeight, overview.ownerDocument.defaultView?.devicePixelRatio ?? 1];
    styleSigns(overview.ownerDocument);
    if (from.every((value, index) => value === this.painted[index])) {
      this.paintViewport();
      return;
    }
    this.painted = from;
    this.paintCarets();
    const total = modified.view.scrollDOM.scrollHeight, ratio = overview.ownerDocument.defaultView?.devicePixelRatio ?? 1;
    const spans: Record<ComparisonSide, { top: number; bottom: number }[]> = { original: [], modified: [] };
    const lines = { original: this.lines("original"), modified: this.lines("modified") };
    const { inline } = this;
    if (inline && this.segments) for (const name of ["original", "modified"] as const) {
      const { view, field } = this.sides[name];
      view.state.field(field).blocks.forEach((block, index) => {
        if (block.empty) return;
        // Rows of the original that stand in the modified table are marked beside the ones that replaced them.
        const place = name === "original" && inline.original.taken.some(({ from, to }) => block.from >= from && block.to <= to) ? modified : this.sides[name];
        const { from, to } = place.view.state.field(place.field).blocks[index], lineAt = (at: number): number => place.view.state.doc.lineAt(at).number;
        const side = place === modified ? "modified" : "original", fillers = this.fillers(side);
        spans[name].push({ top: drawnTop(place.view, fillers, lineAt(from)), bottom: drawnEnd(place.view, fillers, lineAt(to) + 1) });
      });
    }
    for (const segment of inline ? [] : this.segments ?? []) {
      if (!segment.changed) continue;
      // Lines that are gone are marked beside the room they left, which is above the next line.
      const top = (segment.modified.from < segment.modified.to ? drawnTop : drawnEnd)(modified.view, this.fillers("modified"), segment.modified.from);
      for (const name of ["original", "modified"] as const) {
        const { from, to } = segment[name];
        if (from >= to) continue;
        const height = lines[name].inside(from) || lines[name].inside(to)
          ? drawnTop(this.sides[name].view, this.fillers(name), to) - drawnTop(this.sides[name].view, this.fillers(name), from)
          : lines[name].top(to) - lines[name].top(from);
        spans[name].push({ top, bottom: top + height });
      }
    }
    overview.style.setProperty("--mlrt-pixel-ratio", String(ratio));
    for (const name of ["original", "modified"] as const) {
      this.marks[name].replaceChildren(...overviewMarks(spans[name], total, height, ratio).map(mark => {
        const element = overview.ownerDocument.createElement("div");
        element.style.top = `${mark.top}px`;
        element.style.height = `${mark.height}px`;
        return element;
      }));
    }
    this.paintViewport();
  }

  private paintViewport(): void {
    const { scrollDOM } = this.sides.modified.view, { size, ratio } = sliderFor(scrollDOM, this.panes.overview.clientHeight);
    this.viewport.hidden = scrollDOM.scrollHeight <= scrollDOM.clientHeight;
    this.viewport.style.top = `${Math.round(scrollDOM.scrollTop * ratio)}px`;
    this.viewport.style.height = `${size}px`;
    for (const { firstElementChild: slider } of Object.values(this.panes.scrollbars)) {
      if (!(slider instanceof HTMLElement)) continue;
      slider.hidden = this.viewport.hidden;
      slider.style.top = this.viewport.style.top;
      slider.style.height = this.viewport.style.height;
    }
  }

  /** The scrollbars show while the text moves, and fade when it has rested for half a second. When the pointer leaves they fade at once. */
  private showScrollbars(): void {
    const { classList } = this.panes.root;
    classList.add("mlrt-diff-scrolling");
    clearTimeout(this.scrollbarsTimer);
    this.scrollbarsTimer = setTimeout(() => classList.remove("mlrt-diff-scrolling"), 500);
  }

  /** The marks and both scrollbars move the text in the same way: a press beside the slider goes there first. */
  private dragViewport(event: PointerEvent, track: HTMLElement): void {
    if (event.button !== 0) return;
    event.preventDefault();
    const { scrollDOM } = this.sides.modified.view;
    const box = track.getBoundingClientRect(), { size, ratio } = sliderFor(scrollDOM, box.height);
    if (ratio <= 0) return;
    const at = event.clientY - box.top, slider = scrollDOM.scrollTop * ratio;
    if (at < slider || at > slider + size) this.scrollTo((at - size / 2) / ratio);
    const start = scrollDOM.scrollTop, from = event.clientY;
    track.setPointerCapture(event.pointerId);
    // A press on the marks holds the scrollbar beside them as well.
    const held = track === this.panes.overview ? [track, this.panes.scrollbars.modified] : [track];
    for (const { classList } of held) classList.add("mlrt-diff-track-active");
    const move = (next: PointerEvent): void => this.scrollTo(start + (next.clientY - from) / ratio);
    const end = (): void => {
      for (const { classList } of held) classList.remove("mlrt-diff-track-active");
      track.removeEventListener("pointermove", move);
      track.removeEventListener("lostpointercapture", end);
    };
    track.addEventListener("pointermove", move);
    track.addEventListener("lostpointercapture", end);
  }
}

/** The slider of a scrollbar as the stock editor has it: whole pixels, and never too small to grab. */
function sliderFor({ scrollHeight, clientHeight }: HTMLElement, track: number): { size: number; ratio: number } {
  const size = Math.round(Math.max(20, Math.floor(clientHeight * track / Math.max(1, scrollHeight))));
  return { size, ratio: scrollHeight > clientHeight ? (track - size) / (scrollHeight - clientHeight) : 0 };
}

/** One list for each table as it stands, because the leveling remembers what it was given. */
const rowsInOrder = new WeakMap<ParsedTable, DrawnPair["rows"]>();

/** How many items at the start of a list pass. Those that do all come before those that do not. */
function countLeading<T>(items: readonly T[], passes: (item: T) => boolean): number {
  let low = 0, high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (passes(items[middle])) low = middle + 1;
    else high = middle;
  }
  return low;
}

function sameRows(table: ParsedTable): DrawnPair["rows"] {
  let rows = rowsInOrder.get(table);
  if (!rows) rowsInOrder.set(table, rows = table.body.map((_, row) => [row, row] as const));
  return rows;
}

function addSpan(spans: readonly LineSpan[], added: LineSpan): LineSpan[] {
  const result: LineSpan[] = [];
  let { from, to } = added;
  for (const span of spans) {
    // Neighbors are one line break apart.
    if (span.to + 1 < from || span.from > to + 1) result.push(span);
    else ({ from, to } = { from: Math.min(from, span.from), to: Math.max(to, span.to) });
  }
  return [...result, { from, to }].sort((a, b) => a.from - b.from);
}

/** The spans without the lines in this range. */
function without(spans: readonly LineSpan[], { from, to }: TextRange): LineSpan[] {
  return spans.flatMap(span => span.to < from || span.from > to ? [span]
    : [{ from: span.from, to: from - 1 }, { from: to + 1, to: span.to }].filter(part => part.from < part.to));
}

function mapSpans(spans: readonly LineSpan[], changes: ChangeDesc): LineSpan[] {
  // The editor measures edited text again before it is painted.
  return spans.flatMap(span => {
    const from = changes.mapPos(span.from, 1), to = changes.mapPos(span.to, -1);
    return from < to ? [{ from, to }] : [];
  });
}
