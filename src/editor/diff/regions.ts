import type { DiffBlock, LineRange } from "../../shared/diffModel";
import type { LineSpan } from "./alignment";

/** A stretch of lines that are the same on both sides, of which the middle can be hidden. */
export interface Region {
  /** Its first line on each side, counted from 1. */
  original: number;
  modified: number;
  length: number;
  /** How many lines show at its start and at its end. When that is all of them, nothing is hidden. */
  above: number;
  below: number;
  /** Only rows of a table are hidden, so the table has to do it. */
  inTable: boolean;
}

/**
 * The regions of the stock diff: every stretch between changes but for some lines beside each change,
 * if that leaves enough to be worth it. `end` is the line after the last one of each side.
 */
export function unchangedRegions(blocks: readonly DiffBlock[], end: readonly [number, number],
  { contextLines, minimumLines }: { contextLines: number; minimumLines: number }): Region[] {
  if (blocks.length === 0) return [];
  const regions: Region[] = [];
  const add = (original: number, modified: number, toOriginal: number): void => {
    const length = toOriginal - original, first = original === 1 && modified === 1, last = toOriginal === end[0];
    const before = first ? 0 : contextLines, after = last ? 0 : contextLines;
    if (length < before + after + Math.max(1, minimumLines)) return;
    regions.push({ original: original + before, modified: modified + before, length: length - before - after, above: 0, below: 0, inTable: false });
  };
  let original = 1, modified = 1;
  for (const block of blocks) {
    add(original, modified, block.original.start);
    ({ original: { end: original }, modified: { end: modified } } = block);
  }
  add(original, modified, end[0]);
  return regions;
}

/** The lines a region hides now, or null. */
export function hiddenLines({ original, modified, length, above, below }: Region): { original: LineSpan; modified: LineSpan } | null {
  if (above + below >= length) return null;
  return { original: { from: original + above, to: original + length - below }, modified: { from: modified + above, to: modified + length - below } };
}

/** What was on show stays there with a new diff: only lines that were hidden until now, on the modified side, are hidden again. */
export function carryOver(regions: readonly Region[], wereHidden: readonly LineRange[]): Region[] {
  return regions.flatMap(region => {
    const hidden = hiddenLines(region)?.modified;
    return hidden ? split(region, wereHidden.flatMap(({ start, end }) => {
      const from = Math.max(hidden.from, start), to = Math.min(hidden.to, end);
      return from < to ? [{ from, to }] : [];
    })) : [region];
  });
}

/**
 * A rendered table is one block, which a bar can stand for as a whole or not at all. So a region that
 * hides a part of a table is cut there: the text gets a bar, and the table hides its rows itself,
 * below its header, which is in no region. That takes the table on both sides; the lines of one that
 * only one side has stay on show.
 */
export function cutAtTables(regions: readonly Region[], originalTables: readonly LineRange[], modifiedTables: readonly LineRange[], minimumLines: number): Region[] {
  return regions.flatMap(region => {
    const hidden = hiddenLines(region)?.modified, shift = region.original - region.modified, end = region.modified + region.length;
    if (!hidden || region.inTable) return [region];
    const cut = (tables: readonly LineRange[], by: number): (LineSpan & { rows: number })[] => tables.flatMap(({ start, end: stop }) => {
      const from = start - by, to = stop - by;
      if (from >= hidden.to || to <= hidden.from || (from >= hidden.from && to <= hidden.to)) return [];
      // The rows begin below the header and the dashes.
      return [{ from: Math.max(from, region.modified), to: Math.min(to, end), rows: Math.max(from + 2, region.modified) }];
    });
    const old = cut(originalTables, shift), now = cut(modifiedTables, 0);
    if (old.length === 0 && now.length === 0) return [region];
    const parts: Region[] = [];
    const add = (from: number, to: number, inTable: boolean): void => {
      if (to - from < Math.max(1, minimumLines)) return;
      const length = to - from, above = Math.max(0, Math.min(length, hidden.from - from));
      parts.push({ original: from + shift, modified: from, length, above, below: Math.max(0, Math.min(length - above, to - hidden.to)), inTable });
    };
    let from = region.modified;
    for (const table of [...old, ...now].sort((a, b) => a.from - b.from || b.to - a.to)) {
      add(from, table.from, false);
      const same = (other: LineSpan & { rows: number }): boolean => other.from === table.from && other.to === table.to && other.rows === table.rows;
      if (from <= table.from && old.some(same) && now.some(same)) add(table.rows, table.to, true);
      from = Math.max(from, table.to);
    }
    add(from, end, false);
    return parts;
  });
}

/** One region for each hidden part, which together have the lines the region had. */
function split(region: Region, parts: readonly LineSpan[]): Region[] {
  if (parts.length === 0) return [showAll(region)];
  const shift = region.original - region.modified, end = region.modified + region.length;
  let modified = region.modified;
  return parts.map(({ from, to }, index) => {
    const next = index === parts.length - 1 ? end : to;
    const part: Region = { original: modified + shift, modified, length: next - modified, above: from - modified, below: next - to, inTable: region.inTable };
    modified = next;
    return part;
  });
}

/** With a negative count fewer lines show. */
export function showMore(region: Region, side: "above" | "below", count: number): Region {
  const most = region.length - region[side === "above" ? "below" : "above"];
  return { ...region, [side]: Math.max(0, Math.min(most, region[side] + count)) };
}

export function showAll(region: Region): Region { return { ...region, above: region.length - region.below }; }

/** Shows everything between this line of the modified side and the nearer end of what is hidden. */
export function showLine(region: Region, line: number): Region {
  const hidden = hiddenLines(region)?.modified;
  if (!hidden || line < hidden.from || line >= hidden.to) return region;
  const down = line + 1 - hidden.from, up = hidden.to - line;
  return down < up ? showMore(region, "above", down) : showMore(region, "below", up);
}

export interface HiddenHeading { line: number; text: string }

/** Headings of the modified side whose sections begin in hidden lines and go on below them, the longest section first. */
export function hiddenHeadings(headings: readonly { line: number; level: number; text: string }[], lines: number, { from, to }: LineSpan): HiddenHeading[] {
  return headings.flatMap(({ line, level, text }, index) => {
    if (line < from || line >= to) return [];
    let next = index + 1;
    while (next < headings.length && headings[next].level > level && headings[next].line <= to) next++;
    const last = next < headings.length ? headings[next].line - 1 : lines;
    return last >= to ? [{ line, text: `${"#".repeat(level)} ${text}` }] : [];
  });
}
