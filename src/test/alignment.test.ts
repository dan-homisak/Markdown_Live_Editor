import assert from "node:assert/strict";
import test from "node:test";
import { comparisonSegments, counterpart, levelSides, LineSpan, SideLines } from "../editor/diff/alignment";
import { alignedLines, documentDiff, TextReplacement } from "../shared/diffModel";

/** Lines of the given heights. Those in `block` are drawn as one, so each of its lines but the first starts below it. */
function lines(heights: number[], block?: LineSpan, measured: LineSpan[] = [{ from: 1, to: heights.length + 1 }]): SideLines {
  const inside = (line: number): boolean => !!block && line > block.from && line < block.to;
  return { inside, together: (line, length) => !!block && line >= block.from && line + length <= block.to, measured, visible: { from: 1, to: heights.length + 1 }, estimate: span => (span.to - span.from) * 20,
    top: line => heights.slice(0, (inside(line) ? block!.to : line) - 1).reduce((sum, height) => sum + height, 0) };
}
const spread = (count: number, height = 20): number[] => Array.from({ length: count }, () => height);
const segmentsOf = (original: string, modified: string, edits: TextReplacement[]) => {
  const diff = documentDiff(original, modified, edits);
  return comparisonSegments(alignedLines(original, modified, diff),
    [original.split("\n").length + 1, modified.split("\n").length + 1], diff.blocks);
};
const align = (original: string, modified: string, edits: TextReplacement[], left?: number[], right?: number[]) =>
  levelSides(segmentsOf(original, modified, edits), lines(left ?? spread(original.split("\n").length)), lines(right ?? spread(modified.split("\n").length)));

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
  assert.deepEqual(align(text, text, [], [20, 20, 40, 20, 20, 20], [20, 20, 20, 20, 40, 20]),
    { original: [{ line: 6, height: 20 }], modified: [{ line: 4, height: 20 }] }, "also when both sides are equally high in total");
});

test("a changed line that became taller pushes the next line down on the other side", () => {
  assert.deepEqual(align("a\nb\nc", "a\nB\nc", [{ from: 2, to: 3, insert: "B" }], undefined, [20, 57, 20]),
    { original: [{ line: 3, height: 37 }], modified: [] });
});

test("sides that differ inside a rendered block meet again below it", () => {
  const table = { from: 2, to: 6 }, whole = (changed: LineSpan[]) => {
    const pairs = changed.flatMap(({ from, to }) => [[from, from], [to, to]] as [number, number][]);
    return comparisonSegments(pairs, [8, 8], changed.map(({ from, to }) =>
      ({ original: { start: from, end: to }, modified: { start: from, end: to }, inner: [] })));
  };
  assert.deepEqual(levelSides(whole([{ from: 4, to: 5 }]), lines([20, 30, 30, 30, 30, 20, 20], table), lines([20, 30, 30, 45, 30, 20, 20], table)),
    { original: [{ line: 4, height: 15 }], modified: [] }, "one filler, for a line of the block, so it goes below it");
  assert.deepEqual(levelSides(whole([{ from: 2, to: 4 }, { from: 4, to: 6 }]), lines([20, 30, 30, 30, 30, 20, 20], table), lines(spread(7))),
    { original: [], modified: [{ line: 6, height: 40 }] }, "no gap in the middle of text that a table replaced");
});

test("heights that were only guessed do not count", () => {
  const text = Array.from({ length: 30 }, (_, line) => String(line)).join("\n");
  const guessed = spread(30).map((height, line) => line < 10 ? height : height + line);
  const segments = segmentsOf(text, text, []);
  assert.deepEqual(levelSides(segments, lines(guessed, undefined, [{ from: 1, to: 11 }]), lines(spread(30))), { original: [], modified: [] });
  const seen = spread(30);
  seen[4] = 40;
  assert.deepEqual(levelSides(segments, lines(seen, undefined, [{ from: 1, to: 4 }, { from: 5, to: 9 }]), lines(spread(30), undefined, [{ from: 3, to: 20 }])),
    { original: [], modified: [{ line: 6, height: 20 }] }, "measured on both sides");
});

test("a change out of sight gets the room its text would take", () => {
  assert.deepEqual(levelSides(segmentsOf("a\nb\n", "a\nx\ny\nb\n", [{ from: 2, to: 2, insert: "x\ny\n" }]),
    lines([20, 20, 20], undefined, []), lines([20, 99, 99, 20, 20], undefined, [])), { original: [{ line: 2, height: 40 }], modified: [] });
});

test("a long document with few differences is measured in few places", () => {
  const count = 20000, reads = { original: 0, modified: 0 }, measured = [{ from: 1, to: count + 1 }];
  const read = (side: "original" | "modified"): SideLines => ({ inside: () => false, together: () => false, measured, visible: { from: 100, to: 150 }, estimate: () => 0,
    top: line => { reads[side]++; return line * 20 + (side === "original" && line > 7000 ? 20 : 0); } });
  assert.deepEqual(levelSides(comparisonSegments([], [count + 1, count + 1], []), read("original"), read("modified")),
    { original: [], modified: [{ line: 7001, height: 20 }] });
  assert.ok(reads.original < 400, `${reads.original} reads`);
});

test("a line finds its counterpart", () => {
  const segments = segmentsOf("a\nb\nc\nd\n", "a\nx\ny\nb\nC\nd\n", [{ from: 2, to: 2, insert: "x\ny\n" }, { from: 4, to: 5, insert: "C" }]);
  assert.deepEqual(counterpart(segments, "original", 1), { line: 1, other: 1 });
  assert.deepEqual(counterpart(segments, "original", 2), { line: 2, other: 4 }, "the line itself, not the one-sided change above it");
  assert.deepEqual(counterpart(segments, "modified", 3), { line: 4, other: 2 }, "in added lines, the line below them");
  assert.deepEqual(counterpart(segments, "modified", 5), { line: 5, other: 3 }, "in a change on both sides, where it starts");
  assert.deepEqual(counterpart(segments, "modified", 6), { line: 6, other: 4 });
  assert.deepEqual(counterpart(segments, "original", 99), { line: 99, other: 101 });
});

test("lines that both sides draw as one block are looked at once, however many they are", () => {
  const count = 20000;
  let reads = 0;
  const side: SideLines = { inside: line => line > 11 && line < count - 10, together: (line, length) => line >= 11 && line + length <= count - 10, measured: [{ from: 1, to: count + 1 }],
    visible: { from: 1, to: count + 1 }, estimate: () => 0, top: line => { reads++; return line <= 11 ? line * 20 : line < count - 10 ? 244 : 244 + (line - count + 10) * 20; } };
  assert.deepEqual(levelSides(comparisonSegments([], [count + 1, count + 1], []), side, side), { original: [], modified: [] });
  assert.ok(reads < 1000, `${reads} reads`);
});
