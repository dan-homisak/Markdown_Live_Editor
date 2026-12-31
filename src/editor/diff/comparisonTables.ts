import type { StateField } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { TextRange } from "../../shared/diffModel";
import type { ParsedTable } from "../../shared/tableModel";
import { affectsCellHighlights, CellRing, cellRingsVisible, collectCellRings, rowAround, setCellHighlight, syncCellRings } from "../cellHighlight";
import { snapToDevicePixel } from "../selectionGeometry";
import { cellRangeForOffsets } from "../table/cellSelection";
import { cellHidesChange } from "../table/markdownCellPresentation";
import { markCellLinks } from "../markdown/markdownWikiLinkStatus";
import { presentTableCell, tableCellPreviewEnabled } from "../table/tableCellPresentation";
import { setAdditionalSizingRows, synchronizeTableLayoutNow } from "../table/tableLayout";
import { getRenderedTableModel, TABLE_GAP_CLASS, TABLE_HIDDEN_ROW_CLASS, TABLE_WIDGET_SELECTOR, tableBodyRows } from "../table/tableWidgetState";
import { blockAt, changeWithin, ComparisonValue, RowRoom } from "./comparisonField";
import { cellRowFills, RowRect } from "./cellRowFills";
import { createRegionBar, fillRegionBar, REGION_BAR_CLASS } from "./regionBar";
import { changedCell, displayRanges, OldRow, WovenTable } from "./wovenTables";

const HIGHLIGHT = "mlrt-diff-cell-text";
const LAYER = "mlrt-diff-cell-marks";
/** Rows of the original in the modified table. They are gaps with text in them, so whatever counts rows skips them. */
const OLD_ROW_CLASS = "mlrt-table-old-row";
/** The first of the hidden rows, which has the height of the bar that lies there. */
const BAR_ROW_CLASS = "mlrt-table-bar-row";

/** Changed characters of one cell, in offsets into the text it holds for editing. */
interface CellMarks { cell: HTMLElement; ranges: TextRange[] }
type Drawn = Pick<ComparisonValue, "blocks" | "tables" | "rooms" | "indicators" | "inline" | "hidden" | "regions"> & { model: ParsedTable; marks: CellMarks[] };

/**
 * Draws one side of a comparison into its rendered tables: the colors of rows and cells, the
 * changed characters, and the room that keeps rows level. The tables keep their own elements.
 */
export class ComparisonTables {
  private readonly drawn = new WeakMap<HTMLElement, Drawn>();
  /** Reading a cell's syntax takes a parser, and typing anywhere asks again for every cell. */
  private readonly hidden = new WeakMap<HTMLElement, { key: string; hides: boolean }>();
  /** The old rows in each table by what they show. Typing asks for all of them again, and nearly all stay the same. */
  private readonly old = new WeakMap<HTMLElement, Map<string, { element: HTMLElement; cells: HTMLElement[] }>>();
  /** Cells whose rows are painted one by one, with what is painted there. */
  private filled = new Map<HTMLElement, string>();
  private readonly observer: MutationObserver | null;

