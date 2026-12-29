import { DiffBlock, DocumentDiff, LineIndex, LineRange, TextRange } from "./diffModel";
import type { CellChange, TableDiff } from "./tableDiff";
import { ParsedTable, parseMarkdownTables } from "./tableModel";
import { isWholeTable, revertInTable, SelectedRanges, TableSource } from "./tableRevert";

/** An edit of the modified text that brings a piece of the original back. */
export interface RevertEdit extends TextRange { insert: string }

/** A whole table reaches this far beyond itself, so that text which is gone from its very ends is in it, and no line beside it. */
const EDGE = 0.5;

/** Finds the edits that bring changes of one comparison over. What is not brought over stays exactly as it is. */
export class Reverts {
  private readonly before: LineIndex;
  private readonly after: LineIndex;

  /** `tables` are those of the modified text, for a page that already knows them. */
  public constructor(private readonly original: string, private readonly modified: string, private readonly diff: DocumentDiff,
    private readonly tables = (): readonly ParsedTable[] => parseMarkdownTables(modified)) {
    this.before = new LineIndex(original);
    this.after = new LineIndex(modified);
  }

  /** The lines of one changed block. */
  public block(index: number): RevertEdit[] {
    const block = this.diff.blocks[index];
    return block ? this.differing([this.replaceLines(block.modified, this.originalLines(block.original))]) : [];
  }

  /**
   * The changes that the selected text or cells meet, and no more of them than that: changed
   * characters one by one, and of added lines those with something selected in them.
   */
  public selection(ranges: readonly TextRange[]): RevertEdit[] {
    const edits: RevertEdit[] = [], { tables = [], blocks } = this.diff, selection = new SelectedRanges(this.withWholeTables(ranges));
    // Beyond the ends of the text there is nothing that could be selected with it.
    if (this.modified && selection.covers({ from: 0, to: this.modified.length })) return this.differing(blocks.map(({ original, modified }) => this.replaceLines(modified, this.originalLines(original))));
    let next = 0;
    const tablesAbove = (line: number): void => {
      for (; next < tables.length && tables[next].modified.start < line; next++) edits.push(...this.inTable(tables[next], selection));
    };
    for (const block of blocks) {
      for (const piece of this.besideTables(block)) {
        tablesAbove(piece.modified.start);
        edits.push(...this.inText(piece, selection));
      }
    }
    tablesAbove(Infinity);
    return this.differing(edits);
  }

  /**
   * A table that is new, or too different from the one it replaced to be compared by cell, comes over
   * as a whole or not at all. Its changes are those of a text, and parts of them would break it.
   */
  private withWholeTables(ranges: readonly TextRange[]): TextRange[] {
    const compared = new Set((this.diff.tables ?? []).map(({ modified }) => modified.start)), tables = this.tables();
    const result: TextRange[] = [], within = new Map<ParsedTable, TextRange[]>();
    let next = 0;
    for (const range of [...ranges].sort((a, b) => a.from - b.from)) {
      while (next < tables.length && tables[next].to < range.from) next++;
      const table = tables[next];
      if (!table || range.from < table.from || range.to > table.to || compared.has(table.startLine + 1)) result.push(range);
      else if (within.has(table)) within.get(table)!.push(range);
      else within.set(table, [range]);
    }
    for (const [table, cells] of within) {
      if (isWholeTable(table, new SelectedRanges(cells))) result.push({ from: table.from - EDGE, to: table.to + EDGE });
    }
    return result;
  }

  private inText({ original, modified, inner }: DiffBlock, selection: SelectedRanges): RevertEdit[] {
    const { start, end } = modified;
    if (start === end) {
      const place = this.startOf(this.after, this.modified, start);
      return selection.covers({ from: place - 1, to: place + 1 }) ? [this.replaceLines(modified, this.originalLines(original))] : [];
    }
    if (original.start < original.end) {
      return inner.filter(change => selection.meets(change.modified)).map(({ original: { from, to }, modified }) => ({ ...modified, insert: this.original.slice(from, to) }));
    }
    const edits: RevertEdit[] = [];
    // An empty line is selected when its line break is.
    const isMet = (line: number): boolean => selection.meets({ from: this.after.start(line), to: Math.max(this.after.start(line) + 1, this.after.end(line)) });
    for (let line = start; line < end; line++) {
      if (!isMet(line)) continue;
      const first = line;
      while (line + 1 < end && isMet(line + 1)) line++;
      edits.push(this.replaceLines({ start: first, end: line + 1 }, null));
    }
    return edits;
  }

