import { appendBlock, DiffBlock, DocumentDiff, InnerChange, LineIndex, LineRange, TextRange } from "./diffModel";
import { alignWithin, Match, matchTables, OutOfTime, tableLikeness, TableMatch, tableProfile, TableText } from "./tableMatch";
import { ParsedRow, ParsedTable, parseMarkdownTables } from "./tableModel";

/** A cell that differs, by its text without the padding. `null`: the source of that side has no such cell. */
export interface CellChange { original: TextRange | null; modified: TextRange | null; inner: InnerChange[] }
/** A table both sides have. Rows count the body only; the header is the line `start`, the dashes the next one. */
export interface TableDiff {
  original: LineRange;
  modified: LineRange;
  columns: Match[];
  rows: Match[];
  cells: CellChange[];
}
/** Finds the changes between two texts without a look at tables. */
export type CompareText = (original: string, modified: string) => DocumentDiff;

export interface TableDiffOptions { ignoreTrimWhitespace: boolean; outOfTime: OutOfTime }

type Side = "original" | "modified";
type Point = Record<Side, number>;
interface Table { parsed: ParsedTable; lines: LineRange; text: TableText }
type Pair = Record<Side, Table>;

/** Comparing the tables of one long changed stretch with each other ends here. */
const MOST_TABLE_COMPARISONS = 2500;

/**
 * Compares tables by rows, columns and cells. The engine compares characters, so it takes an edited
 * cell and a row inserted after it for one edit. Around every pair of tables that a change touches,
 * its blocks are replaced: the text beside the tables is compared again, and the rows make the
 * blocks in them. A pair there is no time for is compared as text. Outside the blocks both sides
 * must then still have the same lines. If not, or if anything fails, the engine's answer stays.
 */
export function withTables(original: string, modified: string, engine: DocumentDiff, compare: CompareText, options: TableDiffOptions): DocumentDiff {
  if (!engine.exact || engine.blocks.length === 0) return engine;
  try {
    return tablesCompared(original, modified, engine, compare, options);
  } catch (error) {
    // The engine's answer is right without any of this, and says less about tables.
    console.error("Markdown tables are compared as text:", error);
    return engine;
  }
}

