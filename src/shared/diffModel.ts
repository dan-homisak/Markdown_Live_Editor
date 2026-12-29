import type { TableDiff } from "./tableDiff";

/** Half-open offsets into one side's text. */
export interface TextRange { from: number; to: number }
/** Lines from `start` up to but not including `end`, counted from 1. Empty when both are equal. */
export interface LineRange { start: number; end: number }
/** One edit of the original, as the diff engine reports it: ordered, without overlaps. */
export interface TextReplacement extends TextRange {
  insert: string;
  /** Only whitespace at the start or end of a line, which the stock diff leaves out by default. */
  trimWhitespace?: boolean;
}
export interface InnerChange { original: TextRange; modified: TextRange }
/** A run of changed lines, the unit the stock diff colors, steps through and brings over. */
export interface DiffBlock { original: LineRange; modified: LineRange; inner: InnerChange[] }
export interface DocumentDiff {
  blocks: DiffBlock[];
  /** False when the engine's answer did not hold, so that everything is shown as changed. */
  exact: boolean;
  /** Tables both sides have and a change touches, in order. Their rows, not the engine, make the blocks in them. */
  tables?: TableDiff[];
}

/** Offsets of the first character of every line, for turning offsets into lines. */
export class LineIndex {
  private readonly starts: number[] = [0];

  public constructor(private readonly text: string) {
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) this.starts.push(at + 1);
  }

  public get count(): number { return this.starts.length; }
  public start(line: number): number { return this.starts[line - 1]; }
  /** Where a line's text ends, before its line break. */
  public end(line: number): number { return line < this.count ? this.starts[line] - 1 : this.text.length; }

  public lineAt(offset: number): number {
    let low = 0, high = this.starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  }
}

/**
 * Turns the engine's edits into blocks of changed lines. The rules for which lines an edit
 * changes are the stock diff's, so that both color the same lines. The edits are applied to the
 * original first: if that does not give the modified text, nothing they say is used and the
 * whole document counts as changed. A comparison may show too much, never too little.
 */
export function documentDiff(original: string, modified: string, replacements: readonly TextReplacement[],
  ignoreTrimWhitespace = false): DocumentDiff {
  const inner = innerChanges(original, modified, replacements, ignoreTrimWhitespace);
  const before = new LineIndex(original), after = new LineIndex(modified);
  if (!inner) {
    return { exact: false, blocks: [{ original: { start: 1, end: before.count + 1 }, modified: { start: 1, end: after.count + 1 },
      inner: [{ original: { from: 0, to: original.length }, modified: { from: 0, to: modified.length } }] }] };
  }
  const blocks: DiffBlock[] = [];
  for (const change of inner) appendBlock(blocks, changedLines(change, before, after));
  return { blocks, exact: true };
}

/** Adds the next block in order. Blocks without an unchanged line between them are one. */
export function appendBlock(blocks: DiffBlock[], block: DiffBlock): void {
  const last = blocks.at(-1);
  if (last && (block.original.start <= last.original.end || block.modified.start <= last.modified.end)) {
    last.original.end = Math.max(last.original.end, block.original.end);
    last.modified.end = Math.max(last.modified.end, block.modified.end);
    for (const change of block.inner) last.inner.push(change);
  } else {
    blocks.push(block);
  }
}

function innerChanges(original: string, modified: string, replacements: readonly TextReplacement[],
  ignoreTrimWhitespace: boolean): InnerChange[] | null {
  const changes: InnerChange[] = [];
  let result = "", at = 0;
  for (const { from, to, insert, trimWhitespace } of replacements) {
    if (from < at || to < from || to > original.length) return null;
    result += original.slice(at, from);
    if (!trimWhitespace || !ignoreTrimWhitespace) {
      changes.push({ original: { from, to }, modified: { from: result.length, to: result.length + insert.length } });
    }
    result += insert;
    at = to;
  }
  return result + original.slice(at) === modified ? changes : null;
}

function changedLines(change: InnerChange, before: LineIndex, after: LineIndex): DiffBlock {
  const lines = (index: LineIndex, range: TextRange) => ({ first: index.lineAt(range.from), last: index.lineAt(range.to) });
  const old = lines(before, change.original), now = lines(after, change.modified);
  // An edit that ends right after a line break on both sides leaves the next line alone.
  const endsBeforeLine = change.original.to === before.start(old.last) && change.modified.to === after.start(now.last) &&
    old.first <= old.last && now.first <= now.last && (old.first < old.last || now.first < now.last);
  const trim = endsBeforeLine ? 1 : 0;
  // One that starts at the end of a line on both sides leaves that line alone.
  const startsAfterLine = change.original.from >= before.end(old.first) && change.modified.from >= after.end(now.first) &&
    old.first <= old.last - trim && now.first <= now.last - trim && (old.first < old.last || now.first < now.last);
  const skip = startsAfterLine ? 1 : 0;
  return { original: { start: old.first + skip, end: old.last + 1 - trim },
    modified: { start: now.first + skip, end: now.last + 1 - trim }, inner: [change] };
}

/**
 * Pairs of lines whose tops belong at the same height, in order: lines that share unchanged text
 * inside a block, and the first line after each block. Lines between blocks correspond one to one
 * and are left to the caller.
 */
export function alignedLines(original: string, modified: string, diff: DocumentDiff): [number, number][] {
  const before = new LineIndex(original), after = new LineIndex(modified);
  const pairs: [number, number][] = [];
  const add = (old: number, now: number): void => {
    const last = pairs.at(-1);
    if (last && (old < last[0] || now < last[1] || (old === last[0] && now === last[1]))) return;
    pairs.push([old, now]);
  };
  for (const block of diff.blocks) {
    add(block.original.start, block.modified.start);
    if (block.original.start < block.original.end && block.modified.start < block.modified.end) {
      for (const change of block.inner) {
        const old = before.lineAt(change.original.from), now = after.lineAt(change.modified.from);
        if (change.original.from > before.start(old) && change.modified.from > after.start(now)) addInside(old, now);
        const oldEnd = before.lineAt(change.original.to), nowEnd = after.lineAt(change.modified.to);
        if (change.original.to < before.end(oldEnd)) addInside(oldEnd, nowEnd);
      }
    }
    add(block.original.end, block.modified.end);
  }
  return pairs;

  /** Text shared inside a block pairs two lines only when both lie below the last pair. */
  function addInside(old: number, now: number): void {
    const last = pairs.at(-1);
    if (last && (old <= last[0] || now <= last[1])) return;
    add(old, now);
  }
}