  private inTable(diff: TableDiff, selection: SelectedRanges): RevertEdit[] {
    const from = this.after.start(diff.modified.start), to = this.after.end(diff.modified.end - 1);
    if (!selection.meets({ from, to: to + 1 })) return [];
    const old = tableAt(this.original, this.before, diff.original), now = tableAt(this.modified, this.after, diff.modified);
    if (!old || !now) return [];
    const by = this.before.start(diff.original.start), moved = (range: TextRange, offset: number): TextRange => ({ from: range.from - offset, to: range.to - offset });
    const cells = diff.cells.map(({ original, modified, inner }): CellChange => ({ original: original && moved(original, by), modified: modified && moved(modified, from),
      inner: inner.map(change => ({ original: moved(change.original, by), modified: moved(change.modified, from) })) }));
    return revertInTable({ ...diff, cells }, old, now, selection.from(from)).map(edit => "lines" in edit
      ? this.replaceLines({ start: edit.lines.start + diff.modified.start, end: edit.lines.end + diff.modified.start }, edit.text)
      : { from: edit.from + from, to: edit.to + from, insert: edit.insert });
  }

  /** What a block has above, between and below the tables that are compared by cell. */
  private besideTables(block: DiffBlock): DiffBlock[] {
    const overlaps = (a: LineRange, b: LineRange): boolean => a.start < b.end && a.end > b.start;
    const inside = (this.diff.tables ?? []).filter(table => overlaps(table.original, block.original) || overlaps(table.modified, block.modified));
    if (inside.length === 0) return [block];
    const pieces: DiffBlock[] = [];
    let original = block.original.start, modified = block.modified.start;
    for (const until of [...inside, { original: { start: block.original.end, end: 0 }, modified: { start: block.modified.end, end: 0 } }]) {
      const piece = { original: { start: original, end: until.original.start }, modified: { start: modified, end: until.modified.start } };
      if (piece.original.start <= piece.original.end && piece.modified.start <= piece.modified.end && (piece.original.start < piece.original.end || piece.modified.start < piece.modified.end)) {
        const old = this.offsets(this.before, this.original, piece.original), now = this.offsets(this.after, this.modified, piece.modified);
        const isIn = (range: TextRange, within: TextRange): boolean => range.from >= within.from && range.to <= within.to;
        pieces.push({ ...piece, inner: block.inner.filter(change => isIn(change.original, old) && isIn(change.modified, now)) });
      }
      original = until.original.end;
      modified = until.modified.end;
    }
    return pieces;
  }

  private startOf(index: LineIndex, text: string, line: number): number { return line > index.count ? text.length : index.start(line); }

  private offsets(index: LineIndex, text: string, { start, end }: LineRange): TextRange {
    return { from: this.startOf(index, text, start), to: this.startOf(index, text, end) };
  }

  private originalLines({ start, end }: LineRange): string | null {
    return start === end ? null : this.original.slice(this.before.start(start), this.before.end(end - 1));
  }

  /** Lines go with their line break, and at the end of a text with the one before them. `null` leaves no line. */
  private replaceLines({ start, end }: LineRange, text: string | null): RevertEdit {
    const { after, modified } = this;
    if (start < end) {
      const from = after.start(start), to = after.end(end - 1);
      if (text !== null) return { from, to, insert: text };
      return end <= after.count ? { from, to: after.start(end), insert: "" } : { from: Math.max(0, from - 1), to, insert: "" };
    }
    if (start > after.count) return { from: modified.length, to: modified.length, insert: text === null ? "" : `\n${text}` };
    return { from: after.start(start), to: after.start(start), insert: text === null ? "" : `${text}\n` };
  }

  private differing(edits: readonly RevertEdit[]): RevertEdit[] {
    return edits.filter(({ from, to, insert }) => this.modified.slice(from, to) !== insert);
  }
}

/** The table on these lines, with offsets that count from its first character. */
function tableAt(text: string, index: LineIndex, { start, end }: LineRange): TableSource | null {
  const source = text.slice(index.start(start), index.end(end - 1)), [table] = parseMarkdownTables(source);
  return table && table.startLine === 0 && table.body.length === end - start - 2 ? { table, text: source } : null;
}