function tablesCompared(original: string, modified: string, engine: DocumentDiff, compare: CompareText, options: TableDiffOptions): DocumentDiff {
  const text = { original, modified }, index = { original: new LineIndex(original), modified: new LineIndex(modified) };
  const end: Point = { original: index.original.count + 1, modified: index.modified.count + 1 };
  const pairs = pairTables(engine.blocks, tablesOf(original), tablesOf(modified), end, options.outOfTime);
  if (pairs.length === 0) return engine;

  const tables: TableDiff[] = [], blocks: DiffBlock[] = [];
  let next = 0;
  for (const region of regions(engine.blocks, pairs, end)) {
    for (; next < engine.blocks.length && isBefore(engine.blocks[next], region.start); next++) appendBlock(blocks, copyOf(engine.blocks[next]));
    while (next < engine.blocks.length && isBefore(engine.blocks[next], region.end)) next++;
    let at = region.start;
    for (const pair of region.pairs) {
      const match = matchTables(pair.original.text, pair.modified.text, options.outOfTime);
      if (!match) continue;
      compareLines(at, { original: pair.original.lines.start, modified: pair.modified.lines.start });
      tables.push(compareTables(pair, match));
      at = { original: pair.original.lines.end, modified: pair.modified.lines.end };
    }
    compareLines(at, region.end);
  }
  for (; next < engine.blocks.length; next++) appendBlock(blocks, copyOf(engine.blocks[next]));
  return coversEveryDifference(text, blocks, options.ignoreTrimWhitespace) ? { blocks, exact: true, tables } : engine;

  function compareLines(from: Point, to: Point): void {
    const range = { original: { start: from.original, end: to.original }, modified: { start: from.modified, end: to.modified } };
    if (from.original === to.original && from.modified === to.modified) return;
    if (from.original === to.original || from.modified === to.modified) {
      appendBlock(blocks, { ...range, inner: [{ original: wholeLines("original", range.original), modified: wholeLines("modified", range.modified) }] });
      return;
    }
    const start = { original: index.original.start(from.original), modified: index.modified.start(from.modified) };
    const piece = (side: Side): string => text[side].slice(start[side], index[side].end(to[side] - 1));
    const [old, now] = [piece("original"), piece("modified")];
    if (old === now) return;
    for (const block of compare(old, now).blocks) {
      appendBlock(blocks, {
        original: { start: block.original.start + from.original - 1, end: block.original.end + from.original - 1 },
        modified: { start: block.modified.start + from.modified - 1, end: block.modified.end + from.modified - 1 },
        inner: block.inner.map(change => moved(change, start)),
      });
    }
  }

  /** From the start of the first line to the start of the line below the last. */
  function wholeLines(side: Side, { start, end: last }: LineRange): TextRange {
    const at = (line: number): number => line > index[side].count ? text[side].length : index[side].start(line);
    return { from: at(start), to: at(last) };
  }

  function compareTables({ original: old, modified: now }: Pair, { columns, rows }: TableMatch): TableDiff {
    const cells: CellChange[] = [];
    compareRows(old.parsed.header, now.parsed.header, true);
    compareDashes();
    let oldLine = old.lines.start + 2, nowLine = now.lines.start + 2;
    for (const [a, b] of rows) {
      if (a !== null && b !== null) compareRows(old.parsed.body[a], now.parsed.body[b], true);
      else {
        const range = { original: { start: oldLine, end: oldLine + (a === null ? 0 : 1) }, modified: { start: nowLine, end: nowLine + (b === null ? 0 : 1) } };
        appendBlock(blocks, { ...range, inner: [{ original: wholeLines("original", range.original), modified: wholeLines("modified", range.modified) }] });
      }
      if (a !== null) oldLine++;
      if (b !== null) nowLine++;
    }
    return { original: old.lines, modified: now.lines, columns, rows, cells };

    function compareRows(before: ParsedRow, after: ParsedRow, byCell: boolean): void {
      if (sameLine(before.text, after.text, options.ignoreTrimWhitespace)) return;
      const changed = byCell ? compareCells(before, after) : [];
      for (const cell of changed) cells.push(cell);
      const inner = changed.flatMap(cell => cell.inner);
      appendBlock(blocks, { original: lineOf(before), modified: lineOf(after), inner: inner.length > 0 ? inner : [differingPart(before, after)] });
    }

    function compareCells(before: ParsedRow, after: ParsedRow): CellChange[] {
      const changed: CellChange[] = [];
      // Where a cell of the other side would be in a row that lacks it: after the cell before it.
      let oldPlace = before.from, nowPlace = after.from;
      for (const [a, b] of columns) {
        const from = a === null ? null : cellText(before, a), to = b === null ? null : cellText(after, b);
        const was = from ? original.slice(from.from, from.to) : "", is = to ? modified.slice(to.from, to.to) : "";
        const ranges = { original: from ?? { from: oldPlace, to: oldPlace }, modified: to ?? { from: nowPlace, to: nowPlace } };
        // A cell that a short row leaves out is an empty one, unless the whole column is new or gone.
        if ((from || to) && (was !== is || a === null || b === null)) {
          changed.push({ original: from, modified: to, inner: was && is && !options.outOfTime()
            ? compare(was, is).blocks.flatMap(block => block.inner).map(change => moved(change, { original: from!.from, modified: to!.from }))
            : [ranges] });
        }
        if (from) oldPlace = from.to;
        if (to) nowPlace = to.to;
      }
      return changed;
    }

    /** The dashes set how a column is aligned. Their number means nothing, so that alone marks no cell. */
    function compareDashes(): void {
      const before = old.parsed, after = now.parsed;
      for (const [a, b] of columns) {
        if (a === null || b === null || before.alignments[a] === after.alignments[b]) continue;
        const from = cellText(before.delimiter, a), to = cellText(after.delimiter, b);
        cells.push({ original: from, modified: to, inner: from && to ? [{ original: from, modified: to }] : [] });
      }
      compareRows(before.delimiter, after.delimiter, false);
    }
  }
}

