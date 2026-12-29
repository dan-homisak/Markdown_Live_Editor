import type { DiffBlock, LineRange } from "../../shared/diffModel";
import type { TableDiff } from "../../shared/tableDiff";
import type { LineSpan, Segment } from "./alignment";

/** A changed piece of the inline view: the original's lines stand above the modified ones. */
export interface InlinePiece {
  original: LineSpan;
  modified: LineSpan;
  /** The modified table takes the old rows in, so the original's is not shown. */
  table?: TableDiff;
}

/** Whether old rows can stand in the modified table: every column has its partner, in the same place. */
export function isWoven({ columns }: TableDiff): boolean {
  return columns.every(([original, modified], index) => original === index && modified === index);
}

/**
 * Cuts the changes into pieces that can stand above each other. There is no room for text inside a
 * rendered table. So a table takes in the old rows, or the piece grows until it has whole tables only.
 * The ranges of tables are in order and may include the woven ones.
 */
export function inlinePieces(blocks: readonly DiffBlock[], tables: readonly TableDiff[], originalTables: readonly LineRange[], modifiedTables: readonly LineRange[]): InlinePiece[] {
  const woven = tables.filter(table => isWoven(table) && blocks.some(block => meets(block.original, table.original) || meets(block.modified, table.modified)));
  const own = (ranges: readonly LineRange[], side: "original" | "modified"): LineRange[] => {
    const taken = new Set(woven.map(table => table[side].start));
    return ranges.filter(({ start }) => !taken.has(start));
  };
  const old = own(originalTables, "original"), now = own(modifiedTables, "modified"), result: InlinePiece[] = [];
  for (const raw of cut(blocks, woven)) {
    let piece = raw.table ? raw : grown(raw, old, now);
    // A piece that grew over earlier ones takes them in. Between them both sides have the same lines, so it starts where the first did.
    for (let last = result.at(-1); last && !last.table && !piece.table && (piece.original.from < last.original.to || piece.modified.from < last.modified.to); last = result.at(-1)) {
      result.pop();
      const to = { original: Math.max(last.original.to, piece.original.to), modified: Math.max(last.modified.to, piece.modified.to) };
      piece = grown({ original: { from: last.original.from, to: to.original }, modified: { from: last.modified.from, to: to.modified } }, old, now);
    }
    result.push(piece);
  }
  return result;
}

/** The stretches of the whole document. `end` is the line after the last one of each side. */
export function inlineSegments(pieces: readonly InlinePiece[], end: readonly [number, number]): Segment[] {
  const segments: Segment[] = [];
  let original = 1, modified = 1;
  const unchanged = (to: number, toModified: number): void => {
    if (original < to || modified < toModified) segments.push({ original: { from: original, to }, modified: { from: modified, to: toModified }, changed: false });
  };
  for (const piece of pieces) {
    unchanged(piece.original.from, piece.modified.from);
    segments.push({ original: piece.original, modified: piece.modified, changed: true, inline: piece.table ? "woven" : "stacked" });
    ({ original: { to: original }, modified: { to: modified } } = piece);
  }
  unchanged(end[0], end[1]);
  return segments;
}

/** Blocks without what lies in woven tables, and those tables, in order. Blocks are made of the parts beside and in paired tables, so both sides are cut at the same places. */
function cut(blocks: readonly DiffBlock[], woven: readonly TableDiff[]): InlinePiece[] {
  const result: InlinePiece[] = [];
  const push = (from: readonly [number, number], to: readonly [number, number]): void => {
    if (from[0] < to[0] || from[1] < to[1]) result.push({ original: { from: from[0], to: Math.max(from[0], to[0]) }, modified: { from: from[1], to: Math.max(from[1], to[1]) } });
  };
  let next = 0;
  /** Everything of the changes up to here is in the result. */
  let done: readonly [number, number] = [1, 1];
  const add = (table: TableDiff): void => {
    result.push({ original: { from: table.original.start, to: table.original.end }, modified: { from: table.modified.start, to: table.modified.end }, table });
    done = [table.original.end, table.modified.end];
  };
  for (const { original, modified } of blocks) {
    let from: readonly [number, number] = [original.start, modified.start];
    for (; next < woven.length && (woven[next].original.start < original.end || woven[next].modified.start < modified.end); next++) {
      const table = woven[next];
      if (table.original.end > from[0] || table.modified.end > from[1]) push(from, [table.original.start, table.modified.start]);
      add(table);
      from = done;
    }
    from = [Math.max(from[0], done[0]), Math.max(from[1], done[1])];
    push(from, [original.end, modified.end]);
  }
  return result;
}

