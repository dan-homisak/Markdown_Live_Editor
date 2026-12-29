import { ChangeDesc, EditorSelection, EditorState, Extension, Prec, Range, RangeSet, SelectionRange, StateEffect, StateField, Text } from "@codemirror/state";
import { Command, Decoration, DecorationSet, EditorView, GutterMarker, gutterLineClass, WidgetType, keymap } from "@codemirror/view";
import { hiddenLines, joinLinesByText, keysPassHiddenLines } from "../hiddenLines";
import { DocumentDiff, TextRange } from "../../shared/diffModel";
import type { TableDiff } from "../../shared/tableDiff";
import { getParsedTables } from "../../shared/tableModel";
import { changedSource, revealedSource } from "../markdown/sourceReveal";
import { RegionBar, RegionBarWidget, sameBar } from "./regionBar";
import { selectionInWholePixels } from "../selectionMeasure";
import { createCaretLine } from "./caretLine";
import { createRowEnds } from "./rowEnds";
import type { WovenTable } from "./wovenTables";

export type ComparisonSide = "original" | "modified";

/** One changed block as one editor sees it, in offsets, so that it follows edits until the next diff. */
export interface SideBlock {
  /** From the start of the first line to the end of the last. Where the other side's lines would go when `empty`. */
  from: number;
  to: number;
  /** This side has no lines in the block. */
  empty: boolean;
  /** The other side has none, so the lines are new or gone as a whole. */
  whole: boolean;
  inner: readonly TextRange[];
}

/** Space that keeps the two sides level: before the line at `at`, or below the last line. */
export interface Filler { at: number; below: boolean; height: number }

/** One of two paired tables as its editor sees it, in offsets like the blocks. */
export interface SideTable {
  from: number;
  to: number;
  /** Columns the other side lacks. */
  columns: readonly number[];
  /** The starts of rows the other side lacks. */
  rows: readonly number[];
  /** Cells that differ, by their text without the padding. */
  cells: readonly (TextRange & { inner: readonly TextRange[] })[];
}

/** Room in a rendered table that keeps its rows level with the other side's. `at` is where the row starts. */
export interface RowRoom { at: number; least: number; above: number; below: number }

/** What one side of the inline view shows besides its own changes. */
export interface InlineSide {
  /** The original's lines and tables that stand above their replacement. Everything else of it is hidden. */
  shown: readonly TextRange[];
  /** The original's tables whose old rows stand in the modified table. They take no room. */
  taken: readonly TextRange[];
  /** Those rows, on the modified side. */
  woven: readonly WovenTable[];
}

/** Lines this side leaves out, from the start of the first to the end of the last. Rows of a table the table leaves out itself. */
export interface HiddenLines extends TextRange { inTable: boolean; bar: RegionBar }

/** Stretches without a change, and what of them is hidden. */
export interface SideRegions { hidden: readonly HiddenLines[]; regions: readonly TextRange[] }

export interface ComparisonValue {
  blocks: readonly SideBlock[];
  tables: readonly SideTable[];
  rooms: readonly RowRoom[];
  fillers: readonly Filler[];
  revealed: readonly TextRange[];
  /** Whether changed lines carry a + or a -. */
  indicators: boolean;
  /** Null while the sides stand beside each other. */
  inline: InlineSide | null;
  hidden: readonly HiddenLines[];
  regions: readonly TextRange[];
  /** The bars that stand for hidden lines. */
  bars: DecorationSet;
  /** The shading of lines that could be hidden. */
  unchanged: DecorationSet;
  decorations: DecorationSet;
  /** The characters that changed, around every other mark, so that each change is one box with the font of its line. */
  text: DecorationSet;
  gutter: RangeSet<GutterMarker>;
}

export const setComparisonDiff = StateEffect.define<{ diff: DocumentDiff; indicators: boolean; inline?: InlineSide }>();
export const setComparisonRegions = StateEffect.define<SideRegions>();
export const setComparisonFillers = StateEffect.define<readonly Filler[]>();
export const setComparisonRooms = StateEffect.define<readonly RowRoom[]>();

export function sideBlocks(doc: Text, diff: DocumentDiff, side: ComparisonSide): SideBlock[] {
  const other = side === "original" ? "modified" : "original";
  return diff.blocks.map(block => {
    const lines = block[side], empty = lines.start === lines.end;
    const from = lines.start > doc.lines ? doc.length : doc.line(lines.start).from;
    return {
      from,
      to: empty ? from : doc.line(Math.min(doc.lines, lines.end - 1)).to,
      empty,
      whole: block[other].start === block[other].end,
      inner: block.inner.map(change => change[side]),
    };
  });
}