  /** `redrawn` hears of tables in which a cell changed what it shows. */
  public constructor(private readonly view: EditorView, private readonly field: StateField<ComparisonValue>, redrawn: (tables: readonly HTMLElement[]) => void) {
    const Observer = view.dom.ownerDocument.defaultView?.MutationObserver;
    // A cell changes its text without the editor when it gets or loses the caret.
    this.observer = Observer ? new Observer(records => {
      const changed = records.filter(affectsCellHighlights);
      if (changed.length === 0) return;
      this.paint();
      const tables = new Set(changed.flatMap(({ target }) => {
        const cell = (target instanceof Element ? target : target.parentElement)?.closest(".mlrt-table-cell");
        return cell?.closest<HTMLElement>(TABLE_WIDGET_SELECTOR) ?? [];
      }));
      if (tables.size > 0) redrawn([...tables]);
    }) : null;
    this.observer?.observe(view.contentDOM, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["style"] });
  }

  /** Brings the mounted tables up to date. Only those that changed are touched. */
  public draw(): void {
    const { view } = this, { blocks, tables, rooms, indicators, inline, hidden, regions } = view.state.field(this.field);
    let resized = false;
    for (const wrapper of this.mounted()) {
      const model = getRenderedTableModel(wrapper), last = this.drawn.get(wrapper);
      if (!model || model.to > view.state.doc.length) continue;
      if (last && last.model === model && last.blocks === blocks && last.tables === tables && last.rooms === rooms && last.indicators === indicators && last.inline === inline && last.hidden === hidden && last.regions === regions) continue;
      const drawn: Drawn = { blocks, tables, rooms, indicators, inline, hidden, regions, model, marks: [] };
      this.drawn.set(wrapper, drawn);
      if (this.drawTable(wrapper, drawn)) {
        synchronizeTableLayoutNow(wrapper, model, view);
        resized = true;
      }
    }
    if (resized) view.requestMeasure();
  }

  private mounted(): HTMLElement[] {
    return Array.from(this.view.contentDOM.querySelectorAll<HTMLElement>(TABLE_WIDGET_SELECTOR));
  }

  /** Answers whether the table may have another height now. */
  private drawTable(wrapper: HTMLElement, { blocks, tables, rooms, indicators, inline, hidden, regions, model, marks }: Drawn): boolean {
    const table = tables.find(({ from }) => from === model.from), alone = new Set(table?.rows), columns = new Set(table?.columns);
    const roomAt = new Map(rooms.filter(({ at }) => at >= model.from && at <= model.to).map(room => [room.at, room]));
    const header = wrapper.querySelector<HTMLTableRowElement>("thead tr"), rows = [header, ...tableBodyRows(wrapper)];
    const holds = (ranges: readonly TextRange[] = []): boolean => ranges.some(({ from, to }) => from <= model.from && to >= model.to);
    const woven = inline?.woven.find(({ from }) => from === model.from), numbers = new Map(woven?.numbers.map(({ at, line }) => [at, line]));
    let resized = toggle(wrapper, "mlrt-diff-shown", holds(inline?.shown));
    if (toggle(wrapper, "mlrt-diff-taken", holds(inline?.taken))) resized = true;
    if ((!woven || roomAt.size > 0) && removeOldRows(wrapper)) resized = true;
    const left = hidden.filter(({ inTable, from, to }) => inTable && from <= model.to && to >= model.from), own = regions.filter(({ from, to }) => from <= model.to && to >= model.from);
    if (drawRowBars(wrapper, left)) resized = true;
    setAdditionalSizingRows(wrapper, (woven?.rows ?? []).map(({ head, cells }) => ({ rowKind: head ? "header" : "body", values: cells.map(({ value }) => value) })));
    [model.header, ...model.body].forEach((source, index) => {
      const row = rows[index];
      if (!row) return;
      const number = row.querySelector<HTMLElement>(":scope > .mlrt-table-source-line"), line = numbers.get(source.from);
      if (number && line) number.dataset.originalLine = `${line}`;
      else if (number) delete number.dataset.originalLine;
      // The row of dashes below the header is not drawn, so the header stands for it.
      const dashes = index === 0 ? model.delimiter : undefined;
      const block = blockAt(blocks, source.from, (dashes ?? source).to);
      const whole = table ? alone.has(source.from) : !!block?.whole && block.from <= source.from;
      row.classList.toggle("mlrt-diff-line", !!block);
      row.classList.toggle("mlrt-diff-whole", whole);
      row.classList.toggle("mlrt-diff-signed-row", !!block && indicators);
      row.classList.toggle("mlrt-diff-unchanged", !block && own.some(({ from, to }) => source.from >= from && source.to <= to));
      const within = left.find(({ from, to }) => source.from >= from && source.to <= to);
      if (toggle(row, TABLE_HIDDEN_ROW_CLASS, !!within)) resized = true;
      if (toggle(row, BAR_ROW_CLASS, within?.from === source.from)) resized = true;
      row.querySelectorAll<HTMLElement>(":scope > .mlrt-table-cell").forEach((cell, column) => {
        const own = source.cells[column], change = table && own && changedCell(table, own);
        const changed = table ? !!change || columns.has(column) || !!(dashes?.cells[column] && changedCell(table, dashes.cells[column]))
          : !!block && !block.whole && !!own && changeWithin(block, own.start, own.end);
        cell.classList.toggle("mlrt-diff-cell", changed && !whole);
        const ranges = change && !whole && !columns.has(column) ? displayRanges(own, change) : [];
        if (ranges.length > 0) marks.push({ cell, ranges });
        if (this.showSource(cell, ranges)) resized = true;
      });
      const room = roomAt.get(source.from);
      if (drawRoom(wrapper, row, index === 0, index === model.body.length, room, model.columnCount)) resized = true;
    });
    if (woven && this.drawOldRows(wrapper, woven, model, rows, indicators, marks)) resized = true;
    return resized;
  }

  /** The original's rows, each above the one that replaced it. */
  private drawOldRows(wrapper: HTMLElement, woven: WovenTable, model: ParsedTable, rows: readonly (HTMLElement | null)[], indicators: boolean, marks: CellMarks[]): boolean {
    const places = new Map([model.header, ...model.body].map((source, index) => [source.from, rows[index]])), body = wrapper.querySelector("tbody");
    const enabled = tableCellPreviewEnabled(this.view), shared = JSON.stringify([indicators, enabled, columnAlignments(rows[0])]);
    const last = this.old.get(wrapper), now = new Map<string, { element: HTMLElement; cells: HTMLElement[] }>();
    let changed = false;
    const drawn = woven.rows.map(old => {
      const key = `${shared}${JSON.stringify([old.line, old.head, old.whole, old.cells])}`;
      let known = last?.get(key);
      if (!known?.element.isConnected) {
        const { row, cells } = createOldRow(wrapper.ownerDocument, old, rows[0], indicators);
        cells.forEach((cell, column) => {
          if (!this.showSource(cell, old.cells[column].ranges)) presentTableCell(cell, old.cells[column].value, enabled);
        });
        known = { element: old.head ? oldHead(row) : row, cells };
        changed = true;
      }
      now.set(key, known);
      known.cells.forEach((cell, column) => { if (old.cells[column].ranges.length > 0) marks.push({ cell, ranges: old.cells[column].ranges }); });
      return known.element;
    });
    const kept = new Set(drawn);
    for (const element of oldRows(wrapper)) if (!kept.has(element)) { element.remove(); changed = true; }
    // From the last one up, so that what each stands above is in its place.
    for (let index = drawn.length - 1; index >= 0; index--) {
      const { at, head } = woven.rows[index], follows = woven.rows[index + 1], parent = head ? wrapper.querySelector("table") : body;
      const next = head ? wrapper.querySelector("thead") : follows?.at === at && !follows.head ? drawn[index + 1] : places.get(at) ?? null;
      if (!parent || (drawn[index].parentNode === parent && drawn[index].nextSibling === next)) continue;
      parent.insertBefore(drawn[index], next);
      changed = true;
    }
    this.old.set(wrapper, now);
    return changed;
  }

  /** A change that rendering would hide shows the source of its cell, as it does in the text. */
  private showSource(cell: HTMLElement, ranges: readonly TextRange[]): boolean {
    const value = cell.dataset.sourceValue ?? "", enabled = tableCellPreviewEnabled(this.view);
    const key = `${ranges.map(({ from, to }) => `${from}-${to}`).join()} ${value}`;
    let known = this.hidden.get(cell);
    if (known?.key !== key) this.hidden.set(cell, known = { key, hides: ranges.length > 0 && cellHidesChange(value, ranges) });
    if ((cell.dataset.showsSource === "true") === known.hides) return false;
    if (known.hides) cell.dataset.showsSource = "true";
    else delete cell.dataset.showsSource;
    // The cell with the caret shows its source anyway.
    if (cell.ownerDocument.activeElement !== cell) { presentTableCell(cell, value, enabled); markCellLinks(this.view, cell); }
    return true;
  }

  /** Paints what lies over the cells. Places depend on the layout, so this runs again whenever that changes. */
  public paint(): void {
    const { view } = this, ranges: Range[] = [], rings = new Map<HTMLElement, CellRing[]>();
    const framed = cellRingsVisible(view, "--mlrt-diff-border"), fills = new Map<HTMLElement, RowRect[]>();
    for (const wrapper of this.mounted()) {
      placeRowBars(wrapper, view.scaleY);
      for (const { cell, ranges: changes } of this.drawn.get(wrapper)?.marks ?? []) {
        if (cell.dataset.composing === "true" || cell.closest(`.${TABLE_HIDDEN_ROW_CLASS}`)) continue;
        const own: Range[] = [];
        for (const { from, to } of changes) {
          const range = cellRangeForOffsets(cell, from, to);
          if (from === to) collectPlace(cell, range, rings);
          else if (range && !range.collapsed) {
            ranges.push(range);
            own.push(range);
            if (framed) collectCellRings(cell, range, rings, cell.classList.contains("mlrt-table-old-cell") ? "mlrt-diff-cell-frame mlrt-diff-old-frame" : "mlrt-diff-cell-frame");
          }
        }
        const rows = this.rowFills(cell, own);
        if (rows) fills.set(cell, rows);
      }
    }
    this.fillRows(fills);
    // Below what find and the word under the caret paint there.
    setCellHighlight(view, HIGHLIGHT, ranges, -3);
    syncCellRings(view, rings, LAYER, "mlrt-diff-cell-frame");
  }

  /** Null where the highlight paints the cell, which it does unless the text wraps at a display scale that splits a pixel between rows. */
  private rowFills(cell: HTMLElement, ranges: readonly Range[]): RowRect[] | null {
    const ratio = cell.ownerDocument.defaultView?.devicePixelRatio ?? 1, height = this.rowHeight();
    if (ranges.length === 0 || Number.isInteger(height * ratio)) return null;
    return cellRowFills(ranges.flatMap(range => Array.from(range.getClientRects())), { height, ...rowAround(cell) }, ratio);
  }

  private rowHeight(): number { return parseFloat(this.view.dom.style.getPropertyValue("--mlrt-row-height")) || 0; }

  /** As backgrounds of the cell, below its text and its selection, and without a change to what it contains. */
  private fillRows(fills: ReadonlyMap<HTMLElement, readonly RowRect[]>): void {
    const ratio = this.view.dom.ownerDocument.defaultView?.devicePixelRatio ?? 1, snap = (value: number): number => snapToDevicePixel(value, ratio);
    const placed = Array.from(fills, ([cell, rows]) => {
      const box = cell.getBoundingClientRect(), left = snap(box.left), top = snap(box.top);
      return { cell, image: rows.map(() => "linear-gradient(var(--mlrt-diff-rows-color) 0 100%)").join(), position: rows.map(row => `${row.left - left}px ${row.top - top}px`).join(), size: rows.map(row => `${row.right - row.left}px ${row.bottom - row.top}px`).join() };
    });
    for (const cell of this.filled.keys()) if (!fills.has(cell)) {
      delete cell.dataset.mlrtDiffRows;
      for (const name of ["image", "position", "size"]) cell.style.removeProperty(`--mlrt-diff-rows-${name}`);
    }
    const last = this.filled;
    this.filled = new Map(placed.map(({ cell, image, position, size }) => {
      const key = `${position} ${size}`;
      if (last.get(cell) !== key) {
        cell.dataset.mlrtDiffRows = "";
        cell.style.setProperty("--mlrt-diff-rows-image", image);
        cell.style.setProperty("--mlrt-diff-rows-position", position);
        cell.style.setProperty("--mlrt-diff-rows-size", size);
      }
      return [cell, key];
    }));
  }

  /** Where a change in a table is drawn: its rows, or the gap for rows that only the other side has. */
  public rowsOf(from: number, to: number, empty: boolean): HTMLElement[] {
    for (const wrapper of this.mounted()) {
      const model = getRenderedTableModel(wrapper);
      // Where rows are missing below the last one, the place is the start of the next line.
      if (!model || from > model.to + 1 || to < model.from || (!empty && from > model.to)) continue;
      const rows = [wrapper.querySelector<HTMLElement>("thead tr"), ...tableBodyRows(wrapper)];
      const sources = [model.header, ...model.body];
      if (empty) {
        const at = sources.findIndex(source => source.from >= from), row = at < 0 ? rows.at(-1) : rows[at];
        const gap = at < 0 ? gapBelow(wrapper) : row?.previousElementSibling;
        return gap instanceof HTMLElement && gap.classList.contains(TABLE_GAP_CLASS) ? [gap] : row ? [row] : [];
      }
      return rows.filter((row, index): row is HTMLElement => !!row && sources[index].from <= to && (index === 0 ? model.delimiter : sources[index]).to >= from);
    }
    return [];
  }
}

