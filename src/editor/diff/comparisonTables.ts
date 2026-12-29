import type { StateField } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { TextRange } from "../../shared/diffModel";
import { cellDisplayOffset, ParsedCell, ParsedTable } from "../../shared/tableModel";
import { affectsCellHighlights, CellRing, cellRingsVisible, collectCellRings, setCellHighlight, syncCellRings } from "../cellHighlight";
import { cellRangeForOffsets } from "../table/cellSelection";
import { cellHidesChange } from "../table/markdownCellPresentation";
import { presentTableCell, tableCellPreviewEnabled } from "../table/tableCellPresentation";
import { synchronizeTableLayoutNow } from "../table/tableLayout";
import { getRenderedTableModel, TABLE_GAP_CLASS, TABLE_WIDGET_SELECTOR, tableBodyRows } from "../table/tableWidgetState";
import { blockAt, changeWithin, ComparisonValue, RowRoom, SideTable } from "./comparisonField";

const HIGHLIGHT = "mlrt-diff-cell-text";
const LAYER = "mlrt-diff-cell-marks";

/** Changed characters of one cell, in offsets into the text it holds for editing. */
interface CellMarks { cell: HTMLElement; ranges: TextRange[] }
type Drawn = Pick<ComparisonValue, "blocks" | "tables" | "rooms" | "indicators"> & { model: ParsedTable; marks: CellMarks[] };

/**
 * Draws one side of a comparison into its rendered tables: the colors of rows and cells, the
 * changed characters, and the room that keeps rows level. The tables keep their own elements.
 */
export class ComparisonTables {
  private readonly drawn = new WeakMap<HTMLElement, Drawn>();
  /** Reading a cell's syntax takes a parser, and typing anywhere asks again for every cell. */
  private readonly hidden = new WeakMap<HTMLElement, { key: string; hides: boolean }>();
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
    const { view } = this, { blocks, tables, rooms, indicators } = view.state.field(this.field);
    let resized = false;
    for (const wrapper of this.mounted()) {
      const model = getRenderedTableModel(wrapper), last = this.drawn.get(wrapper);
      if (!model || model.to > view.state.doc.length) continue;
      if (last && last.model === model && last.blocks === blocks && last.tables === tables && last.rooms === rooms && last.indicators === indicators) continue;
      const drawn: Drawn = { blocks, tables, rooms, indicators, model, marks: [] };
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
  private drawTable(wrapper: HTMLElement, { blocks, tables, rooms, indicators, model, marks }: Drawn): boolean {
    const table = tables.find(({ from }) => from === model.from), alone = new Set(table?.rows), columns = new Set(table?.columns);
    const roomAt = new Map(rooms.filter(({ at }) => at >= model.from && at <= model.to).map(room => [room.at, room]));
    const header = wrapper.querySelector<HTMLTableRowElement>("thead tr"), rows = [header, ...tableBodyRows(wrapper)];
    let resized = false;
    [model.header, ...model.body].forEach((source, index) => {
      const row = rows[index];
      if (!row) return;
      // The row of dashes below the header is not drawn, so the header stands for it.
      const dashes = index === 0 ? model.delimiter : undefined;
      const block = blockAt(blocks, source.from, (dashes ?? source).to);
      const whole = table ? alone.has(source.from) : !!block?.whole && block.from <= source.from;
      row.classList.toggle("mlrt-diff-line", !!block);
      row.classList.toggle("mlrt-diff-whole", whole);
      row.classList.toggle("mlrt-diff-signed-row", !!block && indicators);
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
    return resized;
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
    if (cell.ownerDocument.activeElement !== cell) presentTableCell(cell, value, enabled);
    return true;
  }

  /** Paints what lies over the cells. Places depend on the layout, so this runs again whenever that changes. */
  public paint(): void {
    const { view } = this, ranges: Range[] = [], rings = new Map<HTMLElement, CellRing[]>();
    const framed = cellRingsVisible(view, "--mlrt-diff-border");
    for (const wrapper of this.mounted()) {
      for (const { cell, ranges: changes } of this.drawn.get(wrapper)?.marks ?? []) {
        if (cell.dataset.composing === "true") continue;
        for (const { from, to } of changes) {
          const range = cellRangeForOffsets(cell, from, to);
          if (from === to) collectPlace(cell, range, rings);
          else if (range && !range.collapsed) {
            ranges.push(range);
            if (framed) collectCellRings(cell, range, rings, "mlrt-diff-cell-frame");
          }
        }
      }
    }
    // Below what find and the word under the caret paint there.
    setCellHighlight(view, HIGHLIGHT, ranges, -3);
    syncCellRings(view, rings, LAYER, "mlrt-diff-cell-frame");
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

function changedCell(table: SideTable, { start, end }: ParsedCell): SideTable["cells"][number] | undefined {
  const { cells } = table;
  let low = 0, high = cells.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cells[middle].to < start) low = middle + 1;
    else high = middle;
  }
  return low < cells.length && cells[low].from >= start && cells[low].from <= end ? cells[low] : undefined;
}

function displayRanges(own: ParsedCell, change: SideTable["cells"][number]): TextRange[] {
  const text = own.raw.trim(), start = text ? own.start + own.raw.indexOf(text) : change.from;
  return change.inner.map(({ from, to }) => {
    const at = cellDisplayOffset(text, Math.max(0, from - start));
    return { from: at, to: from === to ? at : cellDisplayOffset(text, Math.max(0, to - start), true) };
  });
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
    const current = element instanceof HTMLElement && element.classList.contains(TABLE_GAP_CLASS) ? element : null;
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
  let left = text?.left, top = text?.top, height = text?.height;
  if (left === undefined || top === undefined || !height) {
    // A cell without text.
    const box = cell.getBoundingClientRect(), style = getComputedStyle(cell);
    left = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
    top = box.top + parseFloat(style.borderTopWidth);
    height = parseFloat(style.lineHeight) || box.height;
  }
  const list = rings.get(scroll) ?? [];
  rings.set(scroll, list);
  list.push({ left: left - origin.left + scroll.scrollLeft, top: top - origin.top + scroll.scrollTop, width: 3, height, className: "mlrt-diff-cell-missing" });
}
