import assert from "node:assert/strict";
import test from "node:test";
import { counterpart, levelSides, LineSpan, SideLines } from "../editor/diff/alignment";
import { inlinePieces, inlineSegments, isWoven, ViewMode } from "../editor/diff/inlineLayout";
import type { DiffBlock, LineRange } from "../shared/diffModel";
import type { TableDiff } from "../shared/tableDiff";

const block = (from: number, to: number, start: number, end: number): DiffBlock => ({ original: { start: from, end: to }, modified: { start, end }, inner: [] });
const range = (start: number, end: number): LineRange => ({ start, end });
const table = (original: LineRange, modified: LineRange, columns: TableDiff["columns"] = [[0, 0], [1, 1]]): TableDiff => ({ original, modified, columns, rows: [], cells: [] });
/** `original lines | modified lines`, with a mark for a table that takes the old rows in. */
const pieces = (blocks: DiffBlock[], tables: TableDiff[] = [], old: LineRange[] = tables.map(({ original }) => original), now: LineRange[] = tables.map(({ modified }) => modified)): string[] =>
  inlinePieces(blocks, tables, old, now).map(({ original, modified, table }) => `${original.from}-${original.to} | ${modified.from}-${modified.to}${table ? " woven" : ""}`);

function lines(heights: number[], measured: LineSpan[] = [{ from: 1, to: heights.length + 1 }]): SideLines {
  return { inside: () => false, together: () => false, measured, visible: { from: 1, to: heights.length + 1 }, estimate: span => (span.to - span.from) * 20,
    top: line => heights.slice(0, line - 1).reduce((sum, height) => sum + height, 0) };
}
const spread = (count: number): number[] => Array.from({ length: count }, () => 20);
const level = (blocks: DiffBlock[], old: SideLines, now: SideLines, end: [number, number]) => levelSides(inlineSegments(inlinePieces(blocks, [], [], []), end), old, now);

test("removed lines stand above what replaced them, and the original waits for the new ones", () => {
  // a, old, old, b against a, new, b
  assert.deepEqual(level([block(2, 4, 2, 3)], lines([20, 20, 30, 20]), lines([20, 45, 20]), [5, 4]),
    { original: [{ line: 4, height: 45 }], modified: [{ line: 2, height: 50 }] });
});

test("lines that are only added or only removed leave room on one side", () => {
  assert.deepEqual(level([block(2, 2, 2, 4)], lines(spread(2)), lines(spread(4)), [3, 5]), { original: [{ line: 2, height: 40 }], modified: [] });
  assert.deepEqual(level([block(2, 4, 2, 2)], lines(spread(4)), lines(spread(2)), [5, 3]), { original: [], modified: [{ line: 2, height: 40 }] });
});

test("a change at the very end has its room below the last line", () => {
  assert.deepEqual(level([block(2, 3, 2, 3)], lines(spread(2)), lines(spread(2)), [3, 3]),
    { original: [{ line: 3, height: 20 }], modified: [{ line: 2, height: 20 }] });
});

test("a change out of sight gets the room its text would take", () => {
  assert.deepEqual(level([block(2, 3, 2, 3)], lines([20, 99, 20], []), lines([20, 99, 20], []), [4, 4]),
    { original: [{ line: 3, height: 20 }], modified: [{ line: 2, height: 20 }] });
});

test("the sides are followed where they are level: below a change", () => {
  const segments = inlineSegments(inlinePieces([block(2, 4, 2, 3)], [], [], []), [9, 8]);
  assert.deepEqual(counterpart(segments, "modified", 2), { line: 3, other: 4 });
  assert.deepEqual(counterpart(segments, "original", 3), { line: 4, other: 3 });
  assert.deepEqual(counterpart(segments, "modified", 5), { line: 5, other: 6 });
});

test("a table takes its old rows in only when each column has a partner in the same place", () => {
  assert.equal(isWoven(table(range(1, 5), range(1, 5))), true);
  assert.equal(isWoven(table(range(1, 5), range(1, 5), [[0, 0], [null, 1], [1, 2]])), false);
  assert.equal(isWoven(table(range(1, 5), range(1, 5), [[0, 0], [1, null]])), false);
  assert.equal(isWoven(table(range(1, 5), range(1, 5), [[0, 1], [1, 0]])), false);
});

