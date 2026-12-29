import assert from "node:assert/strict";
import test from "node:test";
import { alignSides, changedOriginalLine, SideLines } from "../editor/diff/alignment";
import { alignedLines, documentDiff, TextReplacement } from "../shared/diffModel";

/** Lines of the given heights. Those in `block` are drawn as one, so each of its lines but the first starts below it. */
const lines = (heights: number[], block?: { first: number; last: number }): SideLines => {
  const inside = (line: number): boolean => !!block && line > block.first && line <= block.last;
  return { inside, top: line => heights.slice(0, (inside(line) ? block!.last + 1 : line) - 1).reduce((sum, height) => sum + height, 0) };
};
const spread = (count: number, height = 20): number[] => Array.from({ length: count }, () => height);

/** Aligns two texts whose lines have the given heights, then checks that every pair really meets. */
function align(original: string, modified: string, edits: TextReplacement[], left?: number[], right?: number[]) {
  const diff = documentDiff(original, modified, edits);
  const [old, now] = [original.split("\n").length, modified.split("\n").length];
  const heights = [left ?? spread(old), right ?? spread(now)];
  const pairs = alignedLines(original, modified, diff);
  const spaces = alignSides(pairs, [old + 1, now + 1], changedOriginalLine(diff.blocks), lines(heights[0]), lines(heights[1]));
  const all = [...pairs, [old + 1, now + 1] as const].filter((pair, index, list) => String(pair) !== String(list[index - 1]));
  // A filler stands before its line. The pair that opens a one-sided block lies above that filler.
  const placed = (side: 0 | 1, index: number): number => {
    const line = all[index][side], opens = all[index + 1]?.[side] === line;
    return lines(heights[side]).top(line) + (side ? spaces.modified : spaces.original)
      .filter(filler => opens ? filler.line < line : filler.line <= line).reduce((sum, filler) => sum + filler.height, 0);
  };
  all.forEach((pair, index) =>
    assert.ok(Math.abs(placed(0, index) - placed(1, index)) < 0.5, `lines ${pair[0]} and ${pair[1]}`));
  return spaces;
}

test("added lines leave room on the original side", () => {
  assert.deepEqual(align("a\nb\n", "a\nx\ny\nb\n", [{ from: 2, to: 2, insert: "x\ny\n" }]),
    { original: [{ line: 2, height: 40 }], modified: [] });
});

test("removed lines leave room on the modified side, also at the very end", () => {
  assert.deepEqual(align("a\nx\nb", "a\nb", [{ from: 2, to: 4, insert: "" }]), { original: [], modified: [{ line: 2, height: 20 }] });
  assert.deepEqual(align("a\nx", "a", [{ from: 1, to: 3, insert: "" }]), { original: [], modified: [{ line: 2, height: 20 }] });
});

test("equal documents need nothing", () => {
  assert.deepEqual(align("a\nb\nc", "a\nb\nc", []), { original: [], modified: [] });
});

test("an unchanged line that wraps on one side only is evened out right after it", () => {
  const text = "a\nb\nc\nd\ne\nf";
  assert.deepEqual(align(text, text, [], [20, 20, 40, 20, 20, 20]), { original: [], modified: [{ line: 4, height: 20 }] });
  assert.deepEqual(align(text, text, [], [20, 20, 40, 20, 20, 20], [20, 20, 20, 20, 60, 20]),
    { original: [{ line: 6, height: 40 }], modified: [{ line: 4, height: 20 }] });
});

test("a changed line that became taller pushes the next line down on the other side", () => {
  assert.deepEqual(align("a\nb\nc", "a\nB\nc", [{ from: 2, to: 3, insert: "B" }], undefined, [20, 57, 20]),
    { original: [{ line: 3, height: 37 }], modified: [] });
});

test("rounding differences add up before they are corrected", () => {
  const text = Array.from({ length: 10 }, (_, line) => String(line)).join("\n");
  const spaces = align(text, text, [], spread(10, 20), spread(10, 20.1));
  assert.ok(spaces.original.length <= 2, "no filler for every line");
});

test("sides that differ inside a rendered block meet again below it", () => {
  const table = { first: 2, last: 5 };
  assert.deepEqual(alignSides([[4, 4], [5, 5]], [8, 8], line => line === 4,
    lines([20, 30, 30, 30, 30, 20, 20], table), lines([20, 30, 30, 45, 30, 20, 20], table)),
  { original: [{ line: 3, height: 15 }], modified: [] }, "one filler, for a line of the block, so it goes below it");
  assert.deepEqual(alignSides([[2, 2], [6, 6]], [8, 8], line => line > 1 && line < 6,
    lines([20, 30, 30, 30, 30, 20, 20], table), lines(spread(7))),
  { original: [], modified: [{ line: 6, height: 40 }] }, "a table that replaced text");
  assert.deepEqual(alignSides([[2, 2], [4, 4], [6, 6]], [8, 8], line => line > 1 && line < 6,
    lines([20, 30, 30, 30, 30, 20, 20], table), lines(spread(7))).modified, [{ line: 6, height: 40 }], "no gap in the middle of the text");
});

test("a long document with few differences is measured in few places", () => {
  const count = 20000, reads = { original: 0, modified: 0 };
  const read = (side: "original" | "modified"): SideLines => ({ inside: () => false,
    top: line => { reads[side]++; return line * 20 + (side === "original" && line > 7000 ? 20 : 0); } });
  const spaces = alignSides([], [count + 1, count + 1], () => false, read("original"), read("modified"));
  assert.deepEqual(spaces, { original: [], modified: [{ line: 7001, height: 20 }] });
  assert.ok(reads.original < 200, `${reads.original} reads`);
});