function toggle(element: HTMLElement, name: string, on: boolean): boolean {
  if (element.classList.contains(name) === on) return false;
  element.classList.toggle(name, on);
  return true;
}

/** The bars lie over the table, as wide as the ones between lines however wide the table is. */
function drawRowBars(wrapper: HTMLElement, hidden: Drawn["hidden"]): boolean {
  const bars = rowBars(wrapper);
  hidden.forEach(({ bar }, index) => {
    if (bars[index]) fillRegionBar(bars[index], bar);
    else wrapper.append(createRegionBar(wrapper.ownerDocument, bar));
  });
  for (const element of bars.slice(hidden.length)) element.remove();
  return bars.length !== hidden.length;
}

function placeRowBars(wrapper: HTMLElement, scale: number): void {
  const bars = rowBars(wrapper);
  if (bars.length === 0) return;
  const { top } = wrapper.getBoundingClientRect(), rows = wrapper.querySelectorAll(`.${BAR_ROW_CLASS}`);
  bars.forEach((bar, index) => { if (rows[index]) bar.style.top = `${(rows[index].getBoundingClientRect().top - top) / scale}px`; });
}

function rowBars(wrapper: HTMLElement): HTMLElement[] { return Array.from(wrapper.querySelectorAll<HTMLElement>(`:scope > .${REGION_BAR_CLASS}`)); }