export function sideTables(doc: Text, tables: readonly TableDiff[], side: ComparisonSide): SideTable[] {
  const own = side === "original" ? 0 : 1;
  return tables.map(table => {
    // The body starts below the header and the dashes.
    const lines = table[side], startOf = (row: number): number => doc.line(lines.start + 2 + row).from;
    const alone = (matches: TableDiff["rows"]): number[] => matches.flatMap(match => match[own] !== null && match[1 - own] === null ? [match[own]!] : []);
    return {
      from: doc.line(lines.start).from,
      to: doc.line(lines.end - 1).to,
      columns: alone(table.columns),
      rows: alone(table.rows).map(startOf),
      cells: table.cells.flatMap(cell => cell[side] ? [{ ...cell[side], inner: cell.inner.map(change => change[side]) }] : []),
    };
  });
}

/** Whether a table still has rows on the other side to be level with. One without a change can only need higher rows. */
function hasPartner({ at, above, below }: RowRoom, blocks: readonly SideBlock[], tables: readonly SideTable[]): boolean {
  if (tables.some(({ from, to }) => at >= from && at <= to)) return true;
  return above === 0 && below === 0 && !blockAt(blocks, at, at);
}

/** What was typed at its edges belongs to a range, and to a change inside it does not. */
function mapWide<T extends TextRange & { inner: readonly TextRange[] }>(range: T, changes: ChangeDesc): T {
  const from = changes.mapPos(range.from, -1);
  return { ...range, from, to: Math.max(from, changes.mapPos(range.to, 1)),
    inner: range.inner.map(inner => {
      const start = changes.mapPos(inner.from, 1);
      return { from: start, to: Math.max(start, changes.mapPos(inner.to, -1)) };
    }) };
}

function mapTable(table: SideTable, changes: ChangeDesc): SideTable {
  return { from: changes.mapPos(table.from, 1), to: changes.mapPos(table.to, 1), columns: table.columns,
    rows: table.rows.map(at => changes.mapPos(at, 1)), cells: table.cells.map(cell => mapWide(cell, changes)) };
}

function mapInline({ shown, taken, woven }: InlineSide, changes: ChangeDesc): InlineSide {
  const mapRange = ({ from, to }: TextRange): TextRange => ({ from: changes.mapPos(from, 1), to: changes.mapPos(to, 1) });
  const mapPlace = <T extends { at: number }>(place: T): T => ({ ...place, at: changes.mapPos(place.at, 1) });
  return { shown: shown.map(mapRange), taken: taken.map(mapRange), woven: woven.map(table => ({ from: changes.mapPos(table.from, 1), to: changes.mapPos(table.to, 1),
    // Below the last row there is no row to stay with.
    rows: table.rows.map(row => row.at > table.to ? { ...row, at: changes.mapPos(table.to, 1) + 1 } : mapPlace(row)), numbers: table.numbers.map(mapPlace) })) };
}

/** Only whole lines are hidden. A line that was joined with one on show is on show from then on. */
export function mapHidden(doc: Text, hidden: readonly HiddenLines[], changes: ChangeDesc): HiddenLines[] {
  return hidden.flatMap(lines => {
    let from = changes.mapPos(lines.from, 1), to = changes.mapPos(lines.to, -1);
    const first = doc.lineAt(from), last = doc.lineAt(Math.max(from, to));
    if (first.from < from) from = first.to + 1;
    if (last.to > to) to = last.from - 1;
    // Where all of it was deleted, what is left is an empty line of the text around it.
    const kept = from < to || (from === to && lines.from === lines.to);
    return kept && to <= doc.length ? [{ ...lines, from, to }] : [];
  });
}

export function sameRegions(a: SideRegions, b: SideRegions): boolean {
  return a.hidden.length === b.hidden.length && a.regions.length === b.regions.length &&
    a.regions.every(({ from, to }, index) => from === b.regions[index].from && to === b.regions[index].to) &&
    a.hidden.every(({ from, to, inTable, bar }, index) => { const other = b.hidden[index]; return from === other.from && to === other.to && inTable === other.inTable && sameBar(bar, other.bar); });
}

function drawBars(hidden: readonly HiddenLines[]): DecorationSet {
  return Decoration.set(hidden.filter(({ inTable }) => !inTable).map(({ from, to, bar }) => Decoration.replace({ widget: new RegionBarWidget(bar), block: true }).range(from, to)), true);
}