test("a table with old rows in it is one piece, and text beside it another", () => {
  // The line above the table changed together with its header; two more rows changed further down.
  assert.deepEqual(pieces([block(4, 6, 4, 6), block(8, 9, 8, 10)], [table(range(5, 12), range(5, 13))]), ["4-5 | 4-5", "5-12 | 5-13 woven"]);
  assert.deepEqual(pieces([block(11, 14, 11, 13)], [table(range(5, 12), range(5, 12))]), ["5-12 | 5-12 woven", "12-14 | 12-13"]);
});

test("any other table is shown whole, with everything between two changes in it", () => {
  // Rows 7 and 10 of a table in lines 5 to 11 changed, and nobody paired its columns.
  assert.deepEqual(pieces([block(7, 8, 9, 10), block(10, 11, 12, 13)], [], [range(5, 12)], [range(7, 14)]), ["5-12 | 7-14"]);
  assert.deepEqual(pieces([block(2, 2, 2, 4), block(7, 8, 9, 10)], [], [range(5, 12)], [range(7, 14)]), ["2-2 | 2-4", "5-12 | 7-14"]);
});

test("rows added inside such a table count, and lines added right beside it do not", () => {
  assert.deepEqual(pieces([block(7, 7, 7, 9)], [], [range(5, 12)], [range(5, 14)]), ["5-12 | 5-14"]);
  assert.deepEqual(pieces([block(5, 5, 5, 7), block(12, 12, 14, 15)], [], [range(5, 12)], [range(7, 14)]), ["5-5 | 5-7", "12-12 | 14-15"]);
});

test("a table that only one side has takes the plain lines of the other along", () => {
  // The row of dashes is new, so lines 3 to 6 were text and are a table in lines 3 to 7 now.
  assert.deepEqual(pieces([block(4, 4, 4, 5)], [], [], [range(3, 8)]), ["3-7 | 3-8"]);
});

test("growing over an earlier change keeps both sides in step", () => {
  // Two lines were added inside the old table's first rows, one row changed below: the table reaches above both.
  assert.deepEqual(pieces([block(6, 6, 6, 8), block(9, 10, 11, 12)], [], [range(5, 12)], []), ["5-12 | 5-14"]);
});

test("many changes in one long table cost little", () => {
  const blocks = Array.from({ length: 5000 }, (_, index) => block(3 + index * 2, 4 + index * 2, 3 + index * 2, 4 + index * 2));
  const start = performance.now();
  assert.deepEqual(pieces(blocks, [], [range(1, 10003)], [range(1, 10003)]), ["1-10003 | 1-10003"]);
  assert.ok(performance.now() - start < 200);
});

test("the view follows the settings and the width as the stock diff does", () => {
  const mode = new ViewMode({ sideBySide: true, inlineWhenNarrow: true, breakpoint: 900 }), at = (width: number): boolean => { mode.setWidth(width); return mode.inline; };
  assert.equal(at(1200), false);
  assert.equal(at(900), true, "at the breakpoint already");
  mode.setOptions({ sideBySide: true, inlineWhenNarrow: false, breakpoint: 900 });
  assert.equal(mode.inline, false, "side by side however narrow");
  mode.setOptions({ sideBySide: false, inlineWhenNarrow: true, breakpoint: 900 });
  assert.equal(at(2000), true);
  mode.setOptions({ sideBySide: true, inlineWhenNarrow: true, breakpoint: 900 });
  assert.equal(at(2000), false);
});

test("a view that is dragged wider stays inline, and one that becomes wider at once does not", () => {
  const options = { sideBySide: true, inlineWhenNarrow: true, breakpoint: 900 }, drag = new ViewMode(options);
  drag.setWidth(700, 0);
  for (let step = 1; step <= 10; step++) drag.setWidth(700 + step * 50, 1000 + step * 16);
  assert.equal(drag.inline, true);
  drag.setWidth(1300, 5000);
  assert.equal(drag.inline, true, "until something decides anew");
  drag.reset();
  assert.equal(drag.inline, false);
  const once = new ViewMode(options);
  once.setWidth(700, 0);
  once.setWidth(1200, 5000);
  assert.equal(once.inline, false);
});
