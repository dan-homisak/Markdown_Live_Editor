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

/** Hidden lines on the modified side. */
interface Hidden extends LineSpan { inTable: boolean }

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
      return from < to ? [{ from, to, inTable: region.inTable }] : [];
    })) : [region];
  });
}

/**
 * A rendered table is one block, which a bar can stand for as a whole or not at all. So a region that
 * hides a part of a table is cut there: the text gets a bar, and the table hides its rows itself,
 * below its header. That takes the table on both sides; the lines of one that only one side has stay on show.
 */
export function cutAtTables(regions: readonly Region[], originalTables: readonly LineRange[], modifiedTables: readonly LineRange[], minimumLines: number): Region[] {
  return regions.flatMap(region => {
    const hidden = hiddenLines(region)?.modified, shift = region.original - region.modified;
    if (!hidden || region.inTable) return [region];
    const cut = (tables: readonly LineRange[], by: number): LineSpan[] => tables.flatMap(({ start, end }) => {
      const from = start - by, to = end - by;
      if (from >= hidden.to || to <= hidden.from || (from >= hidden.from && to <= hidden.to)) return [];
      // Neither the header nor the row of dashes below it is hidden.
      return [{ from: from >= hidden.from ? from : hidden.from, to: Math.min(to, hidden.to) }];
    });
    const old = cut(originalTables, shift), now = cut(modifiedTables, 0);
    if (old.length === 0 && now.length === 0) return [region];
    const starts = new Set(modifiedTables.map(({ start }) => start)), parts: Hidden[] = [];
    let from = hidden.from;
    for (const { from: start, to } of [...old, ...now].sort((a, b) => a.from - b.from || b.to - a.to)) {
      if (from < start) parts.push({ from, to: start, inTable: false });
      if (from <= start && old.some(rows => rows.from === start && rows.to === to) && now.some(rows => rows.from === start && rows.to === to))
        parts.push({ from: starts.has(start) ? start + 2 : start, to, inTable: true });
      from = Math.max(from, to);
    }
    if (from < hidden.to) parts.push({ from, to: hidden.to, inTable: false });
    return split(region, parts.filter(part => part.to - part.from >= Math.max(1, minimumLines)));
  });
}

/** One region for each hidden part, which together have the lines the region had. */
function split(region: Region, parts: readonly Hidden[]): Region[] {
  if (parts.length === 0) return [showAll(region)];
  const shift = region.original - region.modified, end = region.modified + region.length;
  let modified = region.modified;
  return parts.map(({ from, to, inTable }, index) => {
    const next = index === parts.length - 1 ? end : to;
    const part: Region = { original: modified + shift, modified, length: next - modified, above: from - modified, below: next - to, inTable };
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
export function collapse(region: Region): Region { return { ...region, above: 0, below: 0 }; }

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