function tablesOf(text: string): Table[] {
  return parseMarkdownTables(text).map(parsed => {
    const cells = (row: ParsedRow): string[] => row.cells.map(cell => cell.raw.trim());
    return {
      parsed,
      lines: { start: parsed.startLine + 1, end: parsed.endLine + 2 },
      // A row can have more cells than the header. The table shows them, so they are columns.
      text: { header: Array.from({ length: parsed.columnCount }, (_, column) => parsed.header.cells[column]?.raw.trim() ?? ""), body: parsed.body.map(cells) },
    };
  });
}

/** Pairs each table a change touches with the most similar one among those its lines went to, in order. */
function pairTables(blocks: readonly DiffBlock[], original: readonly Table[], modified: readonly Table[], end: Point, outOfTime: OutOfTime): Pair[] {
  const old = touched(blocks, original, "original"), now = touched(blocks, modified, "modified");
  const pairs: Pair[] = [];
  let group: { old: number[]; from: number; to: number } | null = null;
  const profile = new Map<Table, ReturnType<typeof tableProfile>>();
  const profiled = (table: Table): ReturnType<typeof tableProfile> => {
    let known = profile.get(table);
    if (!known) profile.set(table, known = tableProfile(table.text));
    return known;
  };
  const spans = old.map(({ lines }) => {
    return { from: pointAbove(blocks, { original: lines.start, modified: end.modified }).modified,
      to: pointBelow(blocks, { original: lines.end, modified: 1 }, end).modified };
  });
  const meets = (span: TextRange, table: Table): boolean => table.lines.start < span.to && table.lines.end > span.from;
  const finish = (): void => {
    if (!group) return;
    const { old: members, from, to } = group;
    if (members.length * (to - from) > MOST_TABLE_COMPARISONS) return;
    for (const [a, b] of alignWithin(members.length, to - from, (a, b) => meets(spans[members[a]], now[from + b])
      ? tableLikeness(profiled(old[members[a]]), profiled(now[from + b]), outOfTime) : 0, outOfTime) ?? []) {
      if (a !== null && b !== null) pairs.push({ original: old[members[a]], modified: now[from + b] });
    }
  };
  let first = 0;
  spans.forEach((span, at) => {
    while (first < now.length && now[first].lines.end <= span.from) first++;
    let last = first;
    while (last < now.length && meets(span, now[last])) last++;
    if (last === first) return;
    if (group && first < group.to) {
      group.old.push(at);
      group.to = Math.max(group.to, last);
    } else {
      finish();
      group = { old: [at], from: first, to: last };
    }
  });
  finish();
  return pairs;
}

/** Tables with a changed line in them or right beside them, where a row can have been added. */
function touched(blocks: readonly DiffBlock[], tables: readonly Table[], side: Side): Table[] {
  let block = 0;
  return tables.filter(({ lines }) => {
    while (block < blocks.length && blocks[block][side].end < lines.start) block++;
    return block < blocks.length && blocks[block][side].start <= lines.end;
  });
}

interface Region { start: Point; end: Point; pairs: Pair[] }

/** The stretches around the pairs, from and to a place where the engine has both sides level. */
function regions(blocks: readonly DiffBlock[], pairs: readonly Pair[], end: Point): Region[] {
  const result: Region[] = [];
  for (const pair of pairs) {
    const start = pointAbove(blocks, { original: pair.original.lines.start, modified: pair.modified.lines.start });
    const below = pointBelow(blocks, { original: pair.original.lines.end, modified: pair.modified.lines.end }, end);
    const last = result.at(-1);
    if (last && (start.original < last.end.original || start.modified < last.end.modified)) {
      last.pairs.push(pair);
      last.end = below;
    } else {
      result.push({ start, end: below, pairs: [pair] });
    }
  }
  return result;
}

const startOf = (block: DiffBlock): Point => ({ original: block.original.start, modified: block.modified.start });
const endOf = (block: DiffBlock): Point => ({ original: block.original.end, modified: block.modified.end });
const reaches = (point: Point, limit: Point): boolean => point.original >= limit.original && point.modified >= limit.modified;
const isBefore = (block: DiffBlock, point: Point): boolean => reaches(point, endOf(block));