/** Changes that can touch hidden syntax in a line both sides have; whole lines are colored throughout. */
export function revealedRanges(blocks: readonly SideBlock[]): TextRange[] {
  return blocks.flatMap(block => block.whole || block.empty ? [] : [...block.inner]);
}

/** The changed block with lines in this stretch, if there is one. */
export function blockAt(blocks: readonly SideBlock[], from: number, to: number): SideBlock | undefined {
  let low = 0, high = blocks.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (blocks[middle].to < from) low = middle + 1;
    else high = middle;
  }
  for (; low < blocks.length && blocks[low].from <= to; low++) if (!blocks[low].empty) return blocks[low];
  return undefined;
}

/** Whether a change touches this piece of a changed block. One that ends where the piece starts does not. */
export function changeWithin(block: SideBlock, from: number, to: number): boolean {
  let low = 0, high = block.inner.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (block.inner[middle].to < from) low = middle + 1;
    else high = middle;
  }
  for (; low < block.inner.length && block.inner[low].from <= to; low++) {
    const change = block.inner[low];
    // An empty one marks text that only the other side has, here or at either end.
    if (change.from === change.to || (change.from < to && change.to > from)) return true;
  }
  return false;
}

class FillerWidget extends WidgetType {
  public constructor(private readonly height: number, private readonly inline: boolean) { super(); }
  public override eq(other: FillerWidget): boolean { return other.height === this.height && other.inline === this.inline; }
  public override get estimatedHeight(): number { return this.height; }
  public override toDOM(view: EditorView): HTMLElement {
    const element = view.dom.ownerDocument.createElement("div");
    element.className = this.className;
    element.setAttribute("aria-hidden", "true");
    element.style.height = `${this.height}px`;
    return element;
  }
  /** In the inline view the room is where the other side's lines show, so it has no stripes. */
  private get className(): string { return this.inline ? "mlrt-diff-room" : "mlrt-diff-filler"; }
  public override updateDOM(element: HTMLElement): boolean {
    element.className = this.className;
    element.style.height = `${this.height}px`;
    return true;
  }
  public override ignoreEvent(): boolean { return true; }
}

/** Where the other side has characters that this side lacks: a bar that takes no room. And the end of a line whose break changed. */
class PlaceWidget extends WidgetType {
  public constructor(private readonly className: string) { super(); }
  public override eq(other: PlaceWidget): boolean { return other.className === this.className; }
  public override toDOM(view: EditorView): HTMLElement {
    const element = view.dom.ownerDocument.createElement("span");
    element.className = this.className;
    element.setAttribute("aria-hidden", "true");
    return element;
  }
}

class ChangedLineMarker extends GutterMarker {
  public constructor(public override readonly elementClass: string) { super(); }
  public override eq(other: ChangedLineMarker): boolean { return other.elementClass === this.elementClass; }
}

const changedText = Decoration.mark({ class: "mlrt-diff-text" });
const missingText = Decoration.widget({ widget: new PlaceWidget("mlrt-diff-missing"), side: -1 });
const lineBreak = Decoration.widget({ widget: new PlaceWidget("mlrt-diff-line-break"), side: 1 });
const changedLine = Decoration.line({ class: "mlrt-diff-line" });
const wholeLine = Decoration.line({ class: "mlrt-diff-line mlrt-diff-whole" });
const shownLine = Decoration.line({ class: "mlrt-diff-shown" });
const unchangedLine = Decoration.line({ class: "mlrt-diff-unchanged" });
const plainNumber = new ChangedLineMarker("mlrt-diff-number");
const signedNumber = new ChangedLineMarker("mlrt-diff-number mlrt-diff-signed");