/** The piece with every table it touches on either side as a whole. Around a change both sides have the same lines. */
function grown(piece: InlinePiece, originalTables: readonly LineRange[], modifiedTables: readonly LineRange[]): InlinePiece {
  let { original, modified } = piece;
  for (;;) {
    const old = withTables(original, originalTables), now = withTables(modified, modifiedTables);
    const up = Math.max(original.from - old.from, modified.from - now.from), down = Math.max(old.to - original.to, now.to - modified.to);
    if (up === 0 && down === 0) return { original, modified };
    original = { from: Math.max(1, original.from - up), to: original.to + down };
    modified = { from: Math.max(1, modified.from - up), to: modified.to + down };
  }
}

function withTables(span: LineSpan, tables: readonly LineRange[]): LineSpan {
  let low = 0, high = tables.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (tables[middle].end <= span.from) low = middle + 1;
    else high = middle;
  }
  let { from, to } = span;
  for (; low < tables.length && meets({ start: span.from, end: span.to }, tables[low]); low++) {
    from = Math.min(from, tables[low].start);
    to = Math.max(to, tables[low].end);
  }
  return { from, to };
}

/** Has lines of the table, or adds some between two of its lines. */
function meets(lines: LineRange, table: LineRange): boolean {
  return lines.start < table.end && lines.end > table.start && (lines.start < lines.end || lines.start > table.start);
}

export interface ViewModeOptions {
  /** `diffEditor.renderSideBySide` */
  sideBySide: boolean;
  /** `diffEditor.useInlineViewWhenSpaceIsLimited` */
  inlineWhenNarrow: boolean;
  /** `diffEditor.renderSideBySideInlineBreakpoint`, in CSS pixels */
  breakpoint: number;
}

/** Changes of the width that follow each other this fast come from one drag. */
const DRAG_MS = 200;

/** Decides between the two views as the stock diff does. While it is dragged wider, a comparison that was inline stays so. */
export class ViewMode {
  private width: number | undefined;
  private kept = false;
  private drag: { from: number; changes: number; last: number } | null = null;

  public constructor(private options: ViewModeOptions) {}

  public get inline(): boolean {
    const { sideBySide, inlineWhenNarrow, breakpoint } = this.options;
    return !sideBySide || this.kept || (inlineWhenNarrow && this.width !== undefined && this.width <= breakpoint);
  }

  public setOptions(options: ViewModeOptions): void {
    if (JSON.stringify(options) !== JSON.stringify(this.options)) this.kept = false;
    this.options = options;
  }

  public setWidth(width: number, now = performance.now()): void {
    const last = this.width, { sideBySide, inlineWhenNarrow, breakpoint } = this.options;
    if (width === last) return;
    this.width = width;
    if (last === undefined) return;
    if (!this.drag || now - this.drag.last > DRAG_MS) this.drag = { from: last, changes: 0, last: now };
    this.drag.changes++;
    this.drag.last = now;
    if (width <= breakpoint) this.kept = false;
    else if (this.drag.changes > 1 && this.drag.from <= breakpoint && sideBySide && inlineWhenNarrow) this.kept = true;
  }

  /** "Automatic" was chosen. */
  public reset(): void { this.kept = false; }
}