/** The last place at or above `limit` on both sides where the engine has them level: between two lines outside a block, or at its edge. */
function pointAbove(blocks: readonly DiffBlock[], limit: Point): Point {
  let low = 0, high = blocks.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (reaches(limit, startOf(blocks[middle]))) low = middle + 1;
    else high = middle;
  }
  const from = low === 0 ? { original: 1, modified: 1 } : endOf(blocks[low - 1]);
  if (!reaches(limit, from)) return startOf(blocks[low - 1]);
  const lines = Math.min(limit.original - from.original, limit.modified - from.modified);
  return { original: from.original + lines, modified: from.modified + lines };
}

/** The first such place at or below `limit` on both sides. */
function pointBelow(blocks: readonly DiffBlock[], limit: Point, end: Point): Point {
  let low = 0, high = blocks.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (reaches(endOf(blocks[middle]), limit)) high = middle;
    else low = middle + 1;
  }
  const from = low === blocks.length ? end : startOf(blocks[low]);
  if (!reaches(from, limit)) return endOf(blocks[low]);
  const lines = Math.min(from.original - limit.original, from.modified - limit.modified);
  return { original: from.original - lines, modified: from.modified - lines };
}

/** The text of a cell without its padding. An empty one is a place in the padding. */
export function cellText(row: ParsedRow, column: number): TextRange | null {
  const cell = row.cells[column];
  if (!cell) return null;
  const text = cell.raw.trim();
  const from = cell.start + (text ? cell.raw.indexOf(text) : Math.min(1, cell.raw.length));
  return { from, to: from + text.length };
}

/** Blocks grow when the next one touches them, and the engine's have to stay as they are. */
const copyOf = ({ original, modified, inner }: DiffBlock): DiffBlock => ({ original: { ...original }, modified: { ...modified }, inner: [...inner] });

const lineOf = (row: ParsedRow): LineRange => ({ start: row.lineIndex + 1, end: row.lineIndex + 2 });

const moved = ({ original, modified }: InnerChange, by: Point): InnerChange => ({
  original: { from: original.from + by.original, to: original.to + by.original },
  modified: { from: modified.from + by.modified, to: modified.to + by.modified },
});

/** What two lines have between the text they both start and end with. */
function differingPart(before: ParsedRow, after: ParsedRow): InnerChange {
  const old = before.text, now = after.text, most = Math.min(old.length, now.length);
  let start = 0, end = 0;
  while (start < most && old[start] === now[start]) start++;
  while (end < most - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  return { original: { from: before.from + start, to: before.to - end }, modified: { from: after.from + start, to: after.to - end } };
}

function sameLine(old: string, now: string, ignoreTrimWhitespace: boolean): boolean {
  return old === now || (ignoreTrimWhitespace && trimmed(old) === trimmed(now));
}

/** A pattern would look at a long run of spaces inside the line again from each of them. */
function trimmed(line: string): string {
  const blank = (at: number): boolean => line[at] === " " || line[at] === "\t";
  let from = 0, to = line.length;
  while (from < to && blank(from)) from++;
  while (to > from && blank(to - 1)) to--;
  return line.slice(from, to);
}

/** Whether both sides are the same lines once those in the blocks are left out. */
function coversEveryDifference(text: Record<Side, string>, blocks: readonly DiffBlock[], ignoreTrimWhitespace: boolean): boolean {
  const old = text.original.split("\n"), now = text.modified.split("\n");
  let a = 1, b = 1;
  for (const block of [...blocks, { original: { start: old.length + 1, end: 0 }, modified: { start: now.length + 1, end: 0 } }]) {
    if (block.original.start - a !== block.modified.start - b || block.original.start < a) return false;
    for (; a < block.original.start; a++, b++) if (!sameLine(old[a - 1], now[b - 1], ignoreTrimWhitespace)) return false;
    a = block.original.end;
    b = block.modified.end;
  }
  return true;
}