function build(state: EditorState, blocks: readonly SideBlock[], fillers: readonly Filler[], indicators: boolean, inline: InlineSide | null, side: ComparisonSide): Pick<ComparisonValue, "decorations" | "text" | "gutter"> {
  const decorations: Range<Decoration>[] = [], text: Range<Decoration>[] = [], gutter: Range<GutterMarker>[] = [];
  const { doc } = state, tables = getParsedTables(doc);
  // A rendered table owns its source. Its rows are colored in the table itself.
  let nextTable = 0;
  const inTable = (position: number): boolean => {
    while (nextTable < tables.length && tables[nextTable].to < position) nextTable++;
    return nextTable < tables.length && tables[nextTable].from <= position;
  };
  for (const { from, to } of inline?.shown ?? []) {
    for (let line = doc.lineAt(from); ; line = doc.line(line.number + 1)) {
      decorations.push(shownLine.range(line.from));
      if (line.to >= to || line.number === doc.lines) break;
    }
  }
  for (const block of blocks) {
    if (block.empty) continue;
    // Above other lines, a removed one has the strong color only behind its text, as in the stock diff: not to the end of the
    // row, and no bar where text was added.
    const above = !!inline && side === "original", whole = block.whole && !above;
    // Lines and changes are both in order, so each line goes on where the last one stopped.
    let first = 0;
    for (let line = doc.lineAt(block.from); ; line = doc.line(line.number + 1)) {
      if (!inTable(line.from)) {
        decorations.push((whole ? wholeLine : changedLine).range(line.from));
        gutter.push((indicators ? signedNumber : plainNumber).range(line.from));
        if (block.whole && !whole && line.from < line.to) text.push(changedText.range(line.from, line.to));
        if (!block.whole) {
          while (first < block.inner.length && block.inner[first].to < line.from) first++;
          for (let index = first; index < block.inner.length && block.inner[index].from <= line.to; index++) {
            const range = block.inner[index];
            if (range.from === range.to) {
              if (!above) decorations.push(missingText.range(range.from));
            } else {
              const from = Math.max(range.from, line.from), to = Math.min(range.to, line.to);
              if (from < to) text.push(changedText.range(from, to));
              if (range.to > line.to && !above) decorations.push(lineBreak.range(line.to));
            }
          }
        }
      }
      if (line.to >= block.to || line.number === doc.lines) break;
    }
  }
  for (const filler of fillers) {
    decorations.push(Decoration.widget({ widget: new FillerWidget(filler.height, !!inline), block: true, side: filler.below ? 1 : -1 })
      .range(filler.at));
  }
  return { decorations: Decoration.set(decorations, true), text: Decoration.set(text, true), gutter: RangeSet.of(gutter, true) };
}

function shadeUnchanged(doc: Text, regions: readonly TextRange[]): DecorationSet {
  return Decoration.set(regions.flatMap(({ from, to }) => {
    const lines: Range<Decoration>[] = [];
    for (let line = doc.lineAt(from); ; line = doc.line(line.number + 1)) {
      lines.push(unchangedLine.range(line.from));
      if (line.to >= to || line.number === doc.lines) return lines;
    }
  }));
}