function removeOldRows(wrapper: HTMLElement): boolean {
  const old = oldRows(wrapper);
  for (const element of old) element.remove();
  return old.length > 0;
}

function oldRows(wrapper: HTMLElement): HTMLElement[] { return Array.from(wrapper.querySelectorAll<HTMLElement>(`.mlrt-table-old-head, tbody > .${OLD_ROW_CLASS}`)); }

/** The rows of a header are counted, so the old one stands in a group of its own. */
function oldHead(row: HTMLElement): HTMLElement {
  const head = row.ownerDocument.createElement("tfoot");
  head.className = "mlrt-table-old-head";
  head.append(row);
  return head;
}

function columnAlignments(header: HTMLElement | null): string[] {
  return Array.from(header?.querySelectorAll<HTMLElement>(":scope > .mlrt-table-cell") ?? [], cell => cell.style.textAlign);
}

/** Looks like a row of the original's table and is no cell to the editor: nothing can be typed or selected in it. */
function createOldRow(doc: Document, { line, head, whole, cells }: OldRow, header: HTMLElement | null, indicators: boolean): { row: HTMLElement; cells: HTMLElement[] } {
  const row = doc.createElement("tr"), number = doc.createElement("td"), aligned = header?.querySelectorAll<HTMLElement>(":scope > .mlrt-table-cell");
  row.className = `${TABLE_GAP_CLASS} ${OLD_ROW_CLASS} mlrt-diff-line`;
  row.classList.toggle("mlrt-diff-whole", whole);
  row.classList.toggle("mlrt-diff-signed-row", indicators);
  row.contentEditable = "false";
  number.className = "mlrt-table-old-number";
  number.dataset.originalLine = `${line}`;
  const own = cells.map(({ value, changed }, column) => {
    const cell = doc.createElement(head ? "th" : "td");
    cell.className = "mlrt-table-old-cell";
    cell.classList.toggle("mlrt-diff-cell", changed && !whole);
    cell.dataset.sourceValue = value;
    cell.style.textAlign = aligned?.[column]?.style.textAlign ?? "";
    return cell;
  });
  row.append(number, ...own);
  return { row, cells: own };
}

