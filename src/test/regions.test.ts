import assert from "node:assert/strict";
import test from "node:test";
import { carryOver, cutAtTables, hiddenHeadings, hiddenLines, Region, showAll, showLine, showMore, unchangedRegions } from "../editor/diff/regions";
import type { DiffBlock, LineRange } from "../shared/diffModel";

const block = (from: number, to: number, start: number, end: number): DiffBlock => ({ original: { start: from, end: to }, modified: { start, end }, inner: [] });
const options = { contextLines: 3, minimumLines: 3 };
const range = (start: number, end: number): LineRange => ({ start, end });
/** `first original line/first modified line+length: hidden modified lines`, with a mark for rows of a table. */
const seen = (regions: readonly Region[]): string[] => regions.map(region => {
  const hidden = hiddenLines(region);
  return `${region.original}/${region.modified}+${region.length}: ${hidden ? `${hidden.modified.from}-${hidden.modified.to}` : "all shown"}${region.inTable ? " rows" : ""}`;
});

test("lines far from any change are hidden, with some left beside each change", () => {
  // 40 lines, of which line 20 changed and got a second one.
  assert.deepEqual(seen(unchangedRegions([block(20, 21, 20, 22)], [41, 42], options)), ["1/1+16: 1-17", "24/25+17: 25-42"]);
});

test("a stretch is hidden only when enough of it is left", () => {
  // Between the changes 2 * 3 + 3 lines are the least; at either end 3 + 3.
  assert.deepEqual(seen(unchangedRegions([block(6, 7, 6, 7), block(15, 16, 15, 16)], [21, 21], options)), []);
  assert.deepEqual(seen(unchangedRegions([block(7, 8, 7, 8), block(17, 18, 17, 18)], [24, 24], options)), ["1/1+3: 1-4", "11/11+3: 11-14", "21/21+3: 21-24"]);
});

test("equal texts have nothing to hide", () => {
  assert.deepEqual(unchangedRegions([], [101, 101], options), []);
});

const [region] = unchangedRegions([block(1, 2, 1, 2), block(60, 61, 60, 61)], [62, 62], options);

test("more lines show above, below, or up to one line from the nearer side", () => {
  assert.deepEqual(seen([region]), ["5/5+52: 5-57"]);
  assert.deepEqual(seen([showMore(region, "above", 20)]), ["5/5+52: 25-57"]);
  assert.deepEqual(seen([showMore(showMore(region, "above", 20), "below", 20)]), ["5/5+52: 25-37"]);
  assert.deepEqual(seen([showMore(showMore(region, "above", 40), "below", 20)]), ["5/5+52: all shown"]);
  assert.deepEqual(seen([showMore(showMore(region, "above", 20), "above", -5)]), ["5/5+52: 20-57"], "a drag goes back as well");
  assert.deepEqual(seen([showLine(region, 10)]), ["5/5+52: 11-57"]);
  assert.deepEqual(seen([showLine(region, 50)]), ["5/5+52: 5-50"]);
  assert.deepEqual(seen([showLine(region, 3)]), ["5/5+52: 5-57"], "a line that shows already");
  assert.deepEqual(seen([showAll(region)]), ["5/5+52: all shown"]);
});

test("what was on show stays there when the changes are looked for again", () => {
  const next = unchangedRegions([block(60, 61, 60, 61)], [62, 62], options);
  assert.deepEqual(seen(next), ["1/1+56: 1-57"]);
  assert.deepEqual(seen(carryOver(next, [range(5, 57)])), ["1/1+56: 5-57"], "lines that were changed until now do not vanish");
  assert.deepEqual(seen(carryOver(next, [range(5, 20), range(30, 57)])), ["1/1+19: 5-20", "20/20+37: 30-57"], "and neither do those in between");
  assert.deepEqual(seen(carryOver(next, [])), ["1/1+56: all shown"]);
});

test("a table inside a region is hidden with it", () => {
  assert.deepEqual(seen(cutAtTables([region], [range(10, 20)], [range(10, 20)], 3)), ["5/5+52: 5-57"]);
});

test("of a table that is only partly in a region the rows are hidden, and its header stays", () => {
  // The change in line 60 is a row of the table that starts in line 30.
  const table = [range(30, 65)];
  assert.deepEqual(seen(cutAtTables([region], table, table, 3)), ["5/5+25: 5-30", "32/32+25: 32-57 rows"]);
  assert.deepEqual(seen(cutAtTables([region], [range(1, 20)], [range(1, 20)], 3)), ["5/5+15: 5-20 rows", "20/20+37: 20-57"]);
});

test("lines that show down to the middle of a table leave its other rows to the table", () => {
  const table = [range(10, 20)], cut = (next: Region) => seen(cutAtTables([next], table, table, 3));
  assert.deepEqual(cut(showMore(region, "above", 5)), ["5/5+52: 10-57"], "right above it");
  assert.deepEqual(cut(showMore(region, "above", 8)), ["5/5+5: all shown", "12/12+8: 13-20 rows", "20/20+37: 20-57"]);
  assert.deepEqual(cut(showMore(region, "above", 15)), ["5/5+52: 20-57"], "right below it");
  assert.deepEqual(cut(showMore(region, "below", 40)), ["5/5+5: 5-10", "12/12+8: 12-17 rows", "20/20+37: all shown"]);
});

test("where only one side has a table, its lines stay on show", () => {
  assert.deepEqual(seen(cutAtTables([region], [range(30, 65)], [], 3)), ["5/5+25: 5-30"]);
  assert.deepEqual(seen(cutAtTables([region], [range(1, 20)], [range(3, 20)], 3)), ["5/5+15: 5-20 rows", "20/20+37: 20-57"], "the same rows of a table that begins elsewhere");
  assert.deepEqual(seen(cutAtTables([region], [range(1, 20)], [range(1, 25)], 3)), ["25/25+32: 25-57"]);
});

test("a stretch beside a table that is too short stays on show", () => {
  assert.deepEqual(seen(cutAtTables([region], [range(7, 65)], [range(7, 65)], 3)), ["9/9+48: 9-57 rows"]);
});

test("sides that differ in length are cut at the same text", () => {
  const [shifted] = unchangedRegions([block(1, 2, 1, 12), block(60, 61, 70, 71)], [62, 72], options);
  assert.deepEqual(seen([shifted]), ["5/15+52: 15-67"]);
  assert.deepEqual(hiddenLines(shifted), { original: { from: 5, to: 57 }, modified: { from: 15, to: 67 } });
  assert.deepEqual(seen(cutAtTables([shifted], [range(30, 65)], [range(40, 75)], 3)), ["5/15+25: 15-40", "32/42+25: 42-67 rows"]);
});

test("a bar names the sections that begin in it and go on below it, the longest first", () => {
  const headings = [{ line: 2, level: 1, text: "Title" }, { line: 10, level: 2, text: "First" }, { line: 20, level: 2, text: "Second" }, { line: 25, level: 3, text: "Part" }, { line: 60, level: 2, text: "Third" }];
  assert.deepEqual(hiddenHeadings(headings, 80, { from: 5, to: 40 }), [{ line: 20, text: "## Second" }, { line: 25, text: "### Part" }]);
  assert.deepEqual(hiddenHeadings(headings, 80, { from: 1, to: 30 }).map(({ text }) => text), ["# Title", "## Second", "### Part"]);
  assert.deepEqual(hiddenHeadings(headings, 80, { from: 5, to: 20 }), [], "a section that ends with the bar is over");
  assert.deepEqual(hiddenHeadings(headings, 80, { from: 41, to: 81 }), []);
});