/** Everything one side of a comparison shows on top of the ordinary editor. */
export function createComparisonField(side: ComparisonSide): { field: StateField<ComparisonValue>; extension: Extension } {
  const field = StateField.define<ComparisonValue>({
    create: () => ({ blocks: [], tables: [], rooms: [], fillers: [], revealed: [], indicators: true, inline: null, hidden: [], regions: [], bars: Decoration.none, unchanged: Decoration.none, decorations: Decoration.none, text: Decoration.none, gutter: RangeSet.empty }),
    update(value, transaction) {
      let { blocks, tables, rooms, fillers, revealed, indicators, inline, hidden, regions, bars, unchanged } = value, rebuild = false;
      if (transaction.docChanged) {
        blocks = blocks.map(block => mapWide(block, transaction.changes));
        tables = tables.map(table => mapTable(table, transaction.changes));
        rooms = rooms.map(room => ({ ...room, at: transaction.changes.mapPos(room.at, 1) }));
        fillers = fillers.map(filler => ({ ...filler, at: transaction.changes.mapPos(filler.at, filler.below ? 1 : -1) }));
        revealed = revealedRanges(blocks);
        inline = inline && mapInline(inline, transaction.changes);
        if (regions.length > 0) {
          hidden = mapHidden(transaction.state.doc, hidden, transaction.changes);
          regions = regions.map(({ from, to }) => ({ from: transaction.changes.mapPos(from, 1), to: transaction.changes.mapPos(to, -1) })).map(({ from, to }) => ({ from, to: Math.max(from, to) }));
          bars = drawBars(hidden);
          unchanged = unchanged.map(transaction.changes);
        }
        rebuild = true;
      }
      for (const effect of transaction.effects) {
        if (effect.is(setComparisonDiff)) {
          blocks = sideBlocks(transaction.state.doc, effect.value.diff, side);
          tables = sideTables(transaction.state.doc, effect.value.diff.tables ?? [], side);
          rooms = rooms.filter(room => hasPartner(room, blocks, tables));
          indicators = effect.value.indicators;
          inline = effect.value.inline ?? null;
          revealed = revealedRanges(blocks);
          rebuild = true;
        } else if (effect.is(setComparisonFillers)) {
          fillers = effect.value;
          rebuild = true;
        } else if (effect.is(setComparisonRooms)) {
          rooms = effect.value;
        } else if (effect.is(setComparisonRegions)) {
          ({ hidden, regions } = effect.value);
          bars = drawBars(hidden);
          unchanged = shadeUnchanged(transaction.state.doc, regions);
        }
      }
      // Rooms are drawn in the tables themselves and take no part in the decorations.
      if (!rebuild) return rooms === value.rooms && hidden === value.hidden && regions === value.regions ? value : { ...value, rooms, hidden, regions, bars, unchanged };
      // A mapped filler can end up inside a line; it returns to a line's edge until it is measured again.
      const { doc } = transaction.state;
      const settled = fillers.map(filler => ({ ...filler, at: filler.below ? doc.length : doc.lineAt(filler.at).from }));
      return { blocks, tables, rooms, fillers: settled, revealed, indicators, inline, hidden, regions, bars, unchanged, ...build(transaction.state, blocks, settled, indicators, inline, side) };
    },
    provide: self => [
      EditorView.decorations.from(self, value => value.decorations),
      EditorView.outerDecorations.from(self, value => value.text),
      EditorView.decorations.from(self, value => value.unchanged),
      // Hidden tables have a block of their own, which starts where the bar can start as well.
      Prec.highest(EditorView.decorations.from(self, value => value.bars)),
      gutterLineClass.from(self, value => value.gutter),
      revealedSource.from(self, value => value.revealed),
      changedSource.from(self, value => value.blocks),
      hiddenLines.from(self, value => value.hidden),
    ],
  });
  const keepInView = EditorState.transactionFilter.of(transaction => {
    if (!transaction.selection || transaction.docChanged) return transaction;
    const inline = transaction.startState.field(field, false)?.inline;
    if (side !== "original" || !inline) return transaction;
    const { selection } = transaction, ranges = selection.ranges.map(range => withinShown(range, inline.shown, transaction.startState.selection.main.head));
    if (ranges.every((range, index) => range.eq(selection.ranges[index]))) return transaction;
    return [transaction, { selection: EditorSelection.create(ranges, selection.mainIndex), sequential: true }];
  });
  /** Up and down go to the next line that shows. Left to the browser, the caret would look for one anywhere in the page. */
  const vertical = (forward: boolean, extend: boolean): Command => view => {
    const inline = view.state.field(field, false)?.inline;
    if (side !== "original" || !inline) return false;
    const { main } = view.state.selection, place = inline.shown.find(({ from, to }) => from <= main.head && to >= main.head);
    if (!place) return true;
    const moved = view.moveVertically(main, forward), beyond = forward ? moved.head <= main.head || moved.head > place.to : moved.head >= main.head || moved.head < place.from;
    const head = beyond ? forward ? place.to : place.from : moved.head;
    view.dispatch({ selection: EditorSelection.single(extend ? main.anchor : head, head), scrollIntoView: true, userEvent: "select" });
    return true;
  };
  const keys = Prec.highest(keymap.of([
    { key: "ArrowUp", run: vertical(false, false), shift: vertical(false, true) },
    { key: "ArrowDown", run: vertical(true, false), shift: vertical(true, true) },
  ]));
  return { field, extension: [field, createRowEnds(), createCaretLine(), selectionInWholePixels.of(true), keepInView, keysPassHiddenLines(), joinLinesByText(), keys, EditorView.editorAttributes.of({ class: `mlrt-diff-side mlrt-diff-${side}` })] };
}

/** In the inline view most of the original does not show. What is selected in it stays within lines that do. */
function withinShown(range: SelectionRange, shown: readonly TextRange[], caret: number): SelectionRange {
  const at = (position: number): TextRange | undefined => shown.find(({ from, to }) => from <= position && to >= position);
  const current = at(caret), own = at(range.anchor);
  const everything = !!current && own !== current && !range.empty && range.from <= current.from && range.to >= current.to;
  const place = everything ? current : own ?? current;
  if (!place) return EditorSelection.cursor(range.anchor);
  const clamp = (position: number): number => Math.max(place.from, Math.min(place.to, position)), anchor = clamp(range.anchor), head = clamp(range.head);
  return anchor === range.anchor && head === range.head ? range : EditorSelection.range(anchor, head);
}