function gapBelow(wrapper: HTMLElement): Element | null {
  const last = wrapper.querySelector("tbody")?.lastElementChild ?? null;
  return last?.classList.contains(TABLE_GAP_CLASS) ? last : null;
}

function drawRoom(wrapper: HTMLElement, row: HTMLTableRowElement, header: boolean, last: boolean, room: RowRoom | undefined, columns: number): boolean {
  let resized = false;
  const height = room?.least ? `${room.least}px` : "";
  if (row.style.height !== height) { row.style.height = height; resized = true; }
  const gap = (element: Element | null, size: number, insert: (gap: HTMLElement) => void): void => {
    const current = element instanceof HTMLElement && element.classList.contains(TABLE_GAP_CLASS) && !element.classList.contains(OLD_ROW_CLASS) ? element : null;
    if (!size) {
      if (current) { current.remove(); resized = true; }
      return;
    }
    const target = current ?? createGap(row.ownerDocument, columns);
    if (target.style.height !== `${size}px`) { target.style.height = `${size}px`; resized = true; }
    if (!current) { insert(target); resized = true; }
  };
  if (!header) gap(row.previousElementSibling, room?.above ?? 0, element => row.before(element));
  if (last) gap(gapBelow(wrapper), room?.below ?? 0, element => wrapper.querySelector("tbody")?.append(element));
  return resized;
}

function createGap(doc: Document, columns: number): HTMLElement {
  const row = doc.createElement("tr"), number = doc.createElement("td"), gap = doc.createElement("td");
  row.className = TABLE_GAP_CLASS;
  row.setAttribute("aria-hidden", "true");
  row.contentEditable = "false";
  number.className = "mlrt-table-gap-number";
  gap.className = "mlrt-diff-gap";
  gap.colSpan = columns;
  row.append(number, gap);
  return row;
}

/** A bar where only the other side has characters. */
function collectPlace(cell: HTMLElement, range: Range | null, rings: Map<HTMLElement, CellRing[]>): void {
  const scroll = cell.closest<HTMLElement>(".mlrt-table-scroll");
  if (!scroll) return;
  const origin = scroll.getBoundingClientRect(), text = range?.getClientRects()[0];
  const { above, below } = rowAround(cell);
  let left = text?.left, top = text && text.top - above, height = text && text.height + above + below;
  if (left === undefined || top === undefined || !height) {
    // A cell without text.
    const box = cell.getBoundingClientRect(), style = getComputedStyle(cell);
    left = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
    top = box.top + parseFloat(style.borderTopWidth);
    height = parseFloat(style.lineHeight) || box.height;
  }
  const list = rings.get(scroll) ?? [];
  rings.set(scroll, list);
  list.push({ left: left - origin.left + scroll.scrollLeft, top: top - origin.top + scroll.scrollTop, width: 3, height, className: cell.classList.contains("mlrt-table-old-cell") ? "mlrt-diff-cell-missing mlrt-diff-old-missing" : "mlrt-diff-cell-missing" });
}
